import { randomUUID } from 'node:crypto'
import { suggestReply } from './conversation.ts'
import { simulatorRuntime, testMinimum, type Engine, type Product, type SimDraft, type SimMessage, type Simulation,
  type SimulatorCommand } from '../../shared/simulator.ts'
import { evaluate, review, rulesOnly, unavailable } from './sales.ts'
import type { ConversationModel } from './simulator-chat.ts'
import { ChatError, logSimulation, observeChat } from './simulator-diagnostics.ts'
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

function counterCount(state: Session, message: SimMessage) {
  return state.messages.filter(m =>
    m.buyer === message.buyer && m.id !== message.id && state.counters.includes(m.id)).length
}

export function recordCounter(state: Session, source: string) {
  if (!state.counters.includes(source)) state.counters.push(source)
}

function contextFor(state: Session, message: SimMessage, listing: SimulatorListing) {
  const { knowledge, price, minimum, fulfillment } = listing
  // The simulated seller bubbles are visible to the tester. Edge cannot verify sent seller history.
  const history = state.messages.filter(m => m.buyer === message.buyer && m.sender === 'buyer' && m.id !== message.id)
    .slice(-4).map(({ sender, body }) => ({ sender, body }))
  return { source: message.id, message: message.body, messageAt: message.at, history, knowledge, fulfillment,
    ask: price, minimum, counters: counterCount(state, message) }
}

// Only explicitly simulated seller bubbles count as history here. Never send a
// draft, the actual floor, buyer identities or the rest of the inventory record.
function experimentInput(state: Session, message: SimMessage, listing: SimulatorListing) {
  const history = state.messages.filter(m => m.buyer === message.buyer && m.id !== message.id)
    .slice(-4).map(({ sender, body }) => ({ sender, body: body.slice(0, 400) }))
  const usd = (cents: number) => '$' + (cents / 100).toFixed(2)
  return {
    history, message: message.body, knowledge: listing.knowledge, fulfillment: listing.fulfillment,
    status: state.available ? 'available' as const : 'pending' as const,
    askingPrice: usd(listing.price), testMinimum: usd(testMinimum(listing.price)),
  }
}

export async function conversationFor(state: Session, draft: SimDraft, model: ConversationModel,
  listing: SimulatorListing, current: () => Promise<boolean>): Promise<Suggestion> {
  const trace = observeChat(draft)
  const message = unanswered(state, draft.source)!
  if (draft.engine === 'openai_prompt') {
    // The queue still checks approval, expiry and job identity before saving.
    // A free-form reply has no executable price, reservation or payment fields.
    try {
      if (!model.experiment) throw new ChatError('unexpected_error')
      const reply = await model.experiment(experimentInput(state, message, listing), {
        signal: AbortSignal.timeout(simulatorRuntime.requestTimeoutMs), observer: trace, messageAt: message.at,
      })
      draft.diagnostics = trace.finish('ok', { replyChars: reply.length })
      return { intent: 'conversation', source: message.id, reply }
    } catch (error) {
      const result = unavailable(message.id, error)
      draft.diagnostics = trace.finish(result.failure.code, { networkCode: result.failure.networkCode })
      return result.proposal
    }
  }
  const { outcome, proposal, code, ...details } = await suggestReply(contextFor(state, message, listing), model, current, trace)
  draft.diagnostics = trace.finish(code, details)
  if (outcome === 'counter') recordCounter(state, draft.source)
  return proposal
}

async function rulesFor(state: Session, message: SimMessage, draft: SimDraft, listing: SimulatorListing) {
  const { outcome, proposal } = await evaluate(contextFor(state, message, listing), rulesOnly)
  draft.proposal = proposal
  if (outcome === 'counter') recordCounter(state, draft.source)
}

async function suggest(state: Session, message: SimMessage, engine: Engine, now: number, listing: SimulatorListing) {
  // Keep only the newest suggestion for each buyer, even when a worker is still thinking.
  state.drafts = state.drafts.filter(d => unanswered(state, d.source) && d.source !== message.id)
  if (!state.available && engine !== 'openai_prompt') return
  const draft: SimDraft = { job: randomUUID(), source: message.id, engine, requested: now, started: false, proposal: null }
  state.drafts.push(draft)
  if (engine === 'rules') await rulesFor(state, message, draft, listing)
  else logSimulation(draft.job, 'queued')
}

async function deliver(state: Session, incoming: Simulation['pending'][number], now: number, listing: SimulatorListing) {
  const { id, buyer, body, engine } = incoming
  const message: SimMessage = { id, buyer, body, sender: 'buyer', at: now }
  state.messages.push(message)
  // A delayed local-only message from before migration has no cloud authorization.
  if (engine === 'ollama' || engine === 'prompt') return
  await suggest(state, message, engine, now, listing)
}

export const expired = (draft: SimDraft, now: number) => now - draft.requested >= simulatorRuntime.jobTimeoutMs

export function expireDraft(draft: SimDraft, now: number) {
  draft.diagnostics = { code: draft.started ? 'worker_timeout' : 'queue_timeout', elapsedMs: now - draft.requested }
  logSimulation(draft.job, 'expired', draft.diagnostics)
  draft.proposal = review(draft.source, 'Assistant timed out. Retry or use rules only.')
}

/** Release delayed events in arrival order on the next poll. A stalled worker cannot publish a late answer. */
export async function advanceSimulation(state: Session, now: number, listing: SimulatorListing) {
  let changed = false
  for (const draft of state.drafts) {
    if (!draft.proposal && expired(draft, now)) {
      expireDraft(draft, now)
      changed = true
    }
  }
  while (state.pending.length && state.pending[0].due <= now) {
    await deliver(state, state.pending.shift()!, now, listing)
    changed = true
  }
  return changed
}

/** One version per product protects cross-buyer availability changes and explicit transcript resets. */
export async function applyCommand(state: Session, command: SimulatorCommand, now: number, listing: SimulatorListing) {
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
    else await deliver(state, incoming, now, listing)
  } else {
    const message = unanswered(state, command.source)
    if (!message) return 'conflict'
    if (command.action === 'retry') {
      if (!state.available && command.engine !== 'openai_prompt') return 'conflict'
      await suggest(state, message, command.engine, now, listing)
    } else {
      // A seller click appends a local bubble only. There is no delivery or reservation adapter.
      state.messages.push({ id: command.id, buyer: message.buyer, body: command.body,
        source: command.source, at: now, sender: 'seller' })
      state.drafts = state.drafts.filter(d => d.source !== command.source)
    }
  }
  return 'changed'
}
