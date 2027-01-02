// A buyer can propose a time while asking something else. This is evidence of a
// preference only. There is no calendar or seller confirmation in this engine.
const day = /\b(?:today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i
const clock = /\b([01]?\d|2[0-3])(?::([0-5]\d))?(?:\s*([ap])\.?m\.?)?\b/i
const pickup = /\b(?:pick\s*(?:it\s+|this\s+)?up|collect|swing by|come by|stop by)\b/i
const money = /[$€£¥%]|\b(?:dollars?|usd|bucks|cash|offer|accept|price|pay|discount|cost|cents?)\b/i
export const asksArea = /\b(?:where|location|located|what area|which area|what part of town)\b/i
export const privateLocation = /\b(?:address|street|house number|zip\s*code|cross streets?|exact location|gps|directions)\b/i

/** Recognize one buyer-supplied day or clock time without inferring a date or AM/PM. */
export function pickupPreference(message: string) {
  const text = message.normalize('NFKC')
  if (money.test(text)) return
  const when = day.exec(text)?.[0]
  const match = clock.exec(text)
  if (!match) {
    if (!/\d/.test(text) && when && pickup.test(text)) return { when, time: null, ambiguous: false }
    return
  }
  const [time, hour, minutes, period] = match
  const before = text.slice(0, match.index)
  const after = text.slice(match.index + time.length)
  // Never hide another amount, range, phone number, decimal or quantity as a clock.
  if (/[\d:]|[.,-]$/.test(before.trimEnd()) || /\d|^:/.test(after) ||
      /^\s*(?:items?|units?|people|pieces?|of them|qt|quarts?|watts?)\b/i.test(after)) return
  if (period && (Number(hour) < 1 || Number(hour) > 12)) return
  const explicit = !!minutes || !!period
  if (!explicit) {
    if (!pickup.test(text) && !when) return
    if (!/\b(?:at|by|around|about|after|before|today|tomorrow)\s*$/i.test(before)) return
  }
  const ambiguous = !period && Number(hour) > 0 && Number(hour) <= 12
  return { when, time, ambiguous }
}

/** Allow the buyer's time in a question or an explicit availability check.
 * Never infer a meridiem, change the time, or turn the reference into an appointment. */
export function checkTimeReference(reply: string, message: string) {
  const proposed = pickupPreference(message)
  if (!proposed || money.test(reply)) return
  // A question can repeat the same day or the same hour ("3 AM or 3 PM?").
  const days = new RegExp(day.source, 'gi')
  if (reply.match(days)?.some(value => value.toLowerCase() !== proposed.when?.toLowerCase())) return
  const times = new RegExp(clock.source, 'gi')
  const original = proposed.time && clock.exec(proposed.time)
  for (const reference of reply.matchAll(times)) {
    if (!original || Number(original[1]) !== Number(reference[1]) ||
        (original[2] ?? '00') !== (reference[2] ?? '00')) return
    if (original[3] && original[3].toLowerCase() !== reference[3]?.toLowerCase()) return
    const before = reply.slice(0, reference.index)
    const after = reply.slice(reference.index + reference[0].length)
    // A bare matching digit is still not evidence that the writer meant a time.
    if (!reference[2] && !reference[3] && !/\b(?:at|by|around|before|after|mean|meant|time)\s*$/i.test(before) &&
        !/^\s*(?:today|tomorrow|tonight|am|pm)\b/i.test(after)) return
    const sentence = after.split(/[.!]/, 1)[0]
    const checking = /\b(?:check|see if|find out|make sure)\b[^.!?]*$/i.test(before)
    if (!sentence.includes('?') && (!checking || (proposed.ambiguous && reference[3]))) return
  }
  return reply.replace(times, '').replace(days, '')
}
