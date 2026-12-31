/** Seller review contract. Never serialize a Review as marketplace or model input. */
import { maxPriceCents, type Comparable, type Review } from './review.ts'

export type { Comparable, Review }
/** Shared estimated ceiling for image analysis and all rewrites on one development draft. */
export const draftAiLimitCents = 25
export type Market = Review['markets'][number]
export type Parcel = Review['parcel']
export type Analysis = {
  multiple: boolean
  brand: string
  model: string
  category: string
  accessories: string
  observation: string
  question: string
  confidence: 'low' | 'high'
  // Older saved analyses predate per-photo evidence and proposed copy.
  evidence?: { photo: number; detail: string }[]
  draft?: Pick<Review, 'title' | 'description' | 'condition' | 'defects' | 'agentDescription'>
}
export const limitMessages = {
  quota: 'OpenAI reported insufficient API quota. Check billing for the development project before retrying.',
  rate: 'OpenAI reached a temporary rate limit. Wait before retrying.',
  credits: 'OpenAI reported an exhausted credit balance. Check which balance funds this project.',
  organization: 'The OpenAI organization reached its spending limit.',
  project: 'The OpenAI project reached its spending limit.',
  key: 'The OpenAI API key reached its spending limit.',
  usage: 'The OpenAI organization reached its approved usage limit.',
}

export type VisionRun = {
  model: string
  providerStatus?: number
  limit?: keyof typeof limitMessages
  failedRequest?: 'count' | 'generation'
  promptVersion: string
  inputTokens: number
  outputTokens: number
  costCents: number
  heldCents: number
  outcome: 'pending' | 'completed' | 'budget' | 'timeout' | 'provider' | 'invalid' | 'expired'
}

export type Workflow = {
  // Absent on older drafts. Only a capture reviewed for OpenAI can leave the dev stack.
  openai?: boolean
  webPricing?: boolean // Historical evidence only. Never authorizes a lookup.
  compsPricing?: boolean
  photos: string[]
  notes: string
  review: Review
  analysis: Analysis | null
  research: Comparable[]
  marketSearch?: {
    provider?: 'compsapi'
    cached?: boolean
    cachedPages?: number
    fetchedAt?: string
    returned?: number
    status: 'complete' | 'partial' | 'unavailable' | 'insufficient-identity'
    searches: number
    costCents: number | null
  }
  attempts: number
  costCents: number
  visionRuns?: VisionRun[]
  approval: null | {
    revision: number
    states: Partial<Record<Market, string>>
    agentDescription: string
  }
}
export type Phase = 'uploading' | 'analyzing' | 'researching' | 'generating' | 'needs-info' |
  'ready' | 'failed' | 'approved' | 'published'

export function photoPath(sku: string, digest: string) {
  return '/api/captures/' + sku + '/photos/' + digest
}

export function suggestedAgentDescription(analysis: Analysis) {
  return analysis.draft?.agentDescription || 'Operation and included accessories have not been verified.'
}

/** A condition correction doesn't silently remove the original public disclosure. */
export function reviewOriginalDefects(analysis: Analysis | null, fields: Pick<Review, 'condition' | 'defects'>) {
  const draft = analysis?.draft
  return !!draft?.defects && fields.defects.trim() === draft.defects && fields.condition.trim() !== draft.condition
}

export function suggestedCopy(analysis: Analysis | null, review: Review, notes: string) {
  const draft = analysis?.model === review.model && analysis.category === review.category ? analysis.draft : undefined
  const title = draft?.title || [analysis?.brand, review.model, review.category].filter(Boolean).join(' ').slice(0, 150)
  // Strip only whole lines repeated by the drafter. Leave the seller's wording intact.
  let description = draft?.description?.trim() ?? ''
  if (title && description.startsWith(title + '\n')) description = description.slice(title.length).trimStart()
  if (!description) description = [title, analysis?.observation].filter(Boolean).join('\n')
  if (notes && (description === notes || description.endsWith('\n' + notes))) return { title, description }
  return { title, description: [description, notes].filter(Boolean).join('\n') }
}

function middlePairTotal(sorted: number[]) {
  const mid = Math.floor(sorted.length / 2)
  return sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]
}

function midpoint(sorted: number[]) {
  return Math.round(middlePairTotal(sorted) / 2)
}

/** Broad category evidence remains useful when the seller fills an initially unknown model. */
export function matchesResearch(work: Workflow, review: Review) {
  const item = work.analysis
  return item?.category === review.category && (item.model === review.model ||
    ((work.webPricing || work.compsPricing) && !item.model))
}

