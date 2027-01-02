import { conversationRuntime, decision, replyLimit, type Decision } from '../../shared/conversation.ts'
import { extraTerms } from '../../shared/offer.ts'
import type { SimulatorDiagnostics } from '../../shared/simulator.ts'
import { buyerContext, evaluate, review, unavailable, type Context, type SalesPlan } from './sales.ts'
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

// A rewrite is only a seller preview. Keep verified facts and pickup areas verbatim,
// and reject new numbers, links, payment claims, commitments and fulfillment terms.
function wordingReviewReason(reply: string, ctx: Context, proposal: Decision): PreviewReason | undefined {
  const text = reply.normalize('NFKC').trim().replace(/(\d),(?=\d{3}\b)/g, '$1')
  const priceIssue = priceReviewReason(text, ctx, proposal)
  if (priceIssue) return priceIssue
  if (proposal.intent === 'product' || proposal.intent === 'pickup') {
    const withoutGreeting = (line: string) => line.replace(/^(?:hi|hello|hey)[,!]?\s+/i, '')
    if (withoutGreeting(text) !== withoutGreeting(proposal.reply!)) return 'missing_detail'
    return
  }
  const prose = text.replace(/\$\s*\d+(?:\.\d+)?/, '').replaceAll('’', "'").replace(/\s+/g, ' ')
  const commitment = /\b(?:hold\w*|held|save\w*|keep|reserv\w*|sold|yours|deal|accept\w*|agree\w*|confirm\w*|guarantee\w*|promise\w*|book\w*|set aside|all set|locked in)\b/i
  const otherTerms = /\b(?:paid|pay\w*|cash|refund|deposit|receipt|ship\w*|deliver\w*|meet|address|street|today|tomorrow|tonight|noon|free|discount|dollars?|bucks|hundred|thousand|unavailable|not available|isn't available|no longer)\b/i
  const newDetails = /\b(?:includes?|included|comes with|tested|warranty|guaranteed|condition|brand new|located|pickup is (?:at|in)|pick it up (?:at|in)|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i
  const acceptance = /\b(?:yes|yep|sure|sounds (?:good|great|fine)|works for me|that works|i(?:'ll| will| can) take|we can do|you can have)\b/i
  if (/[^\p{L}\p{Zs}.,?!'“”"—-]|\w\.\w/u.test(prose) || extraTerms.test(prose) || newDetails.test(prose) ||
      commitment.test(prose) || otherTerms.test(prose) ||
      (proposal.intent === 'offer' && acceptance.test(prose))) return 'unsafe_wording'
  if (proposal.intent === 'availability' && !/\b(?:available|still here)\b/i.test(text)) return 'missing_detail'
  if (proposal.itemCents !== null && !(/\b(?:pick(?:\s+it)?\s*up|collect)\b/i.test(text) && text.includes('?'))) {
    return 'missing_detail'
  }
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
  const request = { signal: AbortSignal.timeout(conversationRuntime.requestTimeoutMs), observer }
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
    const quote = outcome === 'counter' || proposal.itemCents === null ? 'asking' : 'omit'
    input = { intent: 'offer', guidance: proposal.reply, quote }
  } else {
    const { message, history } = buyerContext(ctx)
    input = { intent: proposal.intent, guidance: proposal.reply, message, history }
  }
  try {
    const reply = await model.word(input, request)
    if (!reply.trim()) throw new ChatError('empty_reply')
    if (reply.length > replyLimit) throw new ChatError('oversized_reply')
    if (reply.includes('\0')) throw new ChatError('invalid_reply')
    const reason = wordingReviewReason(reply, ctx, proposal)
    if (reason) {
      const wording = reason === 'unsafe_wording' || reason === 'missing_detail'
      let explanation = 'Check the price or private terms.'
      if (wording) explanation = 'Check the suggested terms.'
      if (reason === 'unapproved_price') explanation = 'Qwen quoted a price the sales rules didn’t allow.'
      return { outcome: 'review', proposal: review(source, explanation + ' Retry or write a reply.'),
        code: wording ? 'wording_review' : 'price_review', reason, replyChars: reply.length }
    }
    return { outcome, proposal: decision.parse({ ...proposal, reply }), code: 'ok', replyChars: reply.length }
  } catch (error) {
    const failed = unavailable(source, error)
    return { outcome: failed.outcome, proposal: failed.proposal,
      code: failed.failure.code, networkCode: failed.failure.networkCode }
  }
}
