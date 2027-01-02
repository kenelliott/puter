import { readFileSync } from 'node:fs'
import { z } from 'zod'
import { conversationRuntime, replyLimit } from '../../shared/conversation.ts'
import type { Interest } from '../../shared/interest.ts'
import { pickupHours, pickupLocation } from '../../shared/pickup.ts'
import type { Transport } from './openai.ts'
import { pickupTiming } from './pickup.ts'
import { ChatError, observeUpload, type ChatObserver } from './simulator-diagnostics.ts'

export type Turn = { sender: 'buyer' | 'seller'; body: string }
type DraftInput = {
  message: string; messageAt: number; history: Turn[]; knowledge: string
  fulfillment: 'pickup' | 'shipping' | 'both'; status: 'available' | 'pending'
  askingCents: number; minimumCents: number; interest: Interest
}
export type ConversationModel = (input: DraftInput, observer?: ChatObserver) => Promise<string>

const answer = z.strictObject({ reply: z.string() })
const schema = z.toJSONSchema(answer)
const usd = (cents: number) => '$' + (cents / 100).toFixed(2)

// Read the mounted prompt on each request so Retry picks up the seller’s edits.
// Buyer text and listing knowledge stay in the data message, separate from seller terms.
function instructions(input: DraftInput) {
  // Only the sales assistant receives the approved floor. Never add it to the transcript or diagnostics.
  const terms = 'The stock status is ' + input.status + '. Asking price ' + usd(input.askingCents) +
    '. Private minimum ' + usd(input.minimumCents) + '.'
  const fulfillment = input.fulfillment === 'shipping'
    ? 'Shipping only. No local pickup. Ask the seller to check payment and shipping terms.'
    : pickupLocation + ' ' + pickupHours + ' ' + pickupTiming(input.message, input.messageAt, Date.now())
  const activity = 'Other buyers for this item in the last 7 days\n' + JSON.stringify(input.interest)
  return [readFileSync('sales-assistant.md', 'utf8').trim(), terms, fulfillment, activity].join('\n')
}

/** One tool-free draft. Decode the transport and storage format without judging or editing the text. */
export function openAIConversation(mode: string, send?: Transport): ConversationModel {
  if (mode !== 'dev') throw new Error('Development only')
  return async (input, observer) => {
    if (!send) throw new ChatError('provider_disabled')
    const { endpoint, model, maxOutputTokens, requestTimeoutMs } = conversationRuntime
    const signal = AbortSignal.timeout(requestTimeoutMs)
    const { knowledge, history, message } = input
    const body = JSON.stringify({
      model, store: false, stream: false, temperature: 0, max_output_tokens: maxOutputTokens,
      text: { format: { type: 'json_schema', name: 'seller_prompt', strict: true, schema } },
      input: [
        { role: 'system', content: instructions(input) },
        { role: 'user', content: JSON.stringify({ knowledge, history, message }) },
      ],
    })
    observer?.request(history.length + 1, Buffer.byteLength(body))
    let response: Response
    try {
      response = await observeUpload(observer, () => send(endpoint, {
        method: 'POST', redirect: 'error', credentials: 'omit', signal,
        headers: { 'Content-Type': 'application/json' }, body,
      }))
    } catch (error) {
      throw new ChatError(signal.aborted ? 'headers_timeout' : 'network_error', error)
    }
    observer?.headers(response.status)
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new ChatError('http_error')
    }
    let value: unknown
    try {
      value = await response.json()
    } catch (error) {
      if (signal.aborted) throw new ChatError('body_timeout')
      throw new ChatError(error instanceof SyntaxError ? 'invalid_json' : 'body_error', error)
    }
    observer?.usage(value)
    // A refusal, tool call or incomplete response cannot become a draft.
    const status = z.object({ status: z.string() }).safeParse(value)
    if (status.success && status.data.status === 'incomplete') throw new ChatError('incomplete')
    const envelope = z.object({
      status: z.literal('completed'),
      output: z.tuple([z.object({
        type: z.literal('message'), role: z.literal('assistant'), status: z.literal('completed'),
        content: z.tuple([z.object({ type: z.literal('output_text'), text: z.string().max(replyLimit) })]),
      })]),
    }).safeParse(value)
    if (!envelope.success) throw new ChatError('invalid_response')
    const content = envelope.data.output[0].content[0].text
    let decoded: unknown
    try {
      decoded = JSON.parse(content)
    } catch {
      throw new ChatError('invalid_model_json')
    }
    const result = answer.safeParse(decoded)
    if (!result.success) throw new ChatError('invalid_wording')
    const { reply } = result.data
    if (!reply.trim()) throw new ChatError('empty_reply')
    // PostgreSQL jsonb cannot store NUL or unpaired UTF-16 surrogates.
    if (/[\0\uD800-\uDFFF]/u.test(reply)) throw new ChatError('invalid_reply')
    return reply
  }
}
