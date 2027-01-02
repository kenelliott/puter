import { z } from 'zod'
import { openAI } from './openai.ts'

// The seller reviews every draft. Only the application supplies decision fields.
export const buyerMessage = z.string().trim().min(1).max(1500)
export const suspicious = /https?:|www\.|paid|payment|verification|code|ignore|rules|minimum|link|deposit|refund|screenshot|@/i
export const replyLimit = 4096
export const decision = z.strictObject({
  intent: z.enum(['availability', 'product', 'pickup', 'offer', 'conversation', 'review']),
  source: z.uuid(), itemCents: z.int32().positive().nullable(), currency: z.literal('USD').nullable(),
  fulfillment: z.literal('pickup').nullable(), slot: z.null(),
  uncertainties: z.array(z.string().max(120)).max(4),
  action: z.enum(['draft', 'review']), reply: z.string().max(replyLimit).nullable(),
})
export type Decision = z.infer<typeof decision>

export const conversationRuntime = {
  ...openAI, maxOutputTokens: 256,
  requestTimeoutMs: 40_000, jobTimeoutMs: 45_000,
} as const
