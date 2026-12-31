import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Analysis, Comparable, Review, Workflow } from '../../shared/listing.ts'
import { fingerprint } from './photos.ts'
import { suggestedAgentDescription, suggestedCopy } from '../../shared/listing.ts'
import { sampleListings } from '../../shared/sampleListings.ts'

const instructions = readFileSync('listing-drafter.md', 'utf8')
const short = z.string().max(120)
const result = z.strictObject({
  multiple: z.boolean(),
  brand: short, model: short, category: short, accessories: short,
  observation: short, question: short, confidence: z.enum(['low', 'high']),
})

/** Transport-independent Responses request. Never include private review data or tools. */
export function visionRequest(copies: Buffer[], publicNotes: string) {
  return {
    store: false,
    instructions,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: publicNotes },
      ...copies.map((copy) => ({ type: 'input_image', image_url: 'data:image/jpeg;base64,' + copy.toString('base64') })),
    ] }],
    text: { format: { type: 'json_schema', name: 'item', strict: true, schema: z.toJSONSchema(result) } },
  }
}

const example = (name: string) => fingerprint(readFileSync('fixtures/' + name + '.jpg'))
const headphones = example('headphones')
const camera = example('camera')

/** Reject refusals, incomplete responses and schema violations before advancing the job. */
export function readAnalysis(response: unknown): Analysis {
  const text = z.object({ type: z.literal('output_text'), text: z.string().max(4096) })
  const message = z.object({ type: z.literal('message'), content: z.tuple([text]) })
  const completed = z.object({ status: z.literal('completed'), output: z.tuple([message]) }).parse(response)
  return result.parse(JSON.parse(completed.output[0].content[0].text))
}

function syntheticAnalysis(ids: string[]): Analysis {
  const mixed = ids.includes(headphones) && ids.includes(camera)
  if (!mixed && ids.includes(headphones)) {
    return result.parse({
      brand: 'Sony', model: 'WH-1000XM5', category: 'Headphones', accessories: 'Carrying case',
      observation: 'Black over-ear headphones.', confidence: 'high', question: '', multiple: false,
    })
  }
  const ambiguous = !mixed && ids.includes(camera)
  return result.parse({
    brand: ambiguous ? 'Fujifilm' : '', model: '', category: ambiguous ? 'Camera' : '',
    accessories: '', observation: '', confidence: 'low', multiple: mixed,
    question: mixed ? 'Multiple products detected. Start a separate capture for each item.'
      : ambiguous ? 'Is this the X-T30 or X-T30 II? Check the model label.'
      : 'What is the product and model? Enter a name or confirm that the model is unknown.',
  })
}

/** No network transport in dev or test. Fixture identities never enter the model payload. */
export function identify(ids: string[], request: ReturnType<typeof visionRequest>): Analysis {
  if (request.input[0].content.length !== ids.length + 1) throw new Error('Incomplete image set')
  return readAnalysis({
    status: 'completed',
    output: [{ type: 'message', content: [
      { type: 'output_text', text: JSON.stringify(syntheticAnalysis(ids)) },
    ] }],
  })
}

export function research(analysis: Analysis): Comparable[] {
  return analysis.model === 'WH-1000XM5' ? sampleListings : []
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
  review.agentDescription = suggestedAgentDescription(analysis)
  if (analysis.model === 'WH-1000XM5') {
    review.parcel = { length: 12, width: 10, height: 5, weightOz: 32, confirmed: false }
  }
  return { ...review, ...suggestedCopy(analysis, review, work.notes) }
}
