import { z } from 'zod'

export const extensionId = z.string().regex(/^[a-p]{32}$/)
export const pairingCode = z.string().regex(/^[a-f0-9]{32}$/)
export const sellerAccess = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('issue'), extensionId }),
  z.strictObject({ action: z.literal('revoke') }),
])
export const facebookReview = z.strictObject({
  photos: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(10),
  area: z.string().trim().max(60).regex(/^[\p{L} .'-]*$/u),
})

const sku = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/)
const version = z.uuid()
const revision = z.int32().positive()
const price = z.int32().positive()
const item = { sku, revision, version, scope: version }
const thread = z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/)
const conversation = { ...item, thread, buyer: thread, confirmed: z.literal(true) }
const trial = z.strictObject({
  minutes: z.int().min(1).max(1440),
  corrections: z.string().trim().max(500),
  matches: z.boolean(),
})
export const edgeCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('pair'), code: pairingCode }),
  z.strictObject({ action: z.literal('catalog') }),
  z.strictObject({ action: z.literal('pause'), scope: version, paused: z.boolean() }),
  z.strictObject({ action: z.literal('pauseItem'), ...item, paused: z.boolean() }),
  z.strictObject({ action: z.literal('cover'), ...item }),
  z.strictObject({ action: z.literal('prepare'), ...item, mode: z.enum(['start', 'resume', 'reconcile']) }),
  z.strictObject({ action: z.literal('post'), ...item }),
  z.strictObject({ action: z.literal('photo'), ...item, index: z.int().min(0).max(9) }),
  z.strictObject({ action: z.literal('trial'), ...item, trial }),
  z.strictObject({ action: z.literal('suggest'), ...conversation, id: version, message: z.string().trim().min(1).max(1500) }),
  z.strictObject({ action: z.literal('result'), ...conversation, id: version }),
  z.strictObject({ action: z.literal('takeover'), ...conversation }),
])
export type EdgeCommand = z.infer<typeof edgeCommand>
export type Selection = Pick<Extract<EdgeCommand, { action: 'cover' }>, keyof typeof item>

export const card = z.strictObject({
  sku, revision, version, title: z.string(), askingCents: price, paused: z.boolean(),
  state: z.enum(['Ready', 'Draft prepared', 'Needs review', 'Confirmed']),
})
export type Card = z.infer<typeof card>
export const catalog = z.strictObject({ scope: version, paused: z.boolean(), items: z.array(card) })
export type Catalog = z.infer<typeof catalog>
export const handoff = z.strictObject({
  title: z.string(), description: z.string(), category: z.string(), condition: z.string(),
  askingCents: price, fulfillment: z.literal('pickup'), area: z.string(), count: z.int().min(1).max(10),
  trial: trial.nullable(),
})
export const decision = z.strictObject({
  intent: z.enum(['availability', 'product', 'pickup', 'offer', 'review']),
  source: version, itemCents: price.nullable(), currency: z.literal('USD').nullable(),
  fulfillment: z.literal('pickup').nullable(), slot: z.null(),
  uncertainties: z.array(z.string().max(120)).max(4),
  action: z.enum(['draft', 'review']), reply: z.string().max(500).nullable(),
})
export type Decision = z.infer<typeof decision>
export const result = z.strictObject({
  proposal: decision.nullable(),
  history: z.array(z.strictObject({ id: version, body: z.string().max(1500) })).max(2),
})
export const image = z.strictObject({ jpeg: z.string().regex(/^[A-Za-z0-9+/]+=*$/) })
