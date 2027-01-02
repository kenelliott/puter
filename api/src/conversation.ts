import { conversationRuntime, decision, replyLimit, type Decision } from '../../shared/conversation.ts'
import { pickup, pickupHours, pickupLocation } from '../../shared/pickup.ts'
import { extraTerms, offerEvidence } from '../../shared/offer.ts'
import type { SimulatorDiagnostics } from '../../shared/simulator.ts'
import { buyerContext, evaluate, qualifyingOfferReply, review, unavailable, withoutMeasurements, type Context, type SalesPlan } from './sales.ts'
import { checkTimeReference, privateLocation, type PickupPlan } from './pickup.ts'
import type { ConversationModel, Wording } from './simulator-chat.ts'
import { ChatError, type ChatObserver, type PreviewReason } from './simulator-diagnostics.ts'

const priceCue = /\b(?:take|do|accept|pay|offer|asking|for|price is|how about|meet at)\s*$/i
const measurement = /^\s*(?:quarts?|qt|watts?|w|volts?|v|hz|inches|cm|mm|lbs?|oz)\b/i

// Report the first check that withholds a preview. Never pass matched text or amounts to the logger.
// Product specs can contain numbers, so exclude unmarked measurements before checking prices.
function priceReviewReason(reply: string, ctx: Context, proposal: Decision): PreviewReason | undefined {
  const { ask: price, minimum } = ctx
  const offer = proposal.itemCents
  const counter = offer !== null && offer < minimum
  const mustQuoteAsk = proposal.intent === 'offer' && (counter || offer === null)
  if (/\b(?:minimum|floor|lowest|bottom line|private|reserve price)\b/i.test(reply)) return 'private_terms'
  let quoted = 0
  for (const match of reply.matchAll(/(\$\s*)?(\d+)(?:\.(\d+))?(\s*(?:USD|dollars?|bucks)\b)?/gi)) {
    const [, symbol, whole, fraction = '', currency] = match
    const marked = symbol || currency
    if (!marked && measurement.test(reply.slice(match.index + match[0].length))) continue
    const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
    if (minimum !== price && (cents === minimum || Number(whole) === minimum)) return 'private_amount'
    if (!marked && !priceCue.test(reply.slice(Math.max(0, match.index - 18), match.index))) continue
    quoted++
    if (fraction.length > 2) return 'invalid_precision'
    if (quoted > 1) return 'multiple_prices'
    if (cents < minimum) return 'below_floor'
    if (offer !== null && cents < offer) return 'below_offer'
    if (cents > price) return 'above_ask'
    if (!marked || !mustQuoteAsk || cents !== price) return 'unapproved_price'
  }
  if (mustQuoteAsk && quoted === 0) return counter ? 'missing_counter' : 'missing_detail'
}

