import { randomUUID } from 'node:crypto'
import { products, type Engine, type Product, type SimDraft, type SimMessage, type Simulation,
  type SimulatorCommand } from '../../shared/simulator.ts'
import { evaluate, rulesOnly, type Propose } from './sales.ts'

// Never expose the private floor or counter counts in the simulator response or model input.
const floors: Record<Product, number> = { mixer: 30000, headphones: 15000, camera: 75000 }
export type Session = Simulation & { counters: string[] }
export function emptySession(sku: Product, version: string): Session {
  return { sku, version, messages: [], pending: [], drafts: [], counters: [], available: true }
}

function unanswered(state: Session, id: string) {
  const message = state.messages.find(m => m.id === id && m.sender === 'buyer')
  if (message && state.messages.findLast(m => m.buyer === message.buyer) === message) return message
}

export function proposalFor(state: Session, draft: SimDraft, propose: Propose) {
  const message = unanswered(state, draft.source)!
  const { knowledge, area, price } = products[state.sku]
  const counters = state.messages.filter(m =>
    m.buyer === message.buyer && m.id !== message.id && state.counters.includes(m.id)).length
  // Delivery order is authoritative, including delayed messages and seller-edited replies.
  const history = state.messages.filter(m => m.buyer === message.buyer && m.id !== message.id)
    .slice(-4).map(({ sender, body }) => ({ sender, body }))
  return evaluate({ source: message.id, message: message.body, history, knowledge, area, ask: price,
    minimum: floors[state.sku], counters }, propose)
}

export function finishProposal(state: Session, draft: SimDraft, result: Awaited<ReturnType<typeof evaluate>>) {
  draft.proposal = result.proposal
  if (result.outcome === 'counter' && !state.counters.includes(draft.source)) state.counters.push(draft.source)
}

async function suggest(state: Session, message: SimMessage, engine: Engine, now: number) {
  // Keep only the newest suggestion for each buyer, even when a worker is still thinking.
  state.drafts = state.drafts.filter(d => unanswered(state, d.source) && d.source !== message.id)
  if (!state.available) return
  const draft: SimDraft = { job: randomUUID(), source: message.id, engine, requested: now, started: false, proposal: null }
  state.drafts.push(draft)
  if (engine === 'rules') {
    finishProposal(state, draft, await proposalFor(state, draft, rulesOnly))
  }
}

async function deliver(state: Session, incoming: Simulation['pending'][number], now: number) {
  const { id, buyer, body, engine } = incoming
  const message: SimMessage = { id, buyer, body, sender: 'buyer', at: now }
  state.messages.push(message)
  await suggest(state, message, engine, now)
}

export const expired = (draft: SimDraft, now: number) => now - draft.requested >= 45000

/** Release delayed events in arrival order on the next poll. A stalled worker cannot publish a late answer. */
export async function advanceSimulation(state: Session, now: number) {
  let changed = false
  for (const draft of state.drafts) {
    if (!draft.proposal && expired(draft, now)) {
      draft.proposal = { action: 'review', intent: 'review', source: draft.source, reply: null,
        uncertainties: ['Local assistant timed out. Retry or use rules only.'],
        itemCents: null, currency: null, fulfillment: null, slot: null }
      changed = true
    }
  }
  while (state.pending.length && state.pending[0].due <= now) {
    await deliver(state, state.pending.shift()!, now)
    changed = true
  }
  return changed
}

/** One version per product protects cross-buyer availability changes and explicit transcript resets. */
export async function applyCommand(state: Session, command: SimulatorCommand, now: number) {
  if (command.action === 'read') return 'read'
  if ('id' in command) {
    const prior = state.messages.find(m => m.id === command.id) ?? state.pending.find(m => m.id === command.id)
    if (prior) {
      const same = command.action === 'receive'
        ? prior.buyer === command.buyer && (!('sender' in prior) || prior.sender === 'buyer')
        : 'source' in prior && prior.source === command.source
      return same && prior.body === command.body ? 'duplicate' : 'conflict'
    }
  }
  if (command.version !== state.version) return 'conflict'
  if (command.action === 'reset') {
    Object.assign(state, emptySession(state.sku, state.version))
  } else if (command.action === 'availability') {
    state.available = command.available
    state.drafts = []
  } else if (command.action === 'receive') {
    if (state.messages.length + state.pending.length >= 100) return 'full'
    const { id, buyer, body, engine } = command
    const incoming = { id, buyer, body, engine, due: now + 5000 }
    if (command.delayed) state.pending.push(incoming)
    else await deliver(state, incoming, now)
  } else {
    const message = unanswered(state, command.source)
    if (!message) return 'conflict'
    if (command.action === 'retry') {
      if (!state.available) return 'conflict'
      await suggest(state, message, command.engine, now)
    } else {
      // A seller click appends a local bubble only. There is no delivery or reservation adapter.
      state.messages.push({ id: command.id, buyer: message.buyer, body: command.body,
        source: command.source, at: now, sender: 'seller' })
      state.drafts = state.drafts.filter(d => d.source !== command.source)
    }
  }
  return 'changed'
}
