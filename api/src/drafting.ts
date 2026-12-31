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
    accessories: known ? 'Carrying case' : '',
    observation: known ? 'Black over-ear headphones.' : '',
    question: known ? '' : question,
    confidence: known ? 'high' : 'low',
    evidence: known ? [{ photo: ids.indexOf(headphones) + 1, detail: 'Black over-ear headphones with a carrying case.' }] : [],
    draft: {
      title: '', description: '', condition: '', defects: '',
      agentDescription: known
        ? 'The sample specification lists up to 30 hours of battery life. Actual battery life is untested. ' +
          'A carrying case is visible in the photos. Confirm it is included before promising it to a buyer.'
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
