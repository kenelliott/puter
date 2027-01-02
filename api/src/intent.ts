import { z } from 'zod'
import { offerEvidence } from '../../shared/offer.ts'
import { conversationRuntime } from '../../shared/conversation.ts'
import { asksArea, asksHours, pickupPreference } from './pickup.ts'

export const model = conversationRuntime.model
export const interpretation = z.strictObject({
  source: z.uuid(),
  intent: z.enum(['availability', 'product', 'working', 'hook', 'working_and_hook',
    'pickup_area', 'pickup_time', 'asking_price', 'offer', 'review']),
  amount: z.string().max(11).nullable().describe('Exact digits and decimal point in the latest item offer, without the currency sign. Null otherwise.'),
  greet: z.boolean(),
})
export type Interpretation = z.infer<typeof interpretation>
export type Turn = { sender: 'buyer' | 'seller'; body: string }
export type Input = { source: string; message: string; knowledge: string; history: Turn[] }
export type Propose = (input: Input) => Promise<unknown>

/** Explicit offline baseline. It uses the same decision checks as the model. */
export async function rulesOnly({ source, message }: Input): Promise<Interpretation> {
  const text = message.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()
  function result(intent: Interpretation['intent'], amount: string | null = null) {
    return { source, intent, amount, greet: false }
  }
  if (/^(?:hi[,! ]+)?(?:is (?:it|this(?: item)?)(?: still)? )?(?:available|in stock)[?!.]*$/.test(text) ||
      /^do you (?:still )?have (?:it|this(?: item)?) in stock[?!.]*$/.test(text)) return result('availability')
  if (/^does it work[?.!]*$/.test(text)) return result('working')
  if (/^(?:does it work[?.!]* ?)?is (?:the )?dough hook included[?.!]*$/.test(text)) {
    return result(text.includes('work') ? 'working_and_hook' : 'hook')
  }
  if (pickupPreference(text) || (asksHours.test(text) && /\b(?:pick\s*(?:it\s+)?up|collect|come by)\b/.test(text))) {
    return result(asksArea.test(text) ? 'pickup_area' : 'pickup_time')
  }
  if (/^where (?:do i pick (?:it|this) up|is pickup|(?:are )?you located)[?.!]*$/.test(text)) return result('pickup_area')
  if (/^what'?s your lowest[?.!]*$/.test(text)) return result('asking_price')
  const quote = offerEvidence(message)
  if (quote && /^(?:would you take|(?:will|would) you accept|can you do|i offer|best i can do is|i can do|how about|what about|i can pay)?$/.test(quote.prefix)) {
    return result('offer', quote.amount)
  }
  return result('review')
}
