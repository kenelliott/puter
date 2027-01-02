import { setTimeout as sleep } from 'node:timers/promises'
import { connect, target } from './database.ts'
import { localConversation } from './simulator-chat.ts'
import { processSimulation } from './simulator.ts'
import { processReply } from './reply-requests.ts'

if (import.meta.main) {
  const mode = target.parse(process.env.PUTER_TARGET)
  const conversation = localConversation(mode, fetch)
  const pool = await connect(mode)
  const shutdown = new AbortController()
  process.once('SIGTERM', () => shutdown.abort())
  process.once('SIGINT', () => shutdown.abort())
  while (!shutdown.signal.aborted) {
    if (!await processReply(pool, conversation) && !await processSimulation(pool, conversation)) await sleep(1000)
  }
  await pool.end()
}