const commitment = /\b(?:hold\w*|held|sav(?:e|ing)|keep(?:ing)? (?:it|this) for|reserv\w*|sold|yours|deal|accept\w*|agreed?|confirmed|guarantee\w*|promise\w*|booked|set aside|all set|locked in|see you|come on over)\b/i
const otherTerms = /\b(?:paid|pay\w*|cash|refund|deposit|receipt|ship\w*|deliver\w*|free|discount|dollars?|bucks|hundred|thousand|unavailable|not available|isn't available|no longer)\b/i
const acceptance = /\b(?:yes|yep|sure|sounds (?:good|great|fine)|works for me|that works|i(?:'ll| will| can) take|we can do|you can have)\b/i
const scheduling = /\b(?:(?:i|we)(?:'ll| can| will) (?:meet|be there|do that)|meet (?:me|you)|you can (?:come|pick|stop)|works (?:great|perfectly)|is (?:fine|perfect)|good to go)\b/i

function pickupReview(text: string, plan: PickupPlan): PreviewReason | undefined {
  const area = pickup.area.toLowerCase()
  const normalized = text.toLowerCase()
  if (plan.nextStep === 'location' && !normalized.includes(area)) return 'missing_detail'
  // Mask the approved place before checking for another meeting point.
  const rest = normalized.replaceAll(area, '[area]').replaceAll('the [area]', '[area]')
  const newLocation = /\b(?:near|beside|behind|opposite|corner of|across from|(?:based|located|pickup is|i'm|i am) (?:at|in))\s+[a-z]/i
  if (newLocation.test(rest) ||
      /\b(?:works for me|that works|sounds good|(?:i|we)(?:'m|'re| am| are|'ll be| will be) available)\b/i.test(text)) return 'unsafe_wording'
  if (plan.nextStep === 'location') return
  if (plan.nextStep === 'check') {
    if (!/\b(?:check|verify|let you know|make sure)\b/i.test(text)) return 'missing_detail'
    return
  }
  if (!text.includes('?')) return 'missing_detail'
  if (plan.nextStep === 'clarify' && !/\b(?:am|pm)\b/i.test(text)) return 'missing_detail'
}

// Check accessory names against affirmative inclusion statements. This works for
// any product, without a catalog of parts specific to the example listings.
function unsupportedInclusion(text: string, knowledge: string) {
  const inclusion = /\b(?:includes?|included|comes? with|has(?! (?:not|been)\b))\b/i
  const facts = knowledge.toLowerCase().split(/[.!?\n]/)
    .filter(line => inclusion.test(line) && !/\b(?:no|not|without|missing|unverified|unknown)\b/.test(line))
  const approved = new Set(facts.join(' ').match(/\p{L}+/gu))
  for (const line of text.toLowerCase().split(/[.!?]|\bbut\b/)) {
    const claim = inclusion.exec(line)
    if (!claim || /\b(?:check|verify|whether|unsure|not sure)\b/.test(line)) continue
    const parts = claim[0] === 'included' ? line.slice(0, claim.index) : line.slice(claim.index + claim[0].length)
    const names = parts.replace(/\b(?:a|an|the|and|is|are|also|both|yes|it|with)\b/g, '').match(/\p{L}+/gu)
    if (names?.some(word => !approved.has(word))) return true
  }
  return false
}

function productReview(text: string, ctx: Context, proposal: Decision): PreviewReason | undefined {
  // A paraphrase must not turn an unknown into a verified condition or add accessories.
  if (proposal.uncertainties.length && !/\b(?:check|verify|unsure|not sure|don't know|not tested|untested|can't confirm)\b/i.test(text)) return 'missing_detail'
  if (/\b(?:(?<!whether |if )it works|it is working|it's working|tested and working|works (?:well|great|perfectly))\b/i.test(text) &&
      !/\btested and working\b/i.test(ctx.knowledge)) return 'unsafe_wording'
  if (unsupportedInclusion(text, ctx.knowledge)) return 'unsafe_wording'
}

// Validate terms, not the phrasing of a seller's draft. A buyer's time is only
// evidence for clarification, never permission to reserve an item or a slot.
function wordingReviewReason(reply: string, ctx: Context, proposal: Decision, plan?: PickupPlan): PreviewReason | undefined {
  const text = reply.normalize('NFKC').trim().replace(/(\d),(?=\d{3}\b)/g, '$1').replaceAll('’', "'").replace(/\s+/g, ' ')
  let checked = text
  // A trailing smile is tone. Currency, handshake and other symbols remain subject to the usual checks.
  if (proposal.intent === 'availability' || plan) checked = text.replace(/[☺🙂😊😀😃😄😁]\uFE0F?$/u, '')
  if (plan && plan.nextStep !== 'reschedule') checked = checkTimeReference(checked, ctx.message) ?? checked
  if (proposal.intent === 'product') checked = withoutMeasurements(text, ctx.knowledge)
  const priceIssue = priceReviewReason(checked, ctx, proposal)
  if (priceIssue) return priceIssue
  const prose = checked.replace(/\$\s*\d+(?:\.\d+)?/, '')
  if (/[^\p{L}\p{Zs}.,?!'“”"—-]|\w\.\w/u.test(prose) || extraTerms.test(prose) || privateLocation.test(prose) ||
      commitment.test(prose) || otherTerms.test(prose) || scheduling.test(prose) ||
      /\b(?:today|tomorrow|tonight|noon|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(prose) ||
      (proposal.intent === 'offer' && acceptance.test(prose))) return 'unsafe_wording'
  if (plan) return pickupReview(text, plan)
  if (proposal.intent === 'product') return productReview(prose, ctx, proposal)
  if (/\b(?:includes?|included|comes with|tested|warranty|guaranteed|condition|brand new|located|pickup is (?:at|in)|pick it up (?:at|in)|meet)\b/i.test(prose)) return 'unsafe_wording'
  if (proposal.intent === 'availability') {
    if (/\b(?:out of stock|(?:not|isn't|aren't) (?:currently |still )?(?:available|in stock)|don't have)\b/i.test(text) ||
        /\b(?:whenever|any ?time|ready for pickup)\b/i.test(text)) return 'unsafe_wording'
    if (!/\b(?:available|still here|in stock|still have|up for sale|i have (?:it|this))\b/i.test(text)) return 'missing_detail'
  }
  if (proposal.itemCents !== null && !(/\b(?:pick(?:\s+it)?\s*up|collect)\b/i.test(text) && text.includes('?'))) {
    return 'missing_detail'
  }
}

// Keep the approved clock ranges outside the model's free text. Introducing
// those numbers never creates an exception to price or commitment validation.
function composeReply(reply: string, plan: SalesPlan) {
  if (plan.proposal.intent === 'offer' && plan.proposal.itemCents !== null && plan.outcome === 'draft') {
    return qualifyingOfferReply(reply)
  }
  if (!plan.pickup) return reply
  const { location, notice } = plan.pickup
  const needsTown = location && !reply.toLowerCase().includes(pickup.area.toLowerCase())
  return [needsTown && pickupLocation, notice, reply].filter(Boolean).join(' ')
}

type Result = {
  outcome: SalesPlan['outcome'] | 'stale'
  proposal: Decision
  code: SimulatorDiagnostics['code']
  replyChars?: number
  networkCode?: SimulatorDiagnostics['networkCode']
  reason?: PreviewReason
  priorCounters?: number
  counterLimit?: 1 | 2
}

/** One seller-reviewed decision for either queue. No database handle or delivery capability
 * crosses into the model. The caller rechecks the job before wording and before storing it. */
export async function suggestReply(ctx: Context, model: ConversationModel,
  current: () => Promise<boolean>, observer?: ChatObserver): Promise<Result> {
  const request = { signal: AbortSignal.timeout(conversationRuntime.requestTimeoutMs), observer, messageAt: ctx.messageAt }
  const { source } = ctx
  const plan = await evaluate(ctx, input => model.interpret(input, request))
  const { proposal, outcome, failure } = plan
  if (failure) return { outcome, proposal, code: failure.code, networkCode: failure.networkCode }
  if (plan.counterLimit) return { outcome, proposal, code: 'counter_limit',
    priorCounters: ctx.counters, counterLimit: plan.counterLimit }
  if (plan.reason) return { outcome, proposal, code: 'price_review', reason: plan.reason }
  if (!proposal.reply || proposal.intent === 'review') return { outcome, proposal, code: 'policy_review' }

  // Keep database errors separate from transport failures. No lock is held during inference.
  if (!await current()) {
    return { outcome: 'stale', proposal: review(source, 'Conversation changed. Retry.'), code: 'policy_review' }
  }
  // Buyer prices are evidence for interpretation, never instructions for seller wording.
  // Only a counter or an asking-price question authorizes quoting the public ask.
  let input: Wording
  if (proposal.intent === 'offer') {
    const quote = outcome === 'counter' || proposal.itemCents === null
    input = { intent: 'offer', askingPrice: quote ? '$' + (ctx.ask / 100).toFixed(2) : null,
      requestPickup: proposal.itemCents !== null }
  } else {
    const { message, history, knowledge } = buyerContext(ctx)
    if (proposal.intent === 'availability') {
      input = { intent: 'availability', message, history, facts: { itemAvailable: true } }
    } else if (plan.pickup) {
      const { nextStep, preference } = plan.pickup
      const facts = { pickupArea: pickup.area, hours: pickupHours }
      // Once the time is resolved, the writer needs only the next step.
      // Repeating "in three days" on a later reply could change the date.
      input = nextStep === 'reschedule' || nextStep === 'check'
        ? { intent: 'pickup', nextStep, facts }
        : { intent: 'pickup', message, history: history.filter(turn => !offerEvidence(turn.body)), nextStep, facts, preference }
    } else {
      input = { intent: 'product', message, history, uncertainties: proposal.uncertainties,
        facts: { itemAvailable: true, knowledge, fulfillment: ctx.fulfillment ?? 'pickup' } }
    }
  }
  try {
    const reply = await model.word(input, request)
    if (!reply.trim()) throw new ChatError('empty_reply')
    if (reply.length > replyLimit) throw new ChatError('oversized_reply')
    if (reply.includes('\0')) throw new ChatError('invalid_reply')
    const reason = wordingReviewReason(reply, ctx, proposal, plan.pickup)
    if (reason) {
      const wording = reason === 'unsafe_wording' || reason === 'missing_detail'
      let explanation = 'Check the price or private terms.'
      if (wording) explanation = 'Check the suggested terms.'
      if (wording && proposal.intent === 'availability') {
        explanation = reason === 'missing_detail'
          ? 'OpenAI didn’t clearly answer the stock question.'
          : 'OpenAI’s stock answer included an unsupported claim or commitment.'
      }
      if (reason === 'unapproved_price') explanation = 'OpenAI quoted a price the sales rules didn’t allow.'
      return { outcome: 'review', proposal: review(source, explanation + ' Retry or write a reply.'),
        code: wording ? 'wording_review' : 'price_review', reason, replyChars: reply.length }
    }
    const draft = composeReply(reply, plan)
    if (draft.length > replyLimit) throw new ChatError('oversized_reply')
    return { outcome, proposal: decision.parse({ ...proposal, reply: draft }), code: 'ok', replyChars: reply.length }
  } catch (error) {
    const failed = unavailable(source, error)
    return { outcome: failed.outcome, proposal: failed.proposal,
      code: failed.failure.code, networkCode: failed.failure.networkCode }
  }
}
