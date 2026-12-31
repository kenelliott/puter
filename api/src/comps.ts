import { z } from 'zod'
import type { Pool } from 'pg'
import { cachedPage, readCachedPage, type SoldPage } from './comps-cache.ts'
import { distinctSales, minimumLiveSales, saleBreakdown, type Comparable, type Workflow } from '../../shared/listing.ts'
import { conflictingModel, conflictingVariant, hasSpecification, incompatible, includesModel, listingUrl, matchesVariant, modelFamily, saleSubject, type Product } from './market.ts'
import type { saleScorer } from './sale-scoring.ts'

type Search = NonNullable<Workflow['marketSearch']>
export type SoldLookup = (query: string) => Promise<Response>
const days = 90

export function compsEnabled(mode: unknown, vision: boolean, toggle: unknown) {
  const enabled = z.enum(['true', 'false']).default('false').parse(toggle) === 'true'
  if (enabled && (mode !== 'dev' || !vision)) throw new Error('CompsAPI requires development image analysis')
  return enabled
}

/** One US sold-listing page per distinct query. No redirects, pagination or retries. */
export function devSoldLookup(mode: unknown, vision: boolean, toggle: unknown, secret: () => string,
  send: typeof fetch): SoldLookup | undefined {
  if (!compsEnabled(mode, vision, toggle)) return undefined
  const token = secret()
  if (!token || /\s/.test(token)) throw new Error('Invalid CompsAPI authorization')
  return (q) => {
    const params = new URLSearchParams({ q, days: String(days), site: 'US', condition: 'used', size: '240', ai: '1' })
    return send('https://api.compsapi.com/v1/sold?' + params, {
      headers: { 'X-API-Key': token, 'User-Agent': 'PuterDev/1.0' },
      redirect: 'error', signal: AbortSignal.timeout(45000),
    })
  }
}

// The US sold endpoint reports dollar amounts as JSON numbers. Reject fractional cents.
const cents = z.number().nonnegative().max(21474836.47).refine((value) => Math.round(value * 100) / 100 === value)
  .transform((value) => Math.round(value * 100))
const page = z.object({
  ok: z.literal(true), source: z.literal('ebay'), site: z.literal('US'), currency: z.literal('USD').optional(),
  items: z.array(z.unknown()).max(500),
})
const classified = z.object({ ai: z.object({ kind: z.string(), junk: z.boolean() }) })
const sale = z.object({
  item_id: z.string().regex(/^[1-9]\d{8,13}$/), title: z.string().trim().min(1).max(120), url: z.string(),
  condition: z.string().toLowerCase().pipe(z.literal('used')), price: cents.pipe(z.int().positive()),
  shipping_cost: cents.nullish(), last_sold: z.iso.datetime(), currency: z.literal('USD').optional(),
  ai: z.object({ kind: z.literal('item'), junk: z.literal(false) }),
})

const excluded = /\b(?:parts|broken|for repair|not working|as[- ]is|untested|replacement|compatible with|only|bundle|lot of|fits)\b/i

// Use one distinguishing dimension in the search. Verify the rest locally to allow differently worded titles.
function specification(product: Product) {
  return product.specs.find((s) => /\d/.test(s) && !/w(?:atts?)?$/i.test(s))?.toLowerCase()
    .replace(/quarts?$/, 'qt').replace(/(\d)[ -]?([a-z])/, '$1 $2')
}

async function fetchSales(lookup: SoldLookup, query: string): Promise<SoldPage> {
  const response = await lookup(query)
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Sold lookup failed')
  }
  const { items } = page.parse(await response.json())
  // A busy classifier may return unlabelled sales with HTTP 200. Do not cache an outage.
  if (items.length && !items.some((item) => classified.safeParse(item).success)) throw new Error('Missing classifications')
  const rows = items.flatMap((item) => {
    const row = sale.safeParse(item).data
    if (!row || excluded.test(row.title)) return []
    const url = listingUrl(row.url)
    if (url !== 'https://www.ebay.com/itm/' + row.item_id) return []
    return [{ title: row.title, url, date: row.last_sold.slice(0, 10), price: row.price, shipping: row.shipping_cost ?? null }]
  })
  return { items: rows, returned: items.length }
}

type Scope = 'Exact' | 'Family' | 'Similar'

function searchPlan(product: Product) {
  const family = modelFamily(product.model)
  const spec = specification(product)
  const queries = new Map<Scope, string>()
  if (product.model) queries.set('Exact', product.brand + ' ' + product.model)
  if (family) queries.set('Family', product.brand + ' ' + family.name)
  queries.set('Similar', [product.brand, product.category, spec].filter(Boolean).join(' '))
  const brand = product.brand.replace(/([a-z])([A-Z])/g, '$1 $2')
  return { product, family, spec, queries, brand }
}

