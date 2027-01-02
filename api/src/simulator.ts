import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { simulatorCommand, type Product } from '../../shared/simulator.ts'
import { advanceSimulation, applyCommand, conversationFor, emptySession, expireDraft, expired, recordCounter, type Session } from './simulation.ts'
import { logSimulation } from './simulator-diagnostics.ts'
import type { ConversationModel } from './simulator-chat.ts'
import { simulatorItems, simulatorListing } from './simulator-inventory.ts'

type Row = { sku: Product; version: string; state: Partial<Omit<Session, 'sku' | 'version'>> }

async function save(db: PoolClient, session: Session) {
  const { sku, version: _version, ...state } = session
  const { rows } = await db.query('UPDATE messenger_simulations SET state=$2, version=gen_random_uuid() WHERE sku=$1 RETURNING version',
    [sku, state])
  session.version = rows[0].version
}

// Each transcript has its own lock. Do not hold it during model inference.
async function transaction<T>(pool: Pool, run: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await run(db)
    await db.query('COMMIT')
    return result
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

async function load(db: PoolClient, sku: Product) {
  const { rows: [row] } = await db.query<Row>(
    'SELECT sku, version, state FROM messenger_simulations WHERE sku=$1 FOR UPDATE', [sku])
  if (row) return { ...emptySession(sku, row.version), ...row.state }
}

/** Same-origin development dashboard only. No Edge token or channel address is accepted. */
export function registerSimulator(app: FastifyInstance, pool: Pool) {
  // Allow an entire simulated reply, including JSON escapes, without raising the limit on other routes.
  app.post('/api/simulator/messenger', { bodyLimit: 512 * 1024 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { host, origin } = request.headers
    if (!host || !/^(127\.0\.0\.1|localhost):517[34]$/.test(host) || origin !== 'http://' + host) {
      return reply.code(403).send({ error: 'Use the local dashboard' })
    }
    const command = simulatorCommand.parse(request.body)
    if (command.action === 'catalog') return simulatorItems(pool)
    const result = await transaction(pool, async db => {
      const listing = await simulatorListing(db, command.sku, command.revision)
      if (!listing) return
      if (command.action === 'read' && command.revision !== undefined) {
        await db.query('INSERT INTO messenger_simulations(sku) VALUES ($1) ON CONFLICT DO NOTHING', [command.sku])
      }
      const session = await load(db, command.sku)
      if (!session) return
      const now = Date.now()
      const advanced = await advanceSimulation(session, now, listing)
      const outcome = await applyCommand(session, command, now, listing)
      if (advanced || outcome === 'changed') await save(db, session)
      const { counters: _private, ...simulation } = session
      const { area, knowledge, fulfillment } = listing
      return { simulation, outcome, facts: command.revision === undefined ? undefined : { area, knowledge, fulfillment } }
    })
    if (!result) return reply.code(404).send({ error: 'Unknown simulation' })
    if (result.outcome === 'conflict') return reply.code(409).send({ error: 'Simulation changed' })
    if (result.outcome === 'full') return reply.code(422).send({ error: 'Reset this test listing to continue' })
    return { simulation: result.simulation, duplicate: result.outcome === 'duplicate', facts: result.facts }
  })
}

/** Only the credentialed worker can process new OpenAI requests. Stale work is discarded. */
export async function processSimulation(pool: Pool, model: ConversationModel) {
  const claim = await transaction(pool, async db => {
    const { rows: [row] } = await db.query<Row>(`SELECT sku, version, state FROM messenger_simulations
      WHERE state @> '{"drafts":[{"started":false,"proposal":null,"engine":"openai"}]}'
         OR state @> '{"drafts":[{"started":false,"proposal":null,"engine":"openai_prompt"}]}'
      ORDER BY sku LIMIT 1 FOR UPDATE SKIP LOCKED`)
    if (!row) return
    const session = { ...emptySession(row.sku, row.version), ...row.state }
    const draft = session.drafts.find(d => !d.started && !d.proposal && (d.engine === 'openai' || d.engine === 'openai_prompt'))!
    const now = Date.now()
    if (expired(draft, now)) {
      expireDraft(draft, now)
      await save(db, session)
      return { expired: true } as const
    }
    draft.started = true
    // Claiming work does not change seller-visible terms or invalidate an in-progress manual reply.
    await db.query("UPDATE messenger_simulations SET state=jsonb_set(state, '{drafts}', $2::jsonb) WHERE sku=$1",
      [row.sku, JSON.stringify(session.drafts)])
    const listing = await simulatorListing(db, row.sku)
    return { session, draft, listing }
  })
  if (!claim) return false
  if ('expired' in claim) return true
  const { session, draft, listing } = claim
  logSimulation(draft.job, 'claimed', { queueMs: Math.max(0, Date.now() - draft.requested) })
  if (!listing || expired(draft, Date.now())) {
    logSimulation(draft.job, listing ? 'expired' : 'unavailable')
    return true
  }
  const result = await conversationFor(session, draft, model, listing, () => transaction(pool, async db => {
    const latest = await load(db, session.sku)
    const pending = latest?.drafts.find(d => d.job === draft.job && !d.proposal)
    return !!pending && !expired(pending, Date.now()) && !!await simulatorListing(db, session.sku)
  }))
  const outcome = await transaction(pool, async db => {
    const latest = await load(db, session.sku)
    const current = latest?.drafts.find(d => d.job === draft.job)
    if (!latest || !current || current.proposal) return 'stale' as const
    if (expired(current, Date.now())) return 'expired' as const
    // A replacement approval removes the old job in the same transaction as the edit.
    if (!await simulatorListing(db, session.sku)) return 'unavailable' as const
    if (draft.engine === 'openai' && session.counters.includes(current.source)) recordCounter(latest, current.source)
    current.proposal = result
    current.diagnostics = draft.diagnostics
    await save(db, latest)
    return 'saved' as const
  })
  logSimulation(draft.job, outcome, { elapsedMs: Math.max(0, Date.now() - draft.requested) })
  return true
}
