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
  photos: string[]
  notes: string
  review: Review
  analysis: Analysis | null
  research: Comparable[]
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

export function suggestedCopy(analysis: Analysis | null, review: Review, notes: string) {
  const draft = analysis?.model === review.model && analysis.category === review.category ? analysis.draft : undefined
  const title = draft?.title || [analysis?.brand, review.model, review.category].filter(Boolean).join(' ').slice(0, 150)
  const description = draft?.description || [title, analysis?.observation].filter(Boolean).join('\n')
  return { title, description: [description, notes].filter(Boolean).join('\n') }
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
