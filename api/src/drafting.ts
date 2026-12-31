import { readFileSync } from 'node:fs'
import { readAnalysis, type visionRequest } from './vision.ts'
import type { Analysis, Comparable, Review, Workflow } from '../../shared/listing.ts'
import { fingerprint } from './photos.ts'
import { suggestedAgentDescription, suggestedCopy } from '../../shared/listing.ts'
import { sampleListings } from '../../shared/sampleListings.ts'

const example = (name: string) => fingerprint(readFileSync('fixtures/' + name + '.jpg'))
const headphones = example('headphones')
const camera = example('camera')

/** The fake recognizes only repository fixtures. Its identifiers never enter the request. */
export function identify(ids: string[], request: ReturnType<typeof visionRequest>): Analysis {
  if (request.input[0].content.length !== ids.length + 1) throw new Error('Incomplete image set')
  const mixed = ids.includes(headphones) && ids.includes(camera)
  const known = !mixed && ids.includes(headphones)
  const ambiguous = !mixed && ids.includes(camera)
  const question = mixed ? 'Multiple products detected. Start a separate capture for each item.'
    : ambiguous ? 'Is this the X-T30 or X-T30 II? Check the model label.'
    : 'What is the product and model? Enter a name or confirm that the model is unknown.'
  const answer = {
    multiple: mixed,
    brand: known ? 'Sony' : ambiguous ? 'Fujifilm' : '',
    model: known ? 'WH-1000XM5' : '',
    category: known ? 'Headphones' : ambiguous ? 'Camera' : '',
    accessories: '',
    observation: known ? 'Black over-ear headphones.' : ambiguous ? 'Silver top and textured black body.' : '',
    question: known ? '' : question,
    confidence: known ? 'high' : 'low',
    evidence: known ? [{ photo: ids.indexOf(headphones) + 1, detail: 'Black over-ear headphones with a padded headband.' }] : [],
    draft: {
      title: '',
      description: known
        ? 'I’m selling a pair of Sony WH-1000XM5 headphones in black. They fit over the ears and have a padded headband.'
        : ambiguous ? 'This Fujifilm camera has a silver top and a textured black body.' : '',
      condition: '', defects: '',
      agentDescription: known
        ? 'The sample specification lists up to 30 hours of battery life. Actual battery life is untested. ' +
          'Confirm whether a carrying case is included before promising it to a buyer.'
        : '',
    },
  }
  return readAnalysis({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] }],
  }, ids.length)
}

export function research(product: Pick<Analysis, 'brand' | 'model' | 'category'>): Comparable[] {
  return product.model === 'WH-1000XM5' ? sampleListings : []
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
  if (!work.visionRuns?.length && analysis.model === 'WH-1000XM5') {
    review.parcel = { length: 12, width: 10, height: 5, weightOz: 32, confirmed: false }
  }
  return { ...review, ...suggestedCopy(analysis, review, work.notes) }
}