export const minimumLiveSales = 3
export const minimumMatchScore = 60

const matchOrder = { Exact: 0, Family: 1, Similar: 2, Exclude: 3 }

/** Resolve duplicate listing URLs before scoring or counting sales. */
export function distinctSales(samples: Comparable[]) {
  const seen = new Set<string>()
  return [...samples].sort((a, b) => matchOrder[a.match] - matchOrder[b.match]).filter((row) => {
    // Local sample pages identify each listing by query parameter.
    const key = row.url.startsWith('/') ? row.url : row.url.split(/[?#]/)[0]
    if (row.kind !== 'Sold' || row.match === 'Exclude' || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** Prefer the narrowest group that still has enough distinct sales after trimming. */
export function saleBreakdown(samples: Comparable[]) {
  const sales = distinctSales(samples)
  // Old drafts have no ratings. Keep weak matches visible without letting them set the median or outlier bounds.
  const eligible = sales.filter(row => !row.rating || row.rating.score >= minimumMatchScore)
  for (const level of ['Exact', 'Family'] as const) {
    const group = eligible.filter((row) => matchOrder[row.match] <= matchOrder[level])
    if (group.length < minimumLiveSales || group.length === eligible.length) continue
    const filtered = trimSales(group)
    if (filtered.used.length >= minimumLiveSales) return { sales, ...filtered }
  }
  return { sales, ...trimSales(eligible) }
}

function trimSales(candidates: Comparable[]) {
  const outliers = new Set<Comparable>()
  if (candidates.length >= 5) {
    const median = midpoint(candidates.map((row) => row.price).sort((a, b) => a - b))
    const mad = midpoint(candidates.map((row) => Math.abs(row.price - median)).sort((a, b) => a - b))
    // About three robust standard deviations. A 30% cushion protects ordinary variation and ties.
    const cutoff = Math.max(Math.round(4.5 * mad), Math.round(0.30 * median))
    // Wide spreads can push the absolute lower bound below zero. Cap both tails at a 3:1 ratio.
    for (const sale of candidates) {
      if (Math.abs(sale.price - median) > cutoff || sale.price * 3 < median || sale.price > median * 3) {
        outliers.add(sale)
      }
    }
  }
  return { outliers, used: candidates.filter((sale) => !outliers.has(sale)) }
}

// Apply the percentage before rounding. Using both middle prices keeps a
// half-cent median from rounding up across a dollar or five-dollar midpoint.
function suggestedAsk(pairTotal: number, percent: number) {
  const scale = 2 * 100
  const scaledCents = pairTotal * percent
  const step = scaledCents > 5000 * scale ? 500 : 100
  const steps = Math.round(scaledCents / (step * scale))
  return Math.max(1, Math.min(steps, Math.floor(maxPriceCents / step))) * step
}

/** Keep sold prices and the median in cents. Only the three suggested asks use cash increments. */
export function pricing(samples: Comparable[], minimum = 1) {
  const { used } = saleBreakdown(samples)
  const amounts = used.map((row) => row.price).sort((a, b) => a - b)
  if (!amounts.length || amounts.length < minimum) return null
  const pairTotal = middlePairTotal(amounts)
  return {
    count: amounts.length, low: amounts[0], high: amounts[amounts.length - 1], median: Math.round(pairTotal / 2),
    confidence: used.filter((row) => row.match === 'Exact').length >= 3 || amounts.length >= 8 ? 'Moderate' : 'Low',
    quick: suggestedAsk(pairTotal, 90), recommended: suggestedAsk(pairTotal, 100), highAsk: suggestedAsk(pairTotal, 110),
  }
}

/** Synthetic zone examples only. Recompute from confirmed dimensions on every edit. */
export function samplePostage(parcel: Parcel) {
  const { weightOz, length, width, height, confirmed } = parcel
  if (!confirmed || Math.min(weightOz, length, width, height) <= 0) return null
  const pounds = Math.ceil(Math.max(weightOz / 16, length * width * height / 139))
  return { near: 500 + pounds * 100, far: 800 + pounds * 200 }
}

export function proceeds(amount: number, collected: number, postage: number, fees: number, packing: number) {
  return amount + collected - postage - fees - packing
}

/** The public allowlist is identical for the preview and the publication adapter. */
export function publicPost(review: Review, market: Market) {
  const { title, description, category, condition, defects, askingCents } = review
  return {
    title, category, condition, askingCents,
    description: [description, defects].filter(Boolean).join('\n\n'),
    fulfillment: market === 'Facebook' ? 'pickup' : review.fulfillment,
  }
}
