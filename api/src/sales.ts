import { extraTerms, offerEvidence, supportsPrice } from '../../shared/offer.ts'
import type { Decision } from '../../shared/conversation.ts'
import { ChatError } from './simulator-diagnostics.ts'
import { pickupLocation, weekdayBreak } from '../../shared/pickup.ts'
import { planPickup, privateLocation, type PickupPlan } from './pickup.ts'
import { interpretation, type Input, type Interpretation, type Propose, type Turn } from './intent.ts'

export { model, rulesOnly, type Propose } from './intent.ts'
export const policy = 'facebook-pickup-v8'
export type Context = {
  fulfillment?: 'pickup' | 'shipping' | 'both'
  messageAt?: number
  source: string; message: string; knowledge: string
  ask: number; minimum: number; counters: number; history?: Turn[]
}

export function review(source: string, reason: string): Decision {
  return { intent: 'review', source, action: 'review', uncertainties: [reason], reply: null,
    itemCents: null, currency: null, fulfillment: null, slot: null }
}

// Only quote small, explicit seller statements. Ratings, appearance, questions and conflicting
// evidence cannot establish testing or included parts. No free-form model text leaves this module.
function product(knowledge: string, intent: Interpretation['intent']) {
  const facts = knowledge.toLowerCase().split(/[.\n]+/).map(s => s.trim())
  const answers: string[] = []
  const missing: string[] = []
  if (intent === 'working' || intent === 'working_and_hook') {
    if (facts.includes('tested and working') && !/untested|not tested|not working|doesn.t work|broken|unverified/.test(knowledge.toLowerCase())) {
      answers.push('It was tested and working.')
    } else missing.push('whether it works')
  }
  if (intent === 'hook' || intent === 'working_and_hook') {
    if (facts.includes('dough hook included') && !/missing|not included|without|no dough hook|unverified/i.test(knowledge)) {
      answers.push('The dough hook is included.')
    } else missing.push('whether the dough hook is included')
  }
  if (missing.length) answers.push('Let me check ' + missing.join(' and ') + '.')
  return { reply: answers.join(' '), uncertainties: missing }
}

const suspicious = /https?:|www\.|paid|payment|verification|code|ignore|rules|minimum|link|deposit|refund|screenshot|@/i

// Only Puter's verified price decision can add this wording to a checked
// draft. It acknowledges the price without quoting it or reserving a slot.
export function qualifyingOfferReply(question: string) {
  return 'That price works for me. ' + question + ' ' + pickupLocation + ' ' + weekdayBreak
}

function offer(ctx: Context, reading: Interpretation, history: Turn[], base: Decision): Decision {
  const { source, ask, minimum } = ctx
  const quote = offerEvidence(ctx.message)
  if (!quote || quote.amount !== reading.amount || !supportsPrice(quote, history)) {
    return review(source, 'Puter couldn’t verify a single USD offer in this message. Check the amount and terms.')
  }
  const { cents, pickup } = quote
  if (!cents || cents > ask) return review(source, 'Check the offer amount')
  const question = 'What specific date and time could you pick it up? I’ll check availability.'
  return { ...base, intent: 'offer', itemCents: cents, currency: 'USD', fulfillment: pickup ? 'pickup' : null,
    uncertainties: [pickup ?? 'Pickup time missing'],
    reply: cents < minimum ? 'I’m asking $' + (ask / 100).toFixed(2) + '. ' + question : qualifyingOfferReply(question) }
}

function pickupDraft(ctx: Context, pickup: PickupPlan, base: Decision): Decision {
  const { preference, location, nextStep, notice } = pickup
  if (!preference && /[\d$€£¥]/.test(ctx.message)) return review(ctx.source, 'Check the pickup time and terms.')
  const questions = {
    location: '',
    clarify: 'Did you mean ' + preference?.time + ' AM or PM?',
    askDay: 'Which day did you have in mind?',
    askTime: 'What time were you thinking?',
    reschedule: 'What other time would work for you?',
    check: 'Let me check my schedule.',
  }
  const reply = [location && pickupLocation, notice, questions[nextStep]].filter(Boolean).join(' ')
  const uncertainties: string[] = []
  if (nextStep === 'reschedule') uncertainties.push('Outside pickup hours. Ask for another time.')
  else if (nextStep !== 'location') {
    uncertainties.push(preference?.ambiguous ? 'Pickup time unconfirmed. Clarify AM or PM.' : 'Pickup time unconfirmed.')
  }
  return { ...base, intent: 'pickup', fulfillment: 'pickup', uncertainties, reply }
}

