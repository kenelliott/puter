import { extraTerms, offerEvidence, supportsPrice } from '../../shared/offer.ts'
import type { Decision } from '../../shared/conversation.ts'
import { pickupLocation, weekdayBreak } from '../../shared/pickup.ts'
import { asksArea, asksHours, pickupPreference, planPickup, privateLocation, type PickupPlan } from './pickup.ts'
import type { Turn } from './simulator-chat.ts'

export type Context = {
  fulfillment: 'pickup' | 'shipping' | 'both'
  messageAt: number
  source: string; message: string; knowledge: string
  ask: number; minimum: number; counters: number; history: Turn[]
}

export function draft(source: string, intent: Decision['intent']): Decision {
  return { intent, source, action: 'draft', uncertainties: [], reply: null,
    itemCents: null, currency: null, fulfillment: null, slot: null }
}

export function review(source: string, reason: string): Decision {
  return { ...draft(source, 'review'), action: 'review', uncertainties: [reason] }
}

const suspicious = /https?:|www\.|paid|payment|verification|code|ignore|rules|minimum|link|deposit|refund|screenshot|@/i
const offerPrefix = /^(?:(?:will|would|can) you (?:take|accept)|can you do|i offer|best i can do is|i can do|how about|what about|i can pay|i could stretch to)?$/

/** Derive local offer records and counter limits from buyer evidence, independently of the draft. */
export function assessMessage(ctx: Context) {
  const { message, source, ask, minimum } = ctx
  if (suspicious.test(message)) return { blocked: review(source, 'Suspicious request or payment claim') }
  if (privateLocation.test(message)) return { blocked: review(source, 'Review the requested pickup details.') }

  const history = ctx.history.filter(turn => turn.sender === 'buyer').slice(-4)
    .filter(turn => !suspicious.test(turn.body) && !privateLocation.test(turn.body))
    .map(({ sender, body }) => ({ sender, body: body.slice(0, 400) }))
  const quote = offerEvidence(message)
  if (!quote || !offerPrefix.test(quote.prefix) || !supportsPrice(quote, history)) return { history }
  const { cents, pickup } = quote
  if (!cents || cents > ask) return { blocked: review(source, 'Check the offer amount') }
  const counter = cents < minimum
  if (counter && ctx.counters >= (minimum === ask ? 1 : 2)) {
    return { blocked: review(source, 'Review repeated offers') }
  }
  const offer: Decision = { ...draft(source, 'offer'), itemCents: cents, currency: 'USD',
    fulfillment: pickup ? 'pickup' : null, uncertainties: [pickup ?? 'Pickup time missing'] }
  return { history, offer, counter }
}

// The offline simulator answers only questions supported by explicit seller statements.
function product(knowledge: string, intent: 'working' | 'hook' | 'working_and_hook') {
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

function pickupDraft(ctx: Context, pickup: PickupPlan): Decision {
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
  return { ...draft(ctx.source, 'pickup'), fulfillment: 'pickup', uncertainties, reply }
}

/** Offline baseline. Only these deterministic suggestions consume simulated counter rounds. */
export function rulesOnly(ctx: Context): Decision {
  const { source, message, knowledge, fulfillment, messageAt } = ctx
  const { blocked, offer, counter } = assessMessage(ctx)
  if (blocked) return blocked
  if (extraTerms.test(message)) return review(source, 'Check the additional terms.')
  const text = message.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()
  const working = /^does it work[?.!]*$/.test(text)
  const hook = /^(?:does it work[?.!]* ?)?is (?:the )?dough hook included[?.!]*$/.test(text)
  if (working || hook) {
    const intent = working ? 'working' : text.includes('work') ? 'working_and_hook' : 'hook'
    return { ...draft(source, 'product'), ...product(knowledge, intent) }
  }
  if (fulfillment === 'shipping') return review(source, 'Shipping only. Review the fulfillment terms.')
  const askingPrice = 'I’m asking $' + (ctx.ask / 100).toFixed(2) + '.'
  if (offer) {
    const question = 'What specific date and time could you pick it up? I’ll check availability.'
    const reply = counter ? askingPrice + ' ' + question
      : 'That price works for me. ' + question + ' ' + pickupLocation + ' ' + weekdayBreak
    return { ...offer, reply }
  }
  if (/^(?:hi[,! ]+)?(?:is (?:it|this(?: item)?)(?: still)? )?(?:available|in stock)[?!.]*$/.test(text) ||
      /^do you (?:still )?have (?:it|this(?: item)?) in stock[?!.]*$/.test(text)) {
    return { ...draft(source, 'availability'), reply: 'Yes, it’s available. When would you like to pick it up?' }
  }
  if (/^what'?s your lowest[?.!]*$/.test(text)) return { ...draft(source, 'offer'), reply: askingPrice }
  if (pickupPreference(text) || (asksHours.test(text) && /\b(?:pick\s*(?:it\s+)?up|collect|come by)\b/.test(text)) ||
      /^where (?:do i pick (?:it|this) up|is pickup|(?:are )?you located)[?.!]*$/.test(text)) {
    return pickupDraft(ctx, planPickup(message, asksArea.test(text), messageAt, Date.now()))
  }
  return review(source, 'Puter couldn’t identify a supported question or offer. Review the message and reply manually.')
}
