import { z } from 'zod'
import { decision } from './edge.ts'

// Synthetic fixtures only. These keys never resolve to inventory SKUs or real buyer IDs.
export const products = {
  mixer: { title: 'KitchenAid stand mixer', price: 40000, sampleOffer: 25000, area: 'Sherman', image: '/sim-mixer.svg',
    knowledge: 'Dough hook included. Motor has not been tested.' },
  headphones: { title: 'Sony WH-1000XM5', price: 18000, sampleOffer: 10000, area: 'Lakeview', image: '/products/headphones.jpg',
    knowledge: 'Tested and working. Black over-ear headphones.' },
  camera: { title: 'Fujifilm X-T30 II', price: 82500, sampleOffer: 65000, area: 'Sherman', image: '/products/camera.jpg',
    knowledge: 'Includes a 15–45 mm lens and strap. Condition unverified.' },
} as const
export const buyers = { maya: 'Maya Chen', leo: 'Leo Brooks', nina: 'Nina Patel' } as const
export const product = z.enum(['mixer', 'headphones', 'camera'])
export const buyer = z.enum(['maya', 'leo', 'nina'])
const engine = z.enum(['rules', 'ollama'])
const uuid = z.uuid()
const text = z.string().trim().min(1).max(1500)
const target = { sku: product, version: uuid }
const inbound = { buyer, id: uuid, body: text }
export const simulatorCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('read'), sku: product }),
  z.strictObject({ action: z.literal('receive'), ...target, ...inbound, engine, delayed: z.boolean() }),
  z.strictObject({ action: z.literal('retry'), ...target, source: uuid, engine }),
  z.strictObject({ action: z.literal('reply'), ...target, source: uuid, id: uuid, body: text.max(500) }),
  z.strictObject({ action: z.literal('availability'), ...target, available: z.boolean() }),
  z.strictObject({ action: z.literal('reset'), ...target }),
])

const time = z.int().nonnegative()
const message = z.strictObject({ ...inbound, at: time, sender: z.enum(['buyer', 'seller']), source: uuid.optional() })
const pending = z.strictObject({ ...inbound, due: time, engine })
const draft = z.strictObject({
  source: uuid, engine, job: uuid, requested: time, started: z.boolean(), proposal: decision.nullable(),
})
export const simulation = z.strictObject({
  ...target, available: z.boolean(), messages: z.array(message), pending: z.array(pending), drafts: z.array(draft),
})
export const simulationResult = z.strictObject({ simulation, duplicate: z.boolean() })
export type Simulation = z.infer<typeof simulation>
export type SimulatorCommand = z.infer<typeof simulatorCommand>
export type Product = z.infer<typeof product>
export type Buyer = z.infer<typeof buyer>
export type Engine = z.infer<typeof engine>
export type SimMessage = z.infer<typeof message>
export type SimDraft = z.infer<typeof draft>