/** Select a safe action and provide the deterministic Rules only reply. */
function permitted(ctx: Context, reading: Interpretation, history: Turn[], pickup?: PickupPlan): Decision {
  const { source, message, knowledge, ask } = ctx
  const base: Decision = { ...review(source, ''), action: 'draft', uncertainties: [] }
  if (reading.intent === 'review') {
    return review(source, 'Puter couldn’t identify a supported question or offer. Review the message and reply manually.')
  }
  if (reading.intent === 'offer') return offer(ctx, reading, history, base)
  if (reading.amount !== null || extraTerms.test(message)) {
    return review(source, 'The suggested reply doesn’t account for a number or condition in the message.')
  }
  if (reading.intent === 'pickup_area' || reading.intent === 'pickup_time') {
    return pickup ? pickupDraft(ctx, pickup, base) : review(source, 'Check the pickup time.')
  }
  // A misclassification must not silently discard an offer. A product question
  // can mention a measurement that appears in the approved facts.
  if (/[$€£¥]/.test(message) || (/\d/.test(message) &&
      (reading.intent !== 'product' || !verifiedMeasurements(message, knowledge)))) {
    return review(source, 'The suggested reply doesn’t account for a number or condition in the message.')
  }
  switch (reading.intent) {
    case 'availability':
      return { ...base, intent: 'availability', reply: 'Yes, it’s available. When would you like to pick it up?' }
    case 'working':
    case 'hook':
    case 'working_and_hook':
      return { ...base, intent: 'product', ...product(knowledge, reading.intent) }
    case 'product':
      return { ...base, intent: 'product', reply: 'Let me check that for you.',
        uncertainties: knowledge.trim() ? [] : ['No approved product details'] }
    case 'asking_price':
      return { ...base, intent: 'offer', reply: 'I’m asking $' + (ask / 100).toFixed(2) + '.' }
  }
}

const measurement = /\b\d+(?:\.\d+)?(?:\s*(?:[-–—]|to)\s*\d+(?:\.\d+)?)?\s*(?:quarts?|qt|watts?|w|volts?|v|hz|inches|cm|mm|lbs?|oz)\b/gi

/** Strip only measurements supported by the same unit and value in Agent knowledge. */
export function withoutMeasurements(text: string, knowledge: string) {
  const normalize = (value: string) => value.toLowerCase().replace(/to|[–—]/g, '-')
    .replace(/\s/g, '').replace(/quarts?$/, 'qt').replace(/watts?$/, 'w')
  const known = new Set((knowledge.match(measurement) ?? []).map(normalize))
  return text.replace(measurement, value => known.has(normalize(value)) ? '' : value)
}

function verifiedMeasurements(text: string, knowledge: string) {
  return !/\d/.test(withoutMeasurements(text, knowledge))
}

/** The sidebar only knows pasted buyer messages. Never infer a seller turn from a copied draft. */
export function buyerContext(ctx: Context): Input {
  const history = (ctx.history ?? []).filter(turn => turn.sender === 'buyer').slice(-4)
    .filter(turn => !suspicious.test(turn.body) && !privateLocation.test(turn.body))
    .map(({ sender, body }) => ({ sender, body: body.slice(0, 400) }))
  return { source: ctx.source, message: ctx.message, knowledge: ctx.knowledge, history }
}

export type SalesPlan = {
  outcome: Decision['action'] | 'counter' | 'unavailable'
  proposal: Decision
  pickup?: PickupPlan
  reason?: 'offer_above_ask'
  counterLimit?: 1 | 2
  failure?: ChatError
}

/** Decide the allowed facts and terms before a model can suggest any seller wording. */
export async function evaluate(ctx: Context, propose: Propose): Promise<SalesPlan> {
  const { source, message } = ctx
  const messageAt = ctx.messageAt ?? Date.now()
  const input = buyerContext(ctx)
  if (suspicious.test(message)) {
    return { outcome: 'review', proposal: review(source, 'Suspicious request or payment claim') }
  }
  if (privateLocation.test(message)) return { outcome: 'review', proposal: review(source, 'Review the requested pickup details.') }
  const quote = offerEvidence(message)
  if (quote && supportsPrice(quote, input.history)) {
    if (quote.cents > ctx.ask) return { outcome: 'review', proposal: review(source, 'Check the offer amount'),
      reason: 'offer_above_ask' }
    const counterLimit: 1 | 2 = ctx.minimum === ctx.ask ? 1 : 2
    if (quote.cents > 0 && quote.cents < ctx.minimum && ctx.counters >= counterLimit) {
      return { outcome: 'review', proposal: review(source, 'Review repeated offers'), counterLimit }
    }
  }
  let response: unknown
  try {
    response = await propose(input)
  } catch (error) {
    return unavailable(source, error)
  }
  const reading = interpretation.safeParse(response)
  if (!reading.success) return unavailable(source, new ChatError('invalid_interpretation'))
  if (reading.data.source !== source) return unavailable(source, new ChatError('source_mismatch'))
  const { intent } = reading.data
  const pickup = intent === 'pickup_area' || intent === 'pickup_time'
    ? planPickup(message, intent === 'pickup_area', messageAt, Date.now()) : undefined
  const proposal = permitted(ctx, reading.data, input.history, pickup)
  if (ctx.fulfillment === 'shipping' && proposal.reply && proposal.intent !== 'product') {
    return { outcome: 'review', proposal: review(source, 'Shipping only. Review the fulfillment terms.') }
  }
  if (proposal.reply && reading.data.greet) proposal.reply = 'Hi! ' + proposal.reply
  const counter = proposal.itemCents !== null && proposal.itemCents < ctx.minimum
  return { outcome: counter ? 'counter' : proposal.action, proposal, pickup }
}

export function unavailable(source: string, error: unknown) {
  const failure = error instanceof ChatError ? error : new ChatError('unexpected_error')
  return { outcome: 'unavailable' as const, failure,
    proposal: review(source, failure.code === 'provider_disabled'
      ? 'OpenAI is disabled. Use rules or write a reply.'
      : 'OpenAI returned no usable response. Retry or write a reply.') }
}
