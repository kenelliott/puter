import { suspicious } from './conversation.ts'
import { directOffer } from './offer.ts'

export const interestWindowMs = 7 * 24 * 60 * 60 * 1000
export type Inquiry = {
  sender: 'buyer' | 'seller'; buyer: string; body: string; at: number; offerCents?: number | null
}
export type Interest = {
  otherInterestedBuyers: number
  otherBuyersWhoMadeOffers: number
  otherBuyersDiscussingPickup: number
  lastOtherInquiry: string | null
}

// A buyer can decline shipping or pass by for pickup without declining the item.
const withdrawals = [
  /\b(?:no longer|not) interested\b(?! in (?:shipping|delivery|pickup|a trade))/,
  /\bpass(?: on (?:it|this))?(?:[.! ,]*$|[, ]+thanks\b)/,
  /\b(?:i(?:'ll| will| have to)|going to|gonna) pass\b(?! by)/,
  /\b(?:never ?mind|no (?:thanks|thank you)|changed my mind|decided against it)\b/,
  /\bi'm all set(?:[.! ,]*$|[, ]+thanks\b)/,
  /\b(?:found|bought|got) (?:another|one)\b(?! (?:more )?(?:question|thing))/,
  /\b(?:don'?t|no longer) (?:want|need) (?:it|this)\b/,
]
const pickup = /\b(?:pick[ -]?(?:(?:it|this) )?up|collect|swing by|come by|stop by)\b/
const greeting = /^(?:hi|hey|hello|ok(?:ay)?|thanks?(?: you)?)?[\s?!.]*$/
const inquiry = /\?|\b(?:available|interested|still have|still for sale|you got this|i (?:want|need)|i(?:'ll| will) (?:take|buy)|i'd like|where|how much|how long|what (?:is|color|size)|does (?:it|this))\b/

function recency(elapsed: number) {
  const minutes = Math.floor(elapsed / 60000)
  if (!minutes) return 'just now'
  const [amount, unit] = minutes < 60 ? [minutes, 'minute'] :
    minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day']
  return amount + ' ' + unit + (amount === 1 ? '' : 's') + ' ago'
}

/** Supply one item's inbox OR its simulation. Never include identities, text or amounts in the result. */
export function summarizeInterest(messages: readonly Inquiry[], currentBuyer: string, now: number): Interest {
  const active = new Map<string, { at: number; offered: boolean; pickup: boolean }>()
  const recent = messages.filter(m => m.sender === 'buyer' && m.buyer !== currentBuyer &&
    m.at >= now - interestWindowMs && m.at <= now)
  for (const { buyer, body, at, offerCents } of recent.sort((a, b) => a.at - b.at)) {
    const text = body.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()
    if (withdrawals.some(pattern => pattern.test(text))) {
      active.delete(buyer)
      continue
    }
    if (suspicious.test(text) || greeting.test(text)) continue
    // Don't use price history from another thread to interpret a bare number.
    const offered = (offerCents ?? 0) > 0 || !!directOffer(text, [])?.cents
    const collecting = pickup.test(text)
    if (!offered && !collecting && !inquiry.test(text)) continue
    const prior = active.get(buyer)
    active.set(buyer, { at, offered: offered || !!prior?.offered, pickup: collecting || !!prior?.pickup })
  }
  let latest = 0
  let offers = 0
  let pickups = 0
  for (const buyer of active.values()) {
    latest = Math.max(latest, buyer.at)
    if (buyer.offered) offers++
    if (buyer.pickup) pickups++
  }
  return {
    otherInterestedBuyers: active.size,
    otherBuyersWhoMadeOffers: offers,
    otherBuyersDiscussingPickup: pickups,
    lastOtherInquiry: active.size ? recency(now - latest) : null,
  }
}
