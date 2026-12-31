import { z } from 'zod'
import type { Pool } from 'pg'
import { cachedPage, type SoldPage } from './comps-cache.ts'
import type { Comparable, Workflow } from '../../shared/listing.ts'
import { hasSpecification, incompatible, includesModel, listingUrl, matchesMechanism, type Product } from './market.ts'

type Search = NonNullable<Workflow['marketSearch']>
export type SoldLookup = (query: string) => Promise<Response>
const days = 90

export function compsEnabled(mode: unknown, vision: boolean, toggle: unknown) {
  const enabled = z.enum(['true', 'false']).default('false').parse(toggle) === 'true'
  if (enabled && (mode !== 'dev' || !vision)) throw new Error('CompsAPI requires development image analysis')
  return enabled
}

/** One fixed US sold-listing page per opt-in. No redirects, pagination, retries or provider fallback. */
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

function comparable(row: SoldPage['items'][number], product: Product, spec: string | undefined, today: string): Comparable | null {
  const { url, date } = row
  if (!includesModel(row.title, product.brand) || date > today ||
      Date.parse(today) - Date.parse(date) > days * 86400000 || incompatible(product.specs, row.title)) return null
  if (product.model) {
    if (!includesModel(row.title, product.model)) return null
  } else {
    if (!includesModel(row.title, product.category) || !matchesMechanism(product.specs, row.title)) return null
    if (spec && !hasSpecification(row.title, spec)) return null
  }
  return {
    source: row.title, url, price: row.price, date, shipping: row.shipping,
    kind: 'Sold', condition: 'Used', match: product.model ? 'Exact' : 'Similar',
  }
}

/** Keep only normalized sale evidence. A missing classification cannot qualify a row as a complete item. */
export async function compsSales(lookup: SoldLookup | undefined, product: Product | null, today: string, pool?: Pool) {
  const marketSearch: Search = {
    provider: 'compsapi', status: product ? 'unavailable' : 'insufficient-identity', searches: 0, costCents: null,
  }
  const research: Comparable[] = []
  if (!product || !lookup) return { marketSearch, research }
  const spec = specification(product)
  const query = [product.brand, product.model || product.category, product.model ? '' : spec].filter(Boolean).join(' ')
  const load = () => {
    marketSearch.searches = 1
    return fetchSales(lookup, query)
  }
  try {
    const result = pool ? await cachedPage(pool, query, load) : { page: await load() }
    if ('cached' in result) {
      marketSearch.cached = result.cached
      marketSearch.fetchedAt = result.fetchedAt
    }
    marketSearch.returned = result.page.returned
    const unique = new Map<string, Comparable>()
    for (const item of result.page.items) {
      const match = comparable(item, product, spec, today)
      if (match) unique.set(match.url, match)
    }
    marketSearch.status = 'complete'
    research.push(...unique.values())
  } catch {
    // Network and validation failures leave the seller an editable draft. Never log the provider body.
    marketSearch.status = 'unavailable'
  }
  return { marketSearch, research }
}
