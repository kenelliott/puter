import { z } from 'zod'
import { localOllama } from './ollama.ts'

// Both entry points accept the same evidence and show the same seller-reviewed proposal.
export const buyerMessage = z.string().trim().min(1).max(1500)
export const replyLimit = 500
export const decision = z.strictObject({
  intent: z.enum(['availability', 'product', 'pickup', 'offer', 'review']),
  source: z.uuid(), itemCents: z.int32().positive().nullable(), currency: z.literal('USD').nullable(),
  fulfillment: z.literal('pickup').nullable(), slot: z.null(),
  uncertainties: z.array(z.string().max(120)).max(4),
  action: z.enum(['draft', 'review']), reply: z.string().max(replyLimit).nullable(),
})
export type Decision = z.infer<typeof decision>

export const conversationRuntime = {
  endpoint: localOllama.endpoint, model: localOllama.model,
  contextTokens: localOllama.options.num_ctx,
  requestTimeoutMs: 40_000, jobTimeoutMs: 45_000,
} as const
