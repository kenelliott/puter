import { z } from 'zod'
import { buyerMessage, decision } from './conversation.ts'
export { conversationRuntime as simulatorRuntime } from './conversation.ts'

// Lowercase example keys cannot collide with uppercase inventory SKUs.
export const products = {
  mixer: { title: 'KitchenAid stand mixer', price: 40000, sampleOffer: 25000, area: 'Sherman', image: '/sim-mixer.svg',
    knowledge: 'Dough hook included. Motor has not been tested.' },
  headphones: { title: 'Sony WH-1000XM5', price: 18000, sampleOffer: 10000, area: 'Lakeview', image: '/products/headphones.jpg',
    knowledge: 'Tested and working. Black over-ear headphones.' },
  camera: { title: 'Fujifilm X-T30 II', price: 82500, sampleOffer: 65000, area: 'Sherman', image: '/products/camera.jpg',
    knowledge: 'Includes a 15–45 mm lens and strap. Condition unverified.' },
} as const
export const buyers = { maya: 'Maya Chen', leo: 'Leo Brooks', nina: 'Nina Patel' } as const
export const example = z.enum(['mixer', 'headphones', 'camera'])
const inventorySku = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/)
export const product = z.union([example, inventorySku])
const revision = z.int32().positive()
export const simulatorItem = z.strictObject({
  sku: inventorySku, revision, title: z.string().min(1).max(150), price: z.int32().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
})
export const simulatorCatalog = z.strictObject({ items: z.array(simulatorItem) })
export const simulatorFacts = z.strictObject({
  knowledge: z.string().max(12000), area: z.string().max(60), fulfillment: z.enum(['pickup', 'shipping', 'both']),
})
export type SimulatorItem = z.infer<typeof simulatorItem>
export type SimulatorFacts = z.infer<typeof simulatorFacts>
export const buyer = z.enum(['maya', 'leo', 'nina'])
// Prompt-only drafts are fictional text, never an Edge decision. Use a
// reproducible test amount derived solely from the public ask in cents.
export function testMinimum(askingCents: number) {
  return Math.round(askingCents * 4 / 5)
}
const engine = z.enum(['rules', 'openai', 'openai_prompt'])
// Keep saved local drafts readable, but never accept a legacy engine on a new request.
const savedEngine = engine.or(z.enum(['ollama', 'prompt']))
const uuid = z.uuid()
// Keep older previews and long seller edits readable. New model replies are bounded separately.
export const simulatorReplyLimit = 65_536
export const simulatorReply = z.string().max(simulatorReplyLimit).regex(/\S/).refine(value => !value.includes('\0'))
const selection = { sku: product, revision: revision.optional() }
const target = { ...selection, version: uuid }
const inbound = { buyer, id: uuid, body: buyerMessage }
export const sessionCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), ...selection }),
  z.strictObject({ action: z.literal('receive'), ...target, ...inbound, engine, delayed: z.boolean() }),
  z.strictObject({ action: z.literal('retry'), ...target, source: uuid, engine }),
  z.strictObject({ action: z.literal('reply'), ...target, source: uuid, id: uuid, body: simulatorReply }),
  z.strictObject({ action: z.literal('availability'), ...target, available: z.boolean() }),
  z.strictObject({ action: z.literal('reset'), ...target }),
]).refine(command => example.safeParse(command.sku).success === (command.revision === undefined))
export const simulatorCommand = z.union([z.strictObject({ action: z.literal('catalog') }), sessionCommand])

const time = z.int().nonnegative()
export const networkCode = z.enum([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ETIMEDOUT',
  'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])
// Only the final stage's metrics appear in the report. Older attempts had no stage.
export const simulatorDiagnostics = z.strictObject({
  stage: z.enum(['interpretation', 'wording', 'prompt']).optional(),
  code: z.enum([
    'ok', 'provider_disabled', 'headers_timeout', 'body_timeout', 'network_error', 'http_error', 'body_error',
    'invalid_json', 'invalid_response', 'incomplete', 'empty_reply', 'invalid_reply', 'oversized_reply',
    'invalid_model_json', 'invalid_interpretation', 'source_mismatch', 'invalid_wording', 'reasoning_tags',
    'price_review', 'counter_limit', 'policy_review', 'wording_review', 'queue_timeout', 'worker_timeout', 'unexpected_error',
  ]),
  elapsedMs: time, queueMs: time.optional(), requestMs: time.optional(), sentMs: time.optional(), headersMs: time.optional(),
  status: z.int().min(100).max(599).optional(), networkCode: networkCode.optional(),
  turns: time.optional(), requestBytes: time.optional(), replyChars: time.optional(),
  loadMs: time.optional(), promptMs: time.optional(), generationMs: time.optional(),
  promptTokens: time.optional(), generatedTokens: time.optional(),
})
export type SimulatorDiagnostics = z.infer<typeof simulatorDiagnostics>

const message = z.discriminatedUnion('sender', [
  z.strictObject({ ...inbound, at: time, sender: z.literal('buyer') }),
  z.strictObject({ buyer, id: uuid, at: time, sender: z.literal('seller'), source: uuid, body: simulatorReply }),
])
const pending = z.strictObject({ ...inbound, due: time, engine: savedEngine })
// Existing decisions remain readable after an upgrade. Free-form responses have no executable terms.
const conversation = z.strictObject({ intent: z.literal('conversation'), source: uuid, reply: simulatorReply })
const draft = z.strictObject({
  source: uuid, engine: savedEngine, job: uuid, requested: time, started: z.boolean(),
  diagnostics: simulatorDiagnostics.optional(),
  proposal: z.union([decision, conversation]).nullable(),
})
export const simulation = z.strictObject({
  sku: product, version: uuid, available: z.boolean(), messages: z.array(message), pending: z.array(pending), drafts: z.array(draft),
})
export const simulationResult = z.strictObject({ simulation, duplicate: z.boolean(), facts: simulatorFacts.optional() })
export type Simulation = z.infer<typeof simulation>
export type SimulatorCommand = z.infer<typeof sessionCommand>
export type Product = z.infer<typeof product>
export type Buyer = z.infer<typeof buyer>
export type Engine = z.infer<typeof engine>
export type SimMessage = z.infer<typeof message>
export type SimDraft = z.infer<typeof draft>
