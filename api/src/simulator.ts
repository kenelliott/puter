import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import { simulatorCommand, type Product } from '../../shared/simulator.ts'
import { advanceSimulation, applyCommand, emptySession, expired, finishProposal, proposalFor, type Session } from './simulation.ts'
import type { Propose } from './sales.ts'

type Row = { sku: Product; version: string; state: Partial<Omit<Session, 'sku' | 'version'>> }

async function save(db: PoolClient, session: Session) {
  const { sku, version: _version, ...state } = session
  const { rows } = await db.query('UPDATE messenger_simulations SET state=$2, version=gen_random_uuid() WHERE sku=$1 RETURNING version',
    [sku, state])
  session.version = rows[0].version
}

// Each synthetic listing has its own lock. Do not hold it during model inference.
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

/** Same-origin development dashboard only. No Edge token, real SKU or channel address is accepted. */
export function registerSimulator(app: FastifyInstance, pool: Pool) {
  app.post('/api/simulator/messenger', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { host, origin } = request.headers
    if (!host || !/^(127\.0\.0\.1|localhost):517[34]$/.test(host) || origin !== 'http://' + host) {
      return reply.code(403).send({ error: 'Use the local dashboard' })
    }
    const command = simulatorCommand.parse(request.body)
    const result = await transaction(pool, async db => {
      const session = await load(db, command.sku)
      if (!session) return
      const now = Date.now()
      const advanced = await advanceSimulation(session, now)
      const outcome = await applyCommand(session, command, now)
      if (advanced || outcome === 'changed') await save(db, session)
      const { counters: _private, ...simulation } = session
      return { simulation, outcome }
    })
    if (!result) return reply.code(404).send({ error: 'Unknown simulation' })
    if (result.outcome === 'conflict') return reply.code(409).send({ error: 'Simulation changed' })
    if (result.outcome === 'full') return reply.code(422).send({ error: 'Reset this test listing to continue' })
    return { simulation: result.simulation, duplicate: result.outcome === 'duplicate' }
  })
}

/** Only the isolated assistant worker can process Ollama requests. Stale work is discarded. */
export async function processSimulation(pool: Pool, propose: Propose) {
  const claim = await transaction(pool, async db => {
    const { rows: [row] } = await db.query<Row>(`SELECT sku, version, state FROM messenger_simulations
      WHERE state @> '{"drafts":[{"started":false,"proposal":null,"engine":"ollama"}]}'
      ORDER BY sku LIMIT 1 FOR UPDATE SKIP LOCKED`)
    if (!row) return
    const session = { ...emptySession(row.sku, row.version), ...row.state }
    const draft = session.drafts.find(d => !d.started && !d.proposal && d.engine === 'ollama')!
    draft.started = true
    // Claiming work does not change seller-visible terms or invalidate an in-progress manual reply.
    await db.query("UPDATE messenger_simulations SET state=jsonb_set(state, '{drafts}', $2::jsonb) WHERE sku=$1",
      [row.sku, JSON.stringify(session.drafts)])
    return { session, draft }
  })
  if (!claim) return false
  const { session, draft } = claim
  if (expired(draft, Date.now())) return true
  const result = await proposalFor(session, draft, propose)
  await transaction(pool, async db => {
    const latest = await load(db, session.sku)
    const current = latest?.drafts.find(d => d.job === draft.job)
    if (!latest || !current || current.proposal || expired(current, Date.now())) return
    finishProposal(latest, current, result)
    await save(db, latest)
  })
  return true
}
