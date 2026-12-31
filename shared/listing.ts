/** Seller review contract. Never serialize a Review as marketplace or model input. */
import type { Comparable, Review } from './review.ts'

export type { Comparable, Review }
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
}
export type Workflow = {
  photos: string[]
  notes: string
  review: Review
  analysis: Analysis | null
  research: Comparable[]
  attempts: number
  costCents: number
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

/** Keep the sample's reference specifications distinct from testing of this item. */
export function suggestedAgentDescription(analysis: Analysis) {
  if (analysis.model === 'WH-1000XM5') {
    return 'The sample specification lists up to 30 hours of battery life. Actual battery life is untested. ' +
      'A carrying case is visible in the photos. Confirm it is included before promising it to a buyer.'
  }
  return 'Operation and included accessories have not been verified.'
}

export function suggestedCopy(analysis: Analysis | null, review: Review, notes: string) {
  const title = [analysis?.brand, review.model, review.category].filter(Boolean).join(' ').slice(0, 150)
  return { title, description: [title, analysis?.observation, notes].filter(Boolean).join('\n') }
}

/** Use distinct sales, preferring exact matches. Asking prices never set a floor. */
export function pricing(samples: Comparable[]) {
  const seen = new Set<string>()
  const sales = samples.filter((row) => {
    // Local sample pages identify each listing by query parameter.
    const key = row.url.startsWith('/') ? row.url : row.url.split(/[?#]/)[0]
    if (row.kind !== 'Sold' || row.match === 'Exclude' || seen.has(key)) return false
    seen.add(key)
    return true
  })
  const exact = sales.filter((row) => row.match === 'Exact')
  const amounts = (exact.length ? exact : sales).map((row) => row.price).sort((a, b) => a - b)
  if (!amounts.length) return null
  const mid = Math.floor(amounts.length / 2)
  const median = Math.round((amounts[mid] + amounts[Math.floor((amounts.length - 1) / 2)]) / 2)
  return {
    count: amounts.length, low: amounts[0], high: amounts[amounts.length - 1], median,
    confidence: exact.length >= 3 ? 'Moderate' : 'Low',
    quick: Math.round(median * 0.9), highAsk: Math.round(median * 1.1),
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
