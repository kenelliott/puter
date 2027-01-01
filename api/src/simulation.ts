import { randomUUID } from 'node:crypto'
import { offerEvidence, supportsPrice } from '../../shared/offer.ts'
import { simulatorReply, simulatorReplyLimit, simulatorRuntime, type Engine, type Product, type SimDraft, type SimMessage, type Simulation,
  type SimulatorCommand } from '../../shared/simulator.ts'
import { evaluate, rulesOnly } from './sales.ts'
import type { Turn } from './intent.ts'
import type { SimulatorChat } from './simulator-chat.ts'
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

function chatFailure(source: string, reason: string): Suggestion {
  return { action: 'review', intent: 'review', source, reply: null, uncertainties: [reason],
    itemCents: null, currency: null, fulfillment: null, slot: null }
}

function counterCount(state: Session, message: SimMessage) {
  return state.messages.filter(m =>
    m.buyer === message.buyer && m.id !== message.id && state.counters.includes(m.id)).length
}

export function recordCounter(state: Session, source: string) {
  if (!state.counters.includes(source)) state.counters.push(source)
}

const priceCue = /\b(?:take|do|accept|pay|offer|asking|for|price is|how about|meet at)\s*$/i
const measurement = /^\s*(?:quarts?|qt|watts?|w|volts?|v|hz|inches|cm|mm|lbs?|oz)\b/i

// Free text is never a sales decision. Withhold explicit disclosures and
// unverified prices even in the local preview. Product specs may contain numbers.
function safePreview(reply: string, listing: SimulatorListing, offer?: number) {
  const { price, minimum } = listing
  if (/\b(?:minimum|floor|lowest|bottom line|private|reserve price)\b/i.test(reply)) return false
  const amounts = reply.normalize('NFKC').replace(/(\d),(?=\d{3}\b)/g, '$1')
  let quoted = 0
  for (const match of amounts.matchAll(/(\$\s*)?(\d+)(?:\.(\d+))?(\s*(?:USD|dollars?|bucks)\b)?/gi)) {
    const [, symbol, whole, fraction = '', currency] = match
    const marked = symbol || currency
    if (!marked && measurement.test(amounts.slice(match.index + match[0].length))) continue
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
    if (minimum !== price && (cents === minimum || Number(whole) === minimum)) return false
    if (!marked && !priceCue.test(amounts.slice(Math.max(0, match.index - 18), match.index))) continue
    quoted++
    if (fraction.length > 2 || quoted > 1 || cents < Math.max(minimum, offer ?? 0) || cents > price) return false
  }
  // A vague "yes" must never count as a counter to an offer below the floor.
  return offer === undefined || (offer <= price && (offer >= minimum || quoted === 1))
}

/** Keep complete turns in delivery order. Only seller replies actually added to this test are history. */
export async function conversationFor(state: Session, draft: SimDraft, chat: SimulatorChat, listing: SimulatorListing): Promise<Suggestion> {
  const { source } = draft
  const trace = observeChat(draft)
  const current = unanswered(state, source)!
  const turns: Turn[] = []
  let remaining = 12_000
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const { buyer, sender, body } = state.messages[i]
    if (buyer !== current.buyer) continue
    if (body.length > remaining) break
    turns.unshift({ sender, body })
    remaining -= body.length
  }
  const quote = offerEvidence(current.body)
  const offer = quote && supportsPrice(quote, turns.slice(0, -1)) ? quote.cents : undefined
  const counter = offer !== undefined && offer < listing.minimum
  if (counter && counterCount(state, current) >= (listing.minimum === listing.price ? 1 : 2)) {
    draft.diagnostics = trace.finish('counter_limit')
    return chatFailure(source, 'Review repeated offers')
  }
  try {
    const reply = await chat(listing, turns, trace)
    if (!simulatorReply.safeParse(reply).success) {
      if (!reply.trim()) throw new ChatError('empty_reply')
      throw new ChatError(reply.length > simulatorReplyLimit ? 'oversized_reply' : 'invalid_reply')
    }
    if (!safePreview(reply, listing, offer)) {
      draft.diagnostics = trace.finish('price_review', reply.length)
      return chatFailure(source, 'Check the price or private terms. Retry or write a reply.')
    }
    if (counter) recordCounter(state, source)
    draft.diagnostics = trace.finish('ok', reply.length)
    return { intent: 'conversation', source, reply }
  } catch (error) {
    draft.diagnostics = error instanceof ChatError
      ? trace.finish(error.code, undefined, error.networkCode) : trace.finish('unexpected_error')
    return chatFailure(source, 'Local AI returned no usable response. Retry or write a reply.')
  }
}

async function rulesFor(state: Session, message: SimMessage, draft: SimDraft, listing: SimulatorListing) {
  const { knowledge, area, price, minimum } = listing
  const counters = counterCount(state, message)
  // Delivery order is authoritative, including delayed messages and seller-edited replies.
  const history = state.messages.filter(m => m.buyer === message.buyer && m.id !== message.id)
    .slice(-4).map(({ sender, body }) => ({ sender, body }))
  const { outcome, proposal } = await evaluate({ source: message.id, message: message.body, history, knowledge, area,
    ask: price, minimum, counters }, rulesOnly)
  if (listing.fulfillment === 'shipping' && proposal.reply && ['availability', 'offer', 'pickup'].includes(proposal.intent)) {
    draft.proposal = chatFailure(draft.source, 'Shipping only. Review the fulfillment terms.')
    return
  }
  draft.proposal = proposal
  if (outcome === 'counter') recordCounter(state, draft.source)
}

async function suggest(state: Session, message: SimMessage, engine: Engine, now: number, listing: SimulatorListing) {
  // Keep only the newest suggestion for each buyer, even when a worker is still thinking.
  state.drafts = state.drafts.filter(d => unanswered(state, d.source) && d.source !== message.id)
  if (!state.available) return
  const draft: SimDraft = { job: randomUUID(), source: message.id, engine, requested: now, started: false, proposal: null }
  state.drafts.push(draft)
  if (engine === 'rules') await rulesFor(state, message, draft, listing)
  else logSimulation(draft.job, 'queued')
}

async function deliver(state: Session, incoming: Simulation['pending'][number], now: number, listing: SimulatorListing) {
  const { id, buyer, body, engine } = incoming
  const message: SimMessage = { id, buyer, body, sender: 'buyer', at: now }
  state.messages.push(message)
  await suggest(state, message, engine, now, listing)
}

export const expired = (draft: SimDraft, now: number) => now - draft.requested >= simulatorRuntime.jobTimeoutMs

export function expireDraft(draft: SimDraft, now: number) {
  draft.diagnostics = { code: draft.started ? 'worker_timeout' : 'queue_timeout', elapsedMs: now - draft.requested }
  logSimulation(draft.job, 'expired', draft.diagnostics)
  draft.proposal = chatFailure(draft.source, 'Local assistant timed out. Retry or use rules only.')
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
      if (!state.available) return 'conflict'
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
