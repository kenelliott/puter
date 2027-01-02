import type { Pool, PoolClient } from 'pg'
import type { z } from 'zod'
import type { EdgeCommand, result } from '../../shared/edge.ts'
import { interestWindowMs, summarizeInterest, type Inquiry } from '../../shared/interest.ts'
import { eligible } from './edge-inventory.ts'
import { conversationRuntime } from '../../shared/conversation.ts'
import type { Context } from './sales.ts'
import { suggestReply } from './conversation.ts'
import type { ConversationModel } from './simulator-chat.ts'

const { model } = conversationRuntime
// Older queued requests were made before OpenAI received the listing minimum.
const policy = 'facebook-pickup-v10'

type ConversationCommand = Extract<EdgeCommand, { thread: string }>
const conflict = { error: 'Reconfirm the current buyer and thread in Puter' }

// Both the panel and inference use buyer messages from this exact thread and approval.
// Retries share a message ID, and copying a draft never establishes a seller turn.
const priorMessages = `FROM messages prior
  WHERE prior.conversation_id=c.id AND prior.sender='buyer' AND prior.sent_at<m.sent_at
    AND EXISTS (SELECT 1 FROM reply_requests past WHERE past.message_id=prior.id AND past.revision=r.revision AND past.model=r.model)
  ORDER BY prior.sent_at DESC`

