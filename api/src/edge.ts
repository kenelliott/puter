import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import type { Pool, PoolClient } from 'pg'
import sharp from 'sharp'
import { edgeCommand, sellerAccess, type EdgeCommand } from '../../shared/edge.ts'
import { publicPost } from '../../shared/listing.ts'
import { approved, summarize } from './edge-inventory.ts'
import { conversationCommand } from './reply-requests.ts'

type Operation = Exclude<EdgeCommand, { action: 'pair' }>
type Access = { scope: string; paused: boolean }
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const denied = { error: 'Pair this sidebar in Puter' }
const changed = { error: 'Recheck the item and thread' }
const missing = { error: 'Selection unavailable' }

async function execute(db: PoolClient, access: Access, command: Operation) {
  if (command.action === 'catalog') {
    return { ...access, items: access.paused ? [] : (await approved(db)).map(summarize) }
  }
  if (command.scope !== access.scope) return changed
  if (command.action === 'pause') {
    await db.query('UPDATE edge_access SET paused=$1, scope=gen_random_uuid() WHERE id=1', [command.paused])
    return { ok: true }
  }
  if (access.paused) return changed
  const { sku, revision, version } = command
  const [row] = await approved(db, sku)
  if (!row) return missing
  const card = summarize(row)
  if (version !== card.version || revision !== card.revision) return changed
  if (command.action === 'pauseItem') {
    await db.query('UPDATE facebook_preparations SET paused=$2, version=gen_random_uuid() WHERE sku=$1',
      [sku, command.paused])
    return { ok: true }
  }
  if (row.paused) return changed
  const { review, approval: { facebook } } = row.workflow
  const { area, photos } = facebook
  if (command.action === 'cover' || command.action === 'photo') {
    const cover = command.action === 'cover'
    if (!cover && card.state !== 'Draft prepared') return changed
    const digest = photos[cover ? 0 : command.index]
    const { rows: [file] } = await db.query<{ preview: Buffer }>(
      'SELECT preview FROM item_photos WHERE sku=$1 AND digest=$2', [sku, digest])
    if (!file) return missing
    const bytes = cover ? await sharp(file.preview).resize(112,112).jpeg().toBuffer() : file.preview
    return { jpeg: bytes.toString('base64') }
  }
  if (command.action === 'prepare') {
    const required = { Ready: 'start', 'Needs review': 'reconcile', 'Draft prepared': 'resume', Confirmed: null }
    if (command.mode !== required[card.state]) return changed
    // A lost start acknowledgement must lead back to Resume, never a second fresh preparation.
    if (command.mode !== 'resume') {
      const { rows: [updated] } = await db.query<{ version: string }>(`UPDATE facebook_preparations
        SET prepared_revision=$2, trial=NULL, version=gen_random_uuid() WHERE sku=$1 RETURNING version`, [sku, revision])
      row.version = updated.version
      row.prepared = revision
      row.trial = null
    }
    return summarize(row)
  }
  if (command.action === 'post' || command.action === 'trial') {
    if (card.state !== 'Draft prepared') return changed
    if (command.action === 'trial') {
      await db.query('UPDATE facebook_preparations SET trial=$2, version=gen_random_uuid() WHERE sku=$1',
        [sku, command.trial])
      return { ok: true }
    }
    return { ...publicPost(review, 'Facebook'), area, count: photos.length, trial: row.trial }
  }
  return conversationCommand(db, command)
}

/** The dashboard issues a one-use capability bound to the ID shown in the unpacked panel.
 * No cross-origin CORS grant, cookies, extension-controlled URLs or seller API proxy. */
export function registerEdge(app: FastifyInstance, pool: Pool) {
  // Restarting this API invalidates issued codes and sessions. Only digests are stored.
  const boot = randomBytes(32).toString('hex')
  app.post('/api/edge/access', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { host, origin } = request.headers
    if (host !== '127.0.0.1:5173' || origin !== 'http://' + host) return reply.code(403).send(denied)
    const command = sellerAccess.parse(request.body)
    const issue = command.action === 'issue'
    const code = randomBytes(16).toString('hex')
    await pool.query(`UPDATE edge_access SET token_hash=NULL, code_hash=$1, origin=$2,
      expires_at=clock_timestamp()+interval '5 minutes', scope=gen_random_uuid() WHERE id=1`,
    [issue ? hash(boot + code) : null, issue ? 'chrome-extension://' + command.extensionId : null])
    return issue ? { code } : { ok: true }
  })

  app.post('/api/edge', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const { host, origin, authorization } = request.headers
    if (host !== '127.0.0.1:5173' || !origin || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
      return reply.code(403).send(denied)
    }
    const command = edgeCommand.parse(request.body)
    if (command.action === 'pair') {
      const token = randomBytes(32).toString('hex')
      const result = await pool.query(`UPDATE edge_access SET code_hash=NULL, token_hash=$1,
        expires_at=clock_timestamp()+interval '8 hours'
        WHERE id=1 AND origin=$2 AND code_hash=$3 AND expires_at>clock_timestamp()`,
      [hash(boot + token), origin, hash(boot + command.code)])
      return result.rowCount ? { token } : reply.code(403).send(denied)
    }
    if (!authorization || !/^Bearer [a-f0-9]{64}$/.test(authorization)) return reply.code(403).send(denied)
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      // Serialize with revocation and pause. Model inference never holds this lock.
      const { rows: [access] } = await db.query<Access>(`SELECT scope, paused FROM edge_access
        WHERE id=1 AND origin=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR UPDATE`,
      [origin, hash(boot + authorization.slice(7))])
      const response = access ? await execute(db, access, command) : denied
      if ('error' in response) {
        await db.query('ROLLBACK')
        return reply.code(response === denied ? 403 : response === missing ? 404 : 409).send(response)
      }
      await db.query('COMMIT')
      return response
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
  })
}