function matchTitle(source: string, plan: ReturnType<typeof searchPlan>, scope: Scope, allowAmbiguous = false): Scope | null {
  const { product, family, spec } = plan
  const title = saleSubject(product.category, source, allowAmbiguous)
  if (!title || !includesModel(title, plan.brand) || incompatible(product.specs, source) || conflictingVariant(title, product)
    || conflictingModel(title, product.model)) return null

  // A broad page can still contain an exact sale. Classify by the title, not the query.
  if (product.model && includesModel(title, product.model)) return 'Exact'
  if (scope === 'Exact' || !matchesVariant(product.specs, title)) return null
  if (family?.matches.test(title)) return 'Family'
  if (scope !== 'Similar' || !includesModel(title, product.category)) return null
  if (spec && !hasSpecification(title, spec)) return null
  return 'Similar'
}

function comparable(row: SoldPage['items'][number], plan: ReturnType<typeof searchPlan>, scope: Scope,
  today: string, allowAmbiguous: boolean): Comparable | null {
  const { url, date, title, price, shipping } = row
  if (date > today || Date.parse(today) - Date.parse(date) > days * 86400000) return null
  const match = matchTitle(title, plan, scope, allowAmbiguous)
  return match && { source: title, url, price, date, shipping, kind: 'Sold', condition: 'Used', match }
}

/** Recheck saved evidence against the same product rules, preserving its original sale window. */
export function verifiedSales(product: Product, sales: Comparable[]) {
  const plan = searchPlan(product)
  return sales.filter(sale => sale.match !== 'Exclude' && matchTitle(sale.source, plan, sale.match) === sale.match)
}

type PageResult = { page: SoldPage; cached?: boolean; fetchedAt?: string }

/** Stop paid searches at three qualifying sales. A cached broad page can still supply more family evidence. */
async function collect(product: Product, today: string, marketSearch: Search,
  readPage: (query: string, cacheOnly: boolean) => Promise<PageResult | undefined>, score?: ReturnType<typeof saleScorer>) {
  const plan = searchPlan(product)
  const visited = new Set<string>()
  let research: Comparable[] = []
  let cacheOnly = false
  for (const [scope, query] of plan.queries) {
    const key = query.toLowerCase().replace(/\s+/g, ' ')
    if (visited.has(key)) continue
    visited.add(key)
    try {
      const result = await readPage(query, cacheOnly)
      if (!result) continue
      if (result.cached) marketSearch.cachedPages = (marketSearch.cachedPages ?? 0) + 1
      if (result.fetchedAt && (!marketSearch.fetchedAt || result.fetchedAt < marketSearch.fetchedAt)) {
        marketSearch.fetchedAt = result.fetchedAt
      }
      marketSearch.returned = (marketSearch.returned ?? 0) + result.page.returned
      for (const item of result.page.items) {
        const match = comparable(item, plan, scope, today, !!score)
        if (match && (!cacheOnly || match.match !== 'Similar')) research.push(match)
      }
      research = distinctSales(research)
      if (score) {
        await score(research)
        // If the local model timed out or exhausted its budget, keep only unambiguous rule matches.
        research = research.filter(row => row.rating?.method === 'Qwen3' || saleSubject(product.category, row.source))
      }
      marketSearch.status = 'complete'
      if (saleBreakdown(research).used.length >= minimumLiveSales) {
        if (!score || scope !== 'Family') break
        cacheOnly = true
      }
    } catch {
      // Do not turn a provider outage or rate limit into another paid request.
      if (marketSearch.status === 'complete') marketSearch.status = 'partial'
      break
    }
  }
  marketSearch.cached = !!marketSearch.cachedPages && !marketSearch.searches
  return { marketSearch, research }
}

export async function compsSales(lookup: SoldLookup | undefined, product: Product | null, today: string, pool?: Pool,
  score?: ReturnType<typeof saleScorer>) {
  const marketSearch: Search = {
    provider: 'compsapi', status: product ? 'unavailable' : 'insufficient-identity', searches: 0, cachedPages: 0, costCents: null,
  }
  if (!product || !lookup) return { marketSearch, research: [] }
  return collect(product, today, marketSearch, async (query, cacheOnly) => {
    if (cacheOnly) return pool && readCachedPage(pool, query)
    const load = () => {
      marketSearch.searches++
      return fetchSales(lookup, query)
    }
    return pool ? cachedPage(pool, query, load) : { page: await load() }
  }, score)
}

/** Previously reviewed drafts can reuse local pages without any provider access. */
export function cachedSales(pool: Pool, product: Product, today: string) {
  return collect(product, today, {
    provider: 'compsapi', status: 'unavailable', searches: 0, costCents: null,
  }, (query) => readCachedPage(pool, query))
}