/** Called with access and inventory locked. Only pasted buyer messages enter the inbox. */
export async function conversationCommand(db: PoolClient, command: ConversationCommand) {
  const { sku, revision, version, scope, buyer } = command
  // A thread already assigned to another item must fail, even when the titles and buyer match.
  const thread = 'facebook:' + command.thread
  if (command.action === 'result') {
    const { rows: [current] } = await db.query<z.infer<typeof result>>(`SELECT r.proposal, ARRAY(
        SELECT jsonb_build_object('id',prior.id,'body',prior.body) ${priorMessages} LIMIT 2
      ) AS history FROM reply_requests r
      JOIN messages m ON m.id=r.message_id JOIN conversations c ON c.id=m.conversation_id
      WHERE c.id=$1 AND c.buyer=$2 AND c.item_sku=$7 AND NOT c.taken_over AND c.latest_request=r.id
        AND r.id=$3 AND r.version=$4 AND r.scope=$5 AND r.revision=$6 AND r.expires_at>clock_timestamp()`,
    [thread, buyer, command.id, version, scope, revision, sku])
    return current ?? conflict
  }
  await db.query(`INSERT INTO conversations(id,item_sku,buyer,channel) VALUES ($1,$2,$3,'Facebook')
    ON CONFLICT DO NOTHING`, [thread, sku, buyer])
  const { rows: [current] } = await db.query(`SELECT c.buyer, c.taken_over, c.latest_request,
    m.body, m.id, r.version, r.scope FROM conversations c LEFT JOIN reply_requests r ON r.id=c.latest_request
    LEFT JOIN messages m ON m.id=r.message_id WHERE c.id=$1 AND c.item_sku=$2 FOR UPDATE OF c`, [thread, sku])
  if (!current || current.buyer !== buyer) return conflict
  if (command.action === 'takeover') {
    await db.query(`UPDATE conversations SET taken_over=true,review_reason='Seller took over' WHERE id=$1`, [thread])
    return { ok: true }
  }
  if (current.taken_over) return conflict
  const { message, id } = command
  if ((await db.query('SELECT 1 FROM reply_requests WHERE id=$1', [id])).rowCount) {
    return current.latest_request === id && current.body === message &&
      current.version === version && current.scope === scope ? { ok: true } : conflict
  }
  // Retry model inference against the same evidence without inventing another inbound message.
  const source = current.body === message ? current.id : id
  if (current.body !== message) {
    await db.query(`INSERT INTO messages(id,conversation_id,sender,body,sent_at,unread)
      VALUES ($1,$2,'buyer',$3,clock_timestamp(),true)`, [id, thread, message])
  }
  await db.query(`INSERT INTO reply_requests(id,message_id,revision,version,scope,model,policy)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [id, source, revision, version, scope, model, policy])
  await db.query(`UPDATE conversations SET latest_request=$2,review_reason='Awaiting review' WHERE id=$1`, [thread,id])
  return { ok: true }
}

// Bind both reads to the same approval, channel, session and newest request for this conversation.
const context = `FROM reply_requests r
  JOIN messages m ON m.id=r.message_id
  JOIN conversations c ON c.id=m.conversation_id
  JOIN items i ON i.sku=c.item_sku
  JOIN facebook_preparations p ON p.sku=i.sku
  JOIN edge_access a ON a.id=1
  WHERE r.id=$1 AND r.id=c.latest_request AND NOT c.taken_over
    AND p.version=r.version AND a.scope=r.scope AND NOT a.paused AND NOT p.paused
    AND a.token_hash IS NOT NULL AND a.expires_at>clock_timestamp()
    AND r.expires_at>clock_timestamp() AND r.revision=(i.workflow #>> '{approval,revision}')::integer
    AND ${eligible}`

type Job = Context & { thread: string; buyer: string; activity: Inquiry[]; asOf: number }

/** Claim once. An interrupted or expired job stays visible for manual review. */
export async function processReply(pool: Pool, conversation: ConversationModel) {
  const { rows: [claim] } = await pool.query<{ id: string }>(`UPDATE reply_requests SET outcome='running'
    WHERE id=(SELECT id FROM reply_requests WHERE outcome='queued' AND model=$1 AND policy=$2 AND expires_at>clock_timestamp()
      ORDER BY expires_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING id`, [model, policy])
  if (!claim) return false
  const { id } = claim
  // Pickup dates use the original message time. Interest uses the time of this attempt, even on retry.
  // Read the item's buyer messages directly so multiple requests for one paste cannot inflate interest.
  const { rows: [job] } = await pool.query<Job>(`SELECT m.id AS source,m.body AS message,c.id AS thread,c.buyer,
    floor(extract(epoch FROM statement_timestamp())*1000)::double precision AS "asOf",
    ARRAY(SELECT jsonb_build_object('buyer',other.buyer,'sender',inquiry.sender,'body',inquiry.body,
        'at',floor(extract(epoch FROM inquiry.sent_at)*1000),'offerCents',inquiry.offer_cents)
      FROM conversations other JOIN messages inquiry ON inquiry.conversation_id=other.id
      WHERE other.item_sku=i.sku AND other.buyer<>c.buyer AND inquiry.sender='buyer'
        AND inquiry.sent_at >= statement_timestamp() - $2::double precision * interval '1 millisecond'
      ORDER BY inquiry.sent_at,inquiry.id) AS activity,
    floor(extract(epoch FROM m.sent_at)*1000)::double precision AS "messageAt",
    i.workflow #>> '{approval,agentDescription}' AS knowledge, i.workflow #>> '{review,fulfillment}' AS fulfillment,
    ARRAY(SELECT jsonb_build_object('sender', 'buyer', 'body', earlier.body)
      FROM (SELECT prior.body, prior.sent_at ${priorMessages} LIMIT 4) earlier
      ORDER BY earlier.sent_at) AS history,
    i.asking_cents AS ask,i.minimum_cents AS minimum,
    (SELECT count(DISTINCT old.message_id)::integer FROM reply_requests old
      JOIN messages prior ON prior.id=old.message_id JOIN conversations other ON other.id=prior.conversation_id
      WHERE other.item_sku=i.sku AND other.buyer=c.buyer AND other.channel='Facebook'
        AND old.outcome='counter' AND old.message_id<>m.id) AS counters ${context}`, [id, interestWindowMs])
  if (!job) {
    await pool.query("UPDATE reply_requests SET outcome='stale' WHERE id=$1", [id])
    return true
  }
  const { buyer, activity, asOf, ...request } = job
  const interest = summarizeInterest(activity, buyer, asOf)
  const { outcome, proposal } = await suggestReply({ ...request, interest }, conversation)
  const reason = proposal.action === 'review' ? proposal.uncertainties[0] :
    proposal.uncertainties.length ? 'Confirm ' + proposal.uncertainties.join(', ') : null
  // Lock in the same order as the API, after inference. Never mark a proposal as sent.
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    await db.query('SELECT id FROM edge_access WHERE id=1 FOR UPDATE')
    const live = await db.query(`SELECT 1 ${context} FOR UPDATE OF i,c`, [id])
    if (live.rowCount) {
      await db.query(`UPDATE reply_requests SET outcome=$2,proposal=$3,
        expires_at=clock_timestamp()+interval '5 minutes' WHERE id=$1`, [id, outcome, proposal])
      await db.query('UPDATE conversations SET review_reason=$2 WHERE id=$1', [job.thread, reason])
    } else {
      await db.query("UPDATE reply_requests SET outcome='stale' WHERE id=$1", [id])
    }
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
  return true
}
