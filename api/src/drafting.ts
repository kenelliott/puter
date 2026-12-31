import { readFileSync } from 'node:fs'
import { readAnalysis, type visionRequest } from './vision.ts'
import type { Analysis, Comparable, Review, Workflow } from '../../shared/listing.ts'
import { fingerprint } from './photos.ts'
import { suggestedAgentDescription, suggestedCopy } from '../../shared/listing.ts'
import { demoProducts } from './demo-products.ts'

const fixtures = demoProducts.map(product => ({
  product, digest: fingerprint(readFileSync('fixtures/' + product.image)),
}))

/** The fake recognizes only repository fixtures. Its identifiers never enter the request. */
export function identify(ids: string[], request: ReturnType<typeof visionRequest>): Analysis {
  if (request.input[0].content.length !== ids.length + 1) throw new Error('Incomplete image set')
  const matches = fixtures.filter(example => ids.includes(example.digest))
  const mixed = matches.length > 1
  const sample = mixed ? undefined : matches[0]
  const product = sample?.product
  const question = mixed ? 'Multiple products detected. Start a separate capture for each item.'
    : product?.question ?? (product?.model ? '' : 'What is the product and model? Enter a name or confirm that the model is unknown.')
  const answer = {
    multiple: mixed,
    brand: product?.brand ?? '',
    model: product?.model ?? '',
    category: product?.category ?? '',
    accessories: '',
    observation: product?.observation ?? '',
    question,
    confidence: product?.model ? 'high' : 'low',
    evidence: sample && product?.evidence ? [{ photo: ids.indexOf(sample.digest) + 1, detail: product.evidence }] : [],
    draft: {
      title: '', description: product?.description ?? '', condition: '', defects: '',
      agentDescription: product?.agentDescription ?? '',
    },
  }
  return readAnalysis({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
  }, ids.length)
}

export function research(product: Pick<Analysis, 'brand' | 'model' | 'category'>): Comparable[] {
  return demoProducts.find(example => example.brand === product.brand && example.model === product.model &&
    example.category === product.category)?.sales ?? []
}

// Require a complete identifier in a single photo citation. A prefix such as AB12 must not match AB123.
function citesModel(analysis: Analysis) {
  const words = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  const name = words(analysis.model)
  // A correctly transcribed family label is still insufficient for variant-specific prices.
  if (!name || /\b(?:series|family|collection)\b/.test(name) ||
      name === words(analysis.brand) || name === words(analysis.category)) return false
  // A word on the trim may be the series name. Require an explicit model label for word-only identifiers.
  return analysis.evidence?.some(({ detail }) => {
    const citation = ' ' + words(detail) + ' '
    if (/\d/.test(name)) return citation.includes(' ' + name + ' ')
    return [' model ', ' model number ', ' model no '].some((label) => citation.includes(label + name + ' '))
  })
}

export const serial = /\b(?:serial\s*(?:numbers?|no\b|#)|s\/n\b)/i
const promise = /\b(?:includes?|comes with|is included|are included|works perfectly|fully functional)\b/i

// Limit edits to generated sentences. Seller notes are appended separately and remain unchanged.
function without(text: string, pattern: RegExp) {
  if (!pattern.test(text)) return text
  return text.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => !pattern.test(sentence)).join(' ').trim()
}

function publicCopy(text: string) {
  return without(without(text, serial), promise)
}

/** Keep uncertain identifications useful for editing, but out of model-specific research. */
export function prepareProposal(input: Analysis): Analysis {
  const result: Analysis = {
    ...input,
    observation: publicCopy(input.observation),
    evidence: input.evidence?.filter(({ detail }) => !serial.test(detail)),
    question: without(input.question, serial),
    draft: input.draft && {
      title: publicCopy(input.draft.title),
      description: publicCopy(input.draft.description),
      condition: publicCopy(input.draft.condition),
      defects: without(input.draft.defects, serial),
      agentDescription: without(input.draft.agentDescription, serial),
    },
  }
  if (!citesModel(result) || /\bmodel\b/i.test(input.question)) {
    result.model = ''
    result.confidence = 'low'
    if (result.multiple && !result.question) result.question = 'Please separate these items into individual listings.'
    if (!result.multiple && !/\bmodel\b/i.test(result.question)) {
      const ask = 'What exact model is marked on the item?'
      result.question = [ask, result.question].filter(Boolean).join(' ')
    }
  }
  return result
}

export function initialReview(): Review {
  return {
    title: '', description: '', model: '', category: '', condition: '', defects: '',
    askingCents: null, minimumCents: null, markets: [], agentDescription: '',
    fulfillment: 'pickup', fees: 0, packaging: 0,
    parcel: { length: 0, width: 0, height: 0, weightOz: 0, confirmed: false },
  }
}

export function generate(work: Workflow, analysis: Analysis): Review {
  const review = initialReview()
  review.model = analysis.model
  review.category = analysis.category
  review.condition = analysis.draft?.condition ?? ''
  review.defects = analysis.draft?.defects ?? ''
  review.agentDescription = suggestedAgentDescription(analysis)
  if (!work.openai && !work.visionRuns?.length && !analysis.multiple) {
    const sample = fixtures.find(example => work.photos.includes(example.digest))
    if (sample?.product.parcel) review.parcel = { ...sample.product.parcel }
  }
  return { ...review, ...suggestedCopy(analysis, review, work.notes) }
}
