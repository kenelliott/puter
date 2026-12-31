import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool } from 'pg'
import { pricing, type Phase, type Workflow } from '../../shared/listing.ts'
import { linkedResearch } from '../../shared/review.ts'
import { connect, target } from './database.ts'
import { generate, identify, research, visionRequest } from './drafting.ts'

/**
 * One durable job per item. Each transaction advances a single short local stage.
 * SKIP LOCKED lets multiple workers make progress without processing the same input.
 * A crashed worker rolls back the current stage. Never hold this lock for network I/O.
 */
export async function processNext(pool: Pool, adapters = { identify, research }) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const { rows: [job] } = await db.query<{ sku: string; workflow: Workflow; revision: number; phase: Phase }>(
      `SELECT sku,workflow,revision,phase FROM items WHERE status='draft'
       AND phase IN ('analyzing','researching','generating')
       ORDER BY created_at,sku LIMIT 1 FOR UPDATE SKIP LOCKED`)
    if (!job) {
      await db.query('COMMIT')
      return false
    }
    const { sku, revision, workflow: work } = job
    let phase: Phase
    try {
      if (job.phase === 'analyzing') {
        const photos = await db.query<{ preview: Buffer }>(
          'SELECT preview FROM item_photos WHERE sku=$1 ORDER BY array_position($2::text[],digest)',
          [sku, work.photos])
        work.attempts++
        work.analysis = adapters.identify(work.photos, visionRequest(photos.rows.map((p) => p.preview), work.notes))
        phase = 'researching'
      } else if (job.phase === 'researching') {
        work.research = linkedResearch(adapters.research(work.analysis!))
        phase = 'generating'
      } else {
        const review = generate(work, work.analysis!)
        review.askingCents = pricing(work.research)?.median ?? null
        work.review = review
        phase = work.analysis!.question ? 'needs-info' : 'ready'
      }
    } catch {
      // No implicit retries or external fallback. Keep the capture available for manual completion.
      phase = 'failed'
    }
    await db.query(`UPDATE items SET phase=$3, workflow=$4, title=COALESCE(NULLIF($5,''),title),
      description=$6, asking_cents=$7, revision=revision+1 WHERE sku=$1 AND revision=$2`,
      [sku, revision, phase, work, work.review.title, work.review.description, work.review.askingCents])
    await db.query('COMMIT')
    return true
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    db.release()
  }
}

if (import.meta.main) {
  const pool = await connect(target.parse(process.env.PUTER_TARGET))
  while (true) {
    if (!await processNext(pool)) await sleep(1000)
  }
}
