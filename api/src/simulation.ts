import { randomUUID } from 'node:crypto'
import { summarizeInterest } from '../../shared/interest.ts'
import { unavailable } from './conversation.ts'
import { simulatorRuntime, type Engine, type Product, type SimDraft, type SimMessage, type Simulation,
  type SimulatorCommand } from '../../shared/simulator.ts'
import { review, rulesOnly } from './sales.ts'
import type { ConversationModel } from './simulator-chat.ts'
import { logSimulation, observeChat } from './simulator-diagnostics.ts'
import type { SimulatorListing } from './simulator-inventory.ts'

// Listing context is deliberately separate from persistable transcript state.
export type Session = Simulation & { counters: string[] }
export function emptySession(sku: Product, version: string): Session {
  return { sku, version, messages: [], pending: [], drafts: [], counters: [], available: true }
}

function unanswered(state: Session, id: string) {
  const message = state.messages.find(m => m.id === id && m.sender === 'buyer')
  if (message && state.messages.findLast(m => m.buyer === message.buyer) === message) return message
}

type Suggestion = NonNullable<SimDraft['proposal']>

/** Only this buyer's simulated turns leave the worker. Other buyers contribute anonymous counts. */
export async function conversationFor(state: Session, draft: SimDraft, model: ConversationModel,
  listing: SimulatorListing): Promise<Suggestion> {
  const trace = observeChat(draft)
  const message = unanswered(state, draft.source)!
  const history = state.messages.filter(m => m.buyer === message.buyer && m.id !== message.id)
    .slice(-4).map(({ sender, body }) => ({ sender, body: body.slice(0, 400) }))
  try {
    const interest = summarizeInterest(state.messages, message.buyer, Date.now())
    const reply = await model({
      interest,
      history, message: message.body, messageAt: message.at, knowledge: listing.knowledge, fulfillment: listing.fulfillment,
      status: state.available ? 'available' : 'pending', askingCents: listing.price, minimumCents: listing.minimum,
    }, trace)
    draft.otherInterestedBuyers = interest.otherInterestedBuyers
    draft.diagnostics = trace.finish('ok', { replyChars: reply.length })
    return { intent: 'conversation', source: message.id, reply }
  } catch (error) {
    const result = unavailable(message.id, error)
    draft.diagnostics = trace.finish(result.failure.code, { networkCode: result.failure.networkCode })
    return result.proposal
  }
}

function rulesFor(state: Session, message: SimMessage, listing: SimulatorListing) {
  const { knowledge, price, minimum, fulfillment } = listing
  const earlier = state.messages.filter(m => m.buyer === message.buyer && m.sender === 'buyer' && m.id !== message.id)
  const history = earlier.slice(-4).map(({ sender, body }) => ({ sender, body }))
  const counters = earlier.filter(m => state.counters.includes(m.id)).length
  const proposal = rulesOnly({ source: message.id, message: message.body, messageAt: message.at, history,
    knowledge, fulfillment, ask: price, minimum, counters })
  if (proposal.itemCents !== null && proposal.itemCents < minimum && !state.counters.includes(message.id)) {
    state.counters.push(message.id)
  }
  return proposal
}

function suggest(state: Session, message: SimMessage, engine: Engine, now: number, listing: SimulatorListing) {
  // Keep only the newest suggestion for each buyer, even when a worker is still thinking.
  state.drafts = state.drafts.filter(d => unanswered(state, d.source) && d.source !== message.id)
  if (!state.available && engine === 'rules') return
  const draft: SimDraft = { job: randomUUID(), source: message.id, engine, requested: now, started: false, proposal: null }
  state.drafts.push(draft)
  if (engine === 'rules') draft.proposal = rulesFor(state, message, listing)
  else logSimulation(draft.job, 'queued')
}

function deliver(state: Session, incoming: Simulation['pending'][number], now: number, listing: SimulatorListing) {
  const { id, buyer, body, engine } = incoming
  const message: SimMessage = { id, buyer, body, sender: 'buyer', at: now }
  state.messages.push(message)
  // An older request cannot authorize the new model context.
  if (engine === 'rules' || engine === 'openai_sales') suggest(state, message, engine, now, listing)
}

export const expired = (draft: SimDraft, now: number) => now - draft.requested >= simulatorRuntime.jobTimeoutMs

export function expireDraft(draft: SimDraft, now: number) {
  draft.diagnostics = { code: draft.started ? 'worker_timeout' : 'queue_timeout', elapsedMs: now - draft.requested }
  logSimulation(draft.job, 'expired', draft.diagnostics)
  draft.proposal = review(draft.source, 'Assistant timed out. Retry or use rules only.')
}

/** Release delayed events in arrival order on the next poll. A stalled worker cannot publish a late answer. */
export function advanceSimulation(state: Session, now: number, listing: SimulatorListing) {
  let changed = false
  for (const draft of state.drafts) {
    if (!draft.proposal && expired(draft, now)) {
      expireDraft(draft, now)
      changed = true
    }
  }
  while (state.pending.length && state.pending[0].due <= now) {
    deliver(state, state.pending.shift()!, now, listing)
    changed = true
  }
  return changed
}

/** One version per product protects cross-buyer availability changes and explicit transcript resets. */
export function applyCommand(state: Session, command: SimulatorCommand, now: number, listing: SimulatorListing) {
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
    else deliver(state, incoming, now, listing)
  } else {
    const message = unanswered(state, command.source)
    if (!message) return 'conflict'
    if (command.action === 'retry') {
      if (!state.available && command.engine === 'rules') return 'conflict'
      suggest(state, message, command.engine, now, listing)
    } else {
      // A seller click appends a local bubble only. There is no delivery or reservation adapter.
      state.messages.push({ id: command.id, buyer: message.buyer, body: command.body,
        source: command.source, at: now, sender: 'seller' })
      state.drafts = state.drafts.filter(d => d.source !== command.source)
    }
  }
  return 'changed'
}
