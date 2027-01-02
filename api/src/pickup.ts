import { pickup as schedule, weekdayBreak, weekendHours } from '../../shared/pickup.ts'

// A proposed time is evidence of a preference only, never a reservation.
const day = /\b(?:today|tomorrow|tonight|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|weekends?|weekdays?)\b/i
const dayCounts = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const count = '(\\d{1,3}|a|' + dayCounts.join('|') + ')'
const relativeDay = new RegExp('\\b(?:in\\s+' + count + '\\s+days?|' + count +
  '\\s+days?\\s+from\\s+(?:today|now)|day\\s+after\\s+tomorrow)\\b', 'i')
const clock = /\b([01]?\d|2[0-3])(?::([0-5]\d))?(?:\s*([ap])\.?m\.?)?\b/i
const pickup = /\b(?:pick\s*(?:it\s+|this\s+)?up|collect|swing by|come by|stop by)\b/i
const money = /[$€£¥%]|\b(?:dollars?|usd|bucks|cash|offer|accept|price|pay|discount|cost|cents?)\b/i
export const asksArea = /\b(?:where|location|located|what area|which area|what part of town)\b/i
export const privateLocation = /\b(?:address|street|house number|zip\s*code|cross streets?|exact location|gps|directions)\b/i
export const asksHours = /\b(?:when|what time|what days?|hours|schedule|how late|how early)\b/i

/** Recognize one buyer-supplied day or clock time without guessing AM/PM. */
export function pickupPreference(message: string) {
  const normalized = message.normalize('NFKC')
  if (money.test(normalized)) return
  // Remove just one complete date phrase before counting clock values. A
  // second time, price or quantity must still fail the single-time check.
  const relative = relativeDay.exec(normalized)
  const text = relative ? normalized.replace(relativeDay, ' ') : normalized
  if (relative && (relativeDay.test(text) || day.test(text))) return
  const when = relative?.[0] ?? day.exec(text)?.[0]
  const match = clock.exec(text)
  if (!match) {
    if (!/\d/.test(text) && when && (pickup.test(text) || asksHours.test(text))) return { when, time: null, ambiguous: false }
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

const central = new Intl.DateTimeFormat('en-US', {
  timeZone: schedule.timeZone, year: 'numeric', month: 'numeric', day: 'numeric',
  hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
})
const timestamp = new Intl.DateTimeFormat('en-US', {
  timeZone: schedule.timeZone, dateStyle: 'full', timeStyle: 'short',
})
const dateLabel = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'full' })

// Represent local calendar fields on a UTC grid for arithmetic only. Adding
// 24 hours to an instant can skip or repeat a date when Central time changes.
function localCalendar(at: number) {
  const parts = Object.fromEntries(central.formatToParts(at).map(part => [part.type, Number(part.value)]))
  return { date: new Date(Date.UTC(parts.year, parts.month - 1, parts.day)), minutes: parts.hour * 60 + parts.minute }
}

function relativeDate(when: string | undefined, messageAt: number) {
  if (!when) return
  const match = relativeDay.exec(when)
  if (!match && !/^(?:today|tomorrow|tonight)$/i.test(when)) return
  const value = (match?.[1] ?? match?.[2])?.toLowerCase()
  let days = /^tomorrow$/i.test(when) ? 1 : 0
  if (match) {
    if (!value) days = 2 // day after tomorrow
    else if (value === 'a') days = 1
    else days = /^\d+$/.test(value) ? Number(value) : dayCounts.indexOf(value)
  }
  const { date } = localCalendar(messageAt)
  date.setUTCDate(date.getUTCDate() + days)
  return date
}

type PickupDay = 'weekday' | 'weekend' | 'unknown'

function pickupDay(when: string | undefined, date: Date | undefined): PickupDay {
  if (date) return [0, 6].includes(date.getUTCDay()) ? 'weekend' : 'weekday'
  if (!when) return 'unknown'
  return /^(?:sat|sun|weekend)/i.test(when) ? 'weekend' : 'weekday'
}

type NextStep = 'location' | 'clarify' | 'askDay' | 'askTime' | 'reschedule' | 'check'
export type PickupPlan = {
  preference: ReturnType<typeof pickupPreference>
  date?: string
  location: boolean
  nextStep: NextStep
  notice: string
}

/** Resolve the buyer's request once per turn. Only trusted statements about
 * recurring hours may introduce new clock values into the seller's draft. */
export function planPickup(message: string, areaRequested: boolean, messageAt: number, now = messageAt): PickupPlan {
  const preference = pickupPreference(message)
  const location = areaRequested || asksArea.test(message)
  const date = relativeDate(preference?.when, messageAt)
  const plan = (nextStep: NextStep, notice = '') => ({
    preference, location, nextStep, notice, date: date && dateLabel.format(date),
  })
  if (!preference && location && !asksHours.test(message)) return plan('location')
  const kind = pickupDay(preference?.when ?? day.exec(message)?.[0], date)
  const hours = kind === 'weekend' ? 'Weekend pickup hours are ' + weekendHours + '.'
    : 'Pickup hours are ' + weekendHours + ' daily. ' + weekdayBreak
  const match = preference?.time && clock.exec(preference.time)
  if (!match) return plan('askTime', hours)
  const [, value, minutes, period] = match
  // All boundaries are on the hour. The opening hour is included and the
  // closing hour is excluded, including the afternoon break on weekdays.
  const hour = period ? Number(value) % 12 + (period.toLowerCase() === 'p' ? 12 : 0) : Number(value)
  if (preference.ambiguous) {
    const afternoon = hour % 12 + 12
    const inBreak = afternoon >= schedule.breakStart && afternoon < schedule.breakEnd
    // For "Monday at 3", neither 3 AM nor 3 PM is possible. Ask for a
    // different time without deciding which one the buyer meant.
    if (kind === 'weekday' && inBreak && hour < schedule.opens) return plan('reschedule', weekdayBreak)
    return plan('clarify', inBreak && kind === 'unknown' ? weekdayBreak : '')
  }
  if (hour < schedule.opens || hour >= schedule.closes) return plan('reschedule', hours)
  const inBreak = hour >= schedule.breakStart && hour < schedule.breakEnd
  if (kind === 'unknown') return plan('askDay', inBreak ? weekdayBreak : '')
  if (kind === 'weekday' && inBreak) return plan('reschedule', weekdayBreak)
  if (date) {
    const current = localCalendar(now)
    if (date < current.date || (date.getTime() === current.date.getTime() && hour * 60 + Number(minutes ?? 0) < current.minutes)) {
      return plan('reschedule', 'That pickup time has already passed.')
    }
  }
  return plan('check')
}

/** Only server timestamps and computed calendar facts enter model instructions.
 * Buyer text stays in the user message. A retry keeps the original date anchor. */
export function pickupTiming(message: string, messageAt: number, now: number, includeClock = false) {
  const plan = planPickup(message, false, messageAt, now)
  if (!includeClock && !plan.date) return ''
  const format = (at: number) => timestamp.format(at).replace(/\s+/g, ' ')
  const facts = [
    'Resolve relative dates from the buyer message time in ' + schedule.timeZone + ', ' + format(messageAt) + '.',
  ]
  if (format(messageAt) !== format(now)) facts.push('It is now ' + format(now) + '.')
  if (plan.date) facts.push('The requested pickup date is ' + plan.date + '.')
  if (plan.nextStep === 'reschedule') {
    facts.push('The requested time is outside pickup hours or has passed. ' + plan.notice)
  } else if (plan.nextStep === 'check') {
    facts.push('That time is within regular hours. The seller still needs to check their schedule.')
  }
  return facts.join(' ')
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
