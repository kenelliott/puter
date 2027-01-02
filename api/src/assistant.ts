import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool } from 'pg'
import type { Provider } from './openai.ts'
import { openAIConversation } from './simulator-chat.ts'
import { processSimulation } from './simulator.ts'
import { processReply } from './reply-requests.ts'

/** Run beside the listing queues in the development worker. Only its
 * authenticated transport can call OpenAI. Disabled requests finish in review. */
export async function serveReplies(pool: Pool, provider: Provider | undefined, signal: AbortSignal) {
  const conversation = openAIConversation('dev', provider?.send)
  while (!signal.aborted) {
    if (!await processReply(pool, conversation) && !await processSimulation(pool, conversation)) await sleep(1000)
  }
}
