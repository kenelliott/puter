import { extraTerms, offerEvidence, supportsPrice } from '../../shared/offer.ts'
import type { Decision } from '../../shared/edge.ts'
import { interpretation, type Interpretation, type Propose, type Turn } from './intent.ts'

export { localAssistant, model, rulesOnly, type Propose } from './intent.ts'
export const policy = 'facebook-pickup-v2'
type Context = {
  source: string; message: string; knowledge: string; area: string
  ask: number; minimum: number; counters: number; history?: Turn[]
}

function review(source: string, reason: string): Decision {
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

function offer(ctx: Context, reading: Interpretation, history: Turn[], base: Decision): Decision {
  const { source, ask, minimum } = ctx
  const quote = offerEvidence(ctx.message)
  if (!quote || quote.amount !== reading.amount || !supportsPrice(quote, history)) {
    return review(source, 'Puter couldn’t verify a single USD offer in this message. Check the amount and terms.')
  }
  const { cents, pickup } = quote
  if (!cents || cents > ask) return review(source, 'Check the offer amount')
  // No model can choose a discount, change the counter limit or promise a time.
  if (cents < minimum && ctx.counters >= (minimum === ask ? 1 : 2)) return review(source, 'Review repeated offers')
  const price = cents < minimum ? 'I’m asking $' + (ask / 100).toFixed(2) + '. ' : ''
  return { ...base, intent: 'offer', itemCents: cents, currency: 'USD', fulfillment: pickup ? 'pickup' : null,
    uncertainties: [pickup ?? 'Pickup time missing'],
    reply: price + 'What specific date and time could you pick it up? I’ll check availability.' }
}

/** Construct the only allowed reply from verified facts and terms. Never accept generated prose. */
function permitted(ctx: Context, reading: Interpretation, history: Turn[]): Decision {
  const { source, message, area, knowledge, ask } = ctx
  const base: Decision = { ...review(source, ''), action: 'draft', uncertainties: [] }
  if (reading.intent === 'review') {
    return review(source, 'Puter couldn’t identify a supported question or offer. Review the message and reply manually.')
  }
  if (reading.intent === 'offer') return offer(ctx, reading, history, base)
  // A misclassification must not silently discard a price, time or delivery condition.
  if (reading.amount !== null || /[\d$€£]/.test(message) || extraTerms.test(message)) {
    return review(source, 'The suggested reply doesn’t account for a number or condition in the message.')
  }
  switch (reading.intent) {
    case 'availability':
      return { ...base, intent: 'availability', reply: 'Yes, it’s available. When would you like to pick it up?' }
    case 'working':
    case 'hook':
    case 'working_and_hook':
      return { ...base, intent: 'product', ...product(knowledge, reading.intent) }
    case 'pickup_area':
      return area ? { ...base, intent: 'pickup', fulfillment: 'pickup', reply: 'Pickup is in the ' + area + ' area.' }
        : review(source, 'Confirm a general pickup area')
    case 'asking_price':
      return { ...base, intent: 'offer', reply: 'I’m asking $' + (ask / 100).toFixed(2) + '.' }
  }
}

export async function evaluate(ctx: Context, propose: Propose) {
  const { source, message, knowledge } = ctx
  if (suspicious.test(message)) {
    return { outcome: 'review', proposal: review(source, 'Suspicious request or payment claim') }
  }
  // Project allowed fields explicitly so private pricing, buyer IDs and database metadata stay local.
  const history = (ctx.history ?? []).slice(-4).filter(turn => !suspicious.test(turn.body))
    .map(({ sender, body }) => ({ sender, body: body.slice(0, 400) }))
  try {
    const reading = interpretation.parse(await propose({ source, message, knowledge, history }))
    if (reading.source !== source) throw new Error('Unverified message')
    const proposal = permitted(ctx, reading, history)
    if (proposal.reply && reading.greet) proposal.reply = 'Hi! ' + proposal.reply
    const counter = proposal.itemCents !== null && proposal.itemCents < ctx.minimum
    return { outcome: counter ? 'counter' : proposal.action, proposal }
  } catch {
    return { outcome: 'unavailable', proposal: review(source, 'Local model unavailable or invalid. Retry or take over.') }
  }
}
