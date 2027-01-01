import { readFileSync } from 'node:fs'
import { z } from 'zod'
import type { Analysis } from '../../shared/listing.ts'
import { draftFacebookCategory } from '../../shared/facebook-categories.ts'
import { draftCondition } from '../../shared/review.ts'

const instructions = readFileSync('listing-drafter.md', 'utf8')
const short = z.string().trim().max(120)
const coordinate = z.int().min(0).max(1000)
const label = z.strictObject({
  photo: z.int().min(1).max(10),
  rotation: z.enum(['0', '90', '180', '270', 'unknown']).describe('Clockwise degrees needed to make the text upright.'),
  left: coordinate, top: coordinate, right: coordinate, bottom: coordinate,
}).nullable().describe('Locate the clearest product identification label even if unreadable or inverted. Use per-thousand coordinates in the unrotated photo, measured from top left. Null if none.')
const result = z.strictObject({
  label: label.optional(),
  evidence: z.array(z.strictObject({
    photo: z.int().min(1).max(10),
    detail: z.string().trim().min(1).max(240).describe('Visible features and ratings with units. Put the exact public model marking in its own entry "Model: <code>" including the suffix. Never transcribe serial numbers.'),
  })).max(20),
  multiple: z.boolean(),
  brand: short,
  model: short.describe('Exact model quoted in evidence, or empty if only a product family is known.'),
  category: short.describe('Specific item type, not a department.'),
  facebookCategory: draftFacebookCategory.optional().describe('Best matching Marketplace item category, or empty if uncertain.'),
  accessories: short,
  observation: z.string().trim().max(500),
  question: z.string().trim().max(320),
  confidence: z.enum(['low', 'high']).describe('Confidence in the exact model, not the brand or item type.'),
  draft: z.strictObject({
    title: z.string().trim().max(80),
    description: z.string().trim().max(2500),
    condition: draftCondition,
    defects: z.string().trim().max(500),
    agentDescription: z.string().trim().max(3000).describe(
      'Standalone product facts for an offline assistant. Distinguish observations, seller-confirmed facts and unknowns.',
    ),
  }),
})
const photoCount = z.int().min(1).max(10)
// Historical responses can predate the label locator and the Marketplace category.
const schema = z.toJSONSchema(result.required({ label: true, facebookCategory: true }))

/** Build the model-independent part of a Responses request. Never include original files or private fields. */
export function visionRequest(copies: Buffer[], publicNotes: string) {
  photoCount.parse(copies.length)
  z.string().max(500).parse(publicNotes)
  return {
    store: false,
    instructions,
    input: [{ role: 'user', content: [
      { type: 'input_text', text: publicNotes || 'Review the supplied photos.' },
      ...copies.map((copy) => ({
        type: 'input_image', detail: 'high', image_url: 'data:image/jpeg;base64,' + copy.toString('base64'),
      })),
    ] }],
    text: { format: { type: 'json_schema', name: 'item', strict: true, schema } },
  }
}

const outputText = z.object({ type: z.literal('output_text'), text: z.string().max(32768) })
const message = z.object({
  type: z.literal('message'), status: z.literal('completed').optional(), content: z.tuple([outputText]),
})
const completed = z.object({
  status: z.literal('completed'),
  output: z.array(z.union([message, z.object({ type: z.literal('reasoning') })])),
})

/** Only one completed text answer can produce a proposal. Never execute tool calls or parse refusals. */
export function readProposal(response: unknown): unknown {
  const messages = completed.parse(response).output.filter((entry) => entry.type === 'message')
  if (messages.length !== 1) throw new Error('Expected one analysis message')
  return JSON.parse(messages[0].content[0].text)
}

export function readAnalysis(response: unknown, count: number): Analysis {
  photoCount.parse(count)
  const analysis = result.parse(readProposal(response))
  if (analysis.label && analysis.label.photo > count) throw new Error('Unknown label photo')
  if (analysis.evidence.some((item) => item.photo > count)) throw new Error('Unknown evidence photo')
  if (analysis.multiple || analysis.confidence === 'low' || !analysis.model) {
    if (analysis.model || !analysis.question) throw new Error('Ambiguous identification requires clarification')
  } else if (!analysis.evidence.length) {
    throw new Error('Missing identification evidence')
  }
  return analysis
}
