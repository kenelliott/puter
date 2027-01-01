import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { offerEvidence } from '../../shared/offer.ts'

export const model = 'qwen3:4b'
export const interpretation = z.strictObject({
  source: z.uuid(),
  intent: z.enum(['availability', 'working', 'hook', 'working_and_hook', 'pickup_area', 'asking_price', 'offer', 'review']),
  amount: z.string().max(11).nullable().describe('Exact digits and decimal point in the latest item offer, without the currency sign. Null otherwise.'),
  greet: z.boolean(),
})
export type Interpretation = z.infer<typeof interpretation>
export type Turn = { sender: 'buyer' | 'seller'; body: string }
type Input = { source: string; message: string; knowledge: string; history: Turn[] }
export type Propose = (input: Input) => Promise<unknown>

export function localAssistant(mode: string, send: typeof fetch): Propose {
  if (mode !== 'dev') throw new Error('Development only')
  const instructions = readFileSync('sales-assistant.md', 'utf8')
  return async input => {
    // Bind the structured response to this request. Never ask the model to reproduce a prior turn's ID.
    const format = z.toJSONSchema(interpretation.extend({ source: z.enum([input.source]) }))
    const response = await send('http://host.docker.internal:11434/api/chat', {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(25000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, stream: false, think: false, options: { temperature: 0, num_predict: 256, num_ctx: 8192 },
        format,
        messages: [
          { role: 'system', content: instructions },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
    })
    if (!response.ok) throw new Error('Offline')
    const envelope = z.object({ done: z.literal(true), message: z.object({ content: z.string().max(3000) }) })
      .parse(await response.json())
    return JSON.parse(envelope.message.content)
  }
}

/** Deterministic simulator mode. Local AI never needs to match these sentence patterns. */
export async function rulesOnly({ source, message }: Input): Promise<Interpretation> {
  const text = message.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim()
  function result(intent: Interpretation['intent'], amount: string | null = null) {
    return { source, intent, amount, greet: false }
  }
  if (/^(?:hi[,! ]+)?(?:is (?:it|this)(?: still)? )?available[?!.]*$/.test(text)) return result('availability')
  if (/^does it work[?.!]*$/.test(text)) return result('working')
  if (/^(?:does it work[?.!]* ?)?is (?:the )?dough hook included[?.!]*$/.test(text)) {
    return result(text.includes('work') ? 'working_and_hook' : 'hook')
  }
  if (/^where (?:do i pick (?:it|this) up|is pickup|are you located)[?.!]*$/.test(text)) return result('pickup_area')
  if (/^what'?s your lowest[?.!]*$/.test(text)) return result('asking_price')
  const quote = offerEvidence(message)
  if (quote && /^(?:would you take|can you do|i offer|best i can do is|i can do|how about|what about|i can pay)?$/.test(quote.prefix)) {
    return result('offer', quote.amount)
  }
  return result('review')
}
