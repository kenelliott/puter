// Public recurring pickup terms for buyer conversations. Listing publication
// fields and private calendar events are separate from these standing hours.
export const pickup = {
  area: 'Tom Bean',
  timeZone: 'America/Chicago',
  opens: 8, breakStart: 15, breakEnd: 17, closes: 22,
} as const

function hour(value: number) {
  return (value % 12 || 12) + (value < 12 ? ' AM' : ' PM')
}

const start = hour(pickup.opens)
const pause = hour(pickup.breakStart)
const resume = hour(pickup.breakEnd)
const end = hour(pickup.closes)

export const weekdayHours = start + ' to ' + pause + ' and ' + resume + ' to ' + end
export const weekendHours = start + ' to ' + end
export const pickupHours = 'Monday through Friday ' + weekdayHours + '. Saturday and Sunday ' + weekendHours + '. Central time.'
export const weekdayBreak = 'I’m unavailable between ' + pause + ' and ' + resume + ' Monday through Friday.'
export const pickupLocation = 'Pickup is in ' + pickup.area + '.'
