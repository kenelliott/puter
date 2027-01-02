import type { Interest } from '../../shared/interest.ts'
import { assessMessage, draft, review, type Context } from './sales.ts'
import type { ConversationModel } from './simulator-chat.ts'
import { ChatError } from './simulator-diagnostics.ts'

export function unavailable(source: string, error: unknown) {
  const failure = error instanceof ChatError ? error : new ChatError('unexpected_error')
  return { outcome: 'unavailable' as const, failure,
    proposal: review(source, failure.code === 'provider_disabled'
      ? 'OpenAI is disabled. Write a reply manually.'
      : 'OpenAI returned no usable response. Retry or write a reply.') }
}

/** Edge binds evidence to a pasted message. A draft cannot supply or change any sale terms. */
export async function suggestReply(ctx: Context & { interest: Interest }, model: ConversationModel) {
  const { blocked, history, offer, counter } = assessMessage(ctx)
  if (blocked) return { outcome: 'review', proposal: blocked }
  const { source, message, messageAt, knowledge, fulfillment, ask, minimum } = ctx
  try {
    const reply = await model({ interest: ctx.interest, message, messageAt, history, knowledge, fulfillment,
      status: 'available', askingCents: ask, minimumCents: minimum })
    const proposal = { ...(offer ?? draft(source, 'conversation')), reply }
    return { outcome: counter ? 'counter' : 'draft', proposal }
  } catch (error) {
    return unavailable(source, error)
  }
}
