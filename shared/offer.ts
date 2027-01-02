// Another condition changes what the amount buys. Never drop it from a suggested reply.
export const extraTerms = /\b(?:trade|bundle|ship(?:ping|ped)?|deliver(?:y|ed)?|hold|reserve|fees?|deposit|plus|off)\b/i
const otherCurrency = /\b(?:cad|aud|nzd|eur|gbp|mxn|pesos?|euros?|pounds?|canadian|australian)\b/
const conditionalOrNegative = /\b(?:if|not|can't|cannot|won't|couldn't|don't|wouldn't|was|paid)\b/
const otherNumber = /\b(?:at|by|around|before|after|time|pick ?up|watts?|model|qty|quantity|each)\b/

/** Evidence for one USD item amount in a pickup conversation. Never reuse a price from an earlier turn. */
export function offerEvidence(message: string) {
  const text = message.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
  const pickup = / (i can pick (?:it )?up (?:this afternoon|today|tomorrow)[.!]?)$/.exec(text)
  const offer = pickup ? text.slice(0, pickup.index) : text
  // Anchor the whole message to reject additional numbers, ranges, quantities and partial decimals.
  const match = /^([a-z' ,!?]*?)(\$ ?)?(\d{1,8}(?:\.\d{1,2})?)(?: (usd|dollars))?(?: for (?:it|this|that))?[?!.]*$/.exec(offer)
  if (!match) return
  const [, lead, symbol, amount, currency] = match
  if (lead && !lead.endsWith(' ')) return
  const prefix = lead.trim()
  if (extraTerms.test(prefix) || otherCurrency.test(prefix) || conditionalOrNegative.test(prefix) || otherNumber.test(prefix)) return
  const [dollars, fraction = ''] = amount.split('.')
  const cents = Number(dollars) * 100 + Number(fraction.padEnd(2, '0'))
  return { amount, cents, prefix, marked: !!(symbol || currency), pickup: pickup?.[1] }
}

/** A bare number needs either an explicit offer cue or a recent price discussion. */
export function supportsPrice(quote: NonNullable<ReturnType<typeof offerEvidence>>, history: readonly { body: string }[]) {
  const cue = /\b(?:offer|take|accept|pay|can do|could do|you do|budget|max|maximum|go up to|stretch to|how about|what about)\b/
  if (quote.marked || cue.test(quote.prefix)) return true
  return /^(?:ok(?:ay)?[,]?|then|and)?$/.test(quote.prefix) &&
    history.some(m => /\$\s*\d/.test(m.body))
}

const offerPrefix = /^(?:(?:will|would|can) you (?:take|accept)|can you do|i offer|best i can do is|i can do|how about|what about|i can pay|i could stretch to)?$/

/** Only count clear bids. A question about lowering a reference price is not an offer. */
export function directOffer(message: string, history: readonly { body: string }[]) {
  const quote = offerEvidence(message)
  if (quote && offerPrefix.test(quote.prefix) && supportsPrice(quote, history)) return quote
}
