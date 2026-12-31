import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool } from 'pg'
import { pricing, type Phase, type Workflow } from '../../shared/listing.ts'
import { linkedResearch } from '../../shared/review.ts'
import { connect, target } from './database.ts'
import { generate, identify, research } from './drafting.ts'
import { analyze, committedCents, type Provider } from './openai.ts'
import { visionRequest } from './vision.ts'

type Adapters = { research: typeof research } & ({ identify: typeof identify } | { vision: Provider })
type Job = {
  sku: string
  revision: number
  phase: 'analyzing' | 'researching' | 'generating'
  workflow: Workflow
  expired: boolean
}

// The PostgreSQL clock owns expiry. Both the reservation and result must still own the same claim.
const owned = `sku=$1 AND revision=$2 AND phase=$3 AND status='draft'
  AND workflow #>> '{claim,id}'=$4 AND (workflow #>> '{claim,until}')::timestamptz > clock_timestamp()`

/** One atomic statement holds the row lock only while recording the two-minute lease. */
async function claim(pool: Pool, id: string) {
  const { rows } = await pool.query<Job>(`
    WITH candidate AS (
      SELECT sku, workflow ? 'claim' AS expired FROM items
      WHERE status='draft' AND phase IN ('analyzing','researching','generating')
        AND (NOT workflow ? 'claim' OR (workflow #>> '{claim,until}')::timestamptz <= clock_timestamp())
      ORDER BY created_at,sku LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE items i SET workflow=jsonb_set(i.workflow,'{claim}',
      jsonb_build_object('id',$1::text,'until',clock_timestamp()+interval '2 minutes'))
    FROM candidate c WHERE i.sku=c.sku
    RETURNING i.sku,i.revision,i.phase,i.workflow - 'claim' AS workflow,c.expired`, [id])
  return rows[0]
}

async function identifyItem(pool: Pool, job: Job, id: string, adapters: Adapters): Promise<Phase> {
  const { sku, revision, phase, workflow: work } = job
  if (work.attempts >= 3) return 'failed'
  work.attempts++
  const photos = await pool.query<{ preview: Buffer }>(
    'SELECT preview FROM item_photos WHERE sku=$1 ORDER BY array_position($2::text[],digest)',
    [sku, work.photos])
  if (photos.rowCount !== work.photos.length) return 'failed'
  const request = visionRequest(photos.rows.map((p) => p.preview), work.notes)
  if ('identify' in adapters) {
    // A restarted demo worker must never replace an external analysis with fixture data.
    if (work.visionRuns?.length) return 'failed'
    work.analysis = adapters.identify(work.photos, request)
  } else {
    const runs = work.visionRuns ??= []
    const result = await analyze(adapters.vision, request, committedCents(runs), async (pending) => {
      // Persist the attempt and hold together, leaving the claim intact if this worker crashes.
      const saved = await pool.query(`UPDATE items SET workflow=workflow || $5::jsonb WHERE ${owned}`,
        [sku, revision, phase, id, { attempts: work.attempts, visionRuns: [...runs, pending] }])
      return saved.rowCount === 1
    })
    runs.push(result.run)
    work.costCents += result.run.costCents
    work.analysis = result.analysis
    if (!result.analysis) return 'failed'
  }
  return 'researching'
}

async function advance(pool: Pool, job: Job, id: string, adapters: Adapters): Promise<Phase> {
  const { workflow: work } = job
  if (job.expired) {
    // No automatic resubmission after an uncertain outcome. Retain any billing hold.
    const last = work.visionRuns?.at(-1)
    if (last?.outcome === 'pending') last.outcome = 'expired'
    return 'failed'
  }
  if (job.phase === 'analyzing') return identifyItem(pool, job, id, adapters)
  const analysis = work.analysis!
  if (job.phase === 'researching') {
    // Only product identity may enter a pricing query.
    const { brand, model, category, confidence, multiple } = analysis
    work.research = confidence === 'high' && model && !multiple
      ? linkedResearch(adapters.research({ brand, model, category })) : []
    if (work.visionRuns?.length) work.research = work.research.filter((row) => row.url.startsWith('https://'))
    return 'generating'
  }
  const review = generate(work, analysis)
  review.askingCents = pricing(work.research)?.median ?? null
  work.review = review
  return analysis.question ? 'needs-info' : 'ready'
}

/** Claim, release the connection, do the work, then conditionally commit one stage. */
export async function processNext(pool: Pool, adapters: Adapters = { identify, research }) {
  const id = randomUUID()
  const job = await claim(pool, id)
  if (!job) return false
  let next: Phase
  try {
    next = await advance(pool, job, id, adapters)
  } catch {
    next = 'failed'
  }
  const { sku, revision, phase, workflow } = job
  const { review } = workflow
  const saved = await pool.query(`UPDATE items SET phase=$5, workflow=$6, title=COALESCE(NULLIF($7,''),title),
    description=$8, asking_cents=$9, revision=revision+1 WHERE ${owned}`,
    [sku, revision, phase, id, next, workflow, review.title, review.description, review.askingCents])
  return saved.rowCount === 1
}

if (import.meta.main) {
  // This entry point can only use the isolated dev/test database and synthetic adapters.
  const pool = await connect(target.parse(process.env.PUTER_TARGET))
  while (true) {
    if (!await processNext(pool)) await sleep(1000)
  }
}
