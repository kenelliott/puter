/** Seller review contract. Never serialize a Review as marketplace or model input. */
import { conditionChoice, defaultListingCondition, maxPriceCents, type Comparable, type Review } from './review.ts'

export type { Comparable, Review }
/** Shared estimated ceiling for analysis, model research and rewrites on one draft. */
export const draftAiLimitCents = 25
export type Market = Review['markets'][number]
export type Parcel = Review['parcel']
export type PhotoLabel = {
  photo: number
  rotation: '0' | '90' | '180' | '270' | 'unknown'
  left: number; top: number; right: number; bottom: number
}
export const identificationMessages = {
  missing: 'No exact public model was identified in the photos.',
  uncertain: 'The photo analysis asked for confirmation of the model.',
  private: 'The marking could not be separated from a private identifier.',
  unsupported: 'The full model code was missing from the photo evidence or conflicted with another marking.',
  multiple: 'The photos may show more than one product.',
  unreadable: 'The label check could not verify a complete public model code.',
  conflict: 'The label reading conflicts with another model marking. Check the full code and suffix.',
  unavailable: 'The label check could not finish. Review the analysis usage above.',
  budget: 'The label check would exceed the draft budget.',
  recovered: 'The label check verified the full model code.',
}
export type Analysis = {
  label?: PhotoLabel | null
  identification?: keyof typeof identificationMessages
  multiple: boolean
  brand: string
  model: string
  category: string
  facebookCategory?: Review['facebookCategory']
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

export type ModelReference = {
  status: 'matched'
  model: string
  category: string
  title: string
  url: string
  facts: string[]
} | { status: 'unidentified' | 'no-match' | 'unavailable' | 'budget' }

export type VisionRun = {
  purpose?: 'specifications' | 'label' | 'scoring'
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
  // Only newly reviewed captures explicitly authorize a public model search.
  modelResearch?: boolean
  reference?: ModelReference
  refresh?: 'photos' | 'model'
  refreshFailed?: boolean
  knowledgeFull?: boolean
  labelPhoto?: number
  // Retain the original seller choice for upload retries even after the review changes.
  requestedFacebookCategory?: Review['facebookCategory']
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
    facebook?: { photos: string[]; area: string }
    states: Partial<Record<Market, string>>
    agentDescription: string
  }
}
export type Phase = 'uploading' | 'analyzing' | 'researching' | 'generating' | 'needs-info' |
  'ready' | 'failed' | 'approved' | 'published'

export function photoPath(sku: string, digest: string) {
  return '/api/captures/' + sku + '/photos/' + digest
}

// References to features or testing of "this model" do not dispute its identity.
export function asksForModel(question: string) {
  return /\b(?:what|which)\s+(?:is\s+)?(?:the\s+)?(?:exact\s+|full\s+)?model\b/i.test(question) ||
    /\b(?:provide|verify|confirm|read|check|share|show|need|identify|know|see)\s+(?:the\s+|its\s+|this\s+)?(?:exact\s+|full\s+)?model\b(?!\s+(?:works|has|comes|includes|supports|can|was|is working)\b)/i.test(question) ||
    /\bmodel(?: number| code)?\s+(?:is\s+)?(?:unknown|unclear|unreadable|missing|illegible)|\bmodel(?: number|code)?\s*\?/i.test(question)
}

export function remainingQuestions(question: string) {
  return question.split(/(?<=[.!?])\s+|\n+/).filter(sentence => !asksForModel(sentence)).join(' ')
}

/** Only compact public codes can trigger research from the seller's model field. */
export function manualModelCode(model: string) {
  return /^(?=.*[a-z])(?=.*\d)[a-z0-9]+(?:-[a-z0-9]+)*(?: (?:ii|iii|iv|pro|max|plus))?$/i.test(model) &&
    model.length <= 50 && !/\d{7}|^(?:sn|serial|imei|sku|upc|ean)/i.test(model)
}

export function canRefresh(work: Workflow, phase: Phase | null) {
  return work.openai === true && !work.webPricing && !work.approval && !!work.analysis &&
    (phase === 'ready' || phase === 'needs-info')
}

export function referenceText(reference?: ModelReference) {
  if (reference?.status !== 'matched') return ''
  return [
    'Manufacturer specifications for ' + reference.model,
    ...reference.facts,
    'These are model ratings. Actual performance, condition and included parts require seller confirmation.',
  ].join('\n')
}

export function suggestedAgentDescription(analysis: Analysis, reference?: ModelReference) {
  const base = analysis.draft?.agentDescription || 'Operation and included accessories have not been verified.'
  return [base, referenceText(reference)].filter(Boolean).join('\n\n')
}

export function withoutReference(text: string, reference?: ModelReference) {
  const block = referenceText(reference)
  if (!block) return text
  // Retain seller additions while removing unchanged reference lines, even after inline edits.
  const generated = new Set(block.split('\n'))
  const lines = text.split('\n')
  const remaining = lines.filter(line => !generated.has(line.trim()))
  return remaining.length === lines.length ? text : remaining.join('\n').trim()
}

/** A condition correction doesn't silently remove the original public disclosure. */
export function reviewOriginalDefects(analysis: Analysis | null, fields: Pick<Review, 'condition' | 'defects'>) {
  const draft = analysis?.draft
  if (!draft?.defects || fields.defects.trim() !== draft.defects) return false
  // An empty photo suggestion uses the seller's default without changing the defect disclosure.
  const original = conditionChoice(draft.condition) || draft.condition || defaultListingCondition
  return !!fields.condition && fields.condition.trim() !== original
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
    title, condition, askingCents,
    category: market === 'Facebook' ? review.facebookCategory ?? category : category,
    description: [description, defects].filter(Boolean).join('\n\n'),
    fulfillment: market === 'Facebook' ? 'pickup' : review.fulfillment,
  }
}
