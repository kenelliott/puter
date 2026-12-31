import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool } from 'pg'
import { minimumWebSales, pricing, type Phase, type Workflow } from '../../shared/listing.ts'
import { linkedResearch } from '../../shared/review.ts'
import { connect, target } from './database.ts'
import { generate, identify, prepareProposal, research } from './drafting.ts'
import { analyze, committedCents, devProvider, type Provider } from './openai.ts'
import { visionRequest } from './vision.ts'
import { findSales, productTerms } from './market.ts'
import { compsSales, devSoldLookup, type SoldLookup } from './comps.ts'

type Adapters = { research: typeof research; today?: string; comps?: SoldLookup } & ({ identify: typeof identify } | { vision: Provider })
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
  if (work.openai !== true) {
    // Enabling the provider cannot opt in a queued, resumed or legacy capture.
    if (work.visionRuns?.length) return 'failed'
    const local = 'identify' in adapters ? adapters.identify : identify
    work.analysis = local(work.photos, request)
  } else {
    if (!('vision' in adapters)) return 'failed'
    const runs = work.visionRuns ??= []
    const result = await analyze(adapters.vision, request, committedCents(runs), async (pending) => {
      // Persist the attempt and hold together, leaving the claim intact if this worker crashes.
      const saved = await pool.query(`UPDATE items SET workflow=workflow || $5::jsonb WHERE ${owned}`,
        [sku, revision, phase, id, { attempts: work.attempts, visionRuns: [...runs, pending] }])
      return saved.rowCount === 1
    })
    runs.push(result.run)
    work.costCents += result.run.costCents
    work.analysis = result.analysis && prepareProposal(result.analysis)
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
    if (work.openai && (work.webPricing || work.compsPricing)) {
      const send = 'vision' in adapters ? adapters.vision.send : undefined
      const product = productTerms(analysis)
      const today = adapters.today ?? new Date().toISOString().slice(0, 10)
      const result = work.compsPricing
        ? await compsSales(adapters.comps, product, today)
        : await findSales(send, product, today)
      work.research = result.research
      work.marketSearch = result.marketSearch
      return 'generating'
    }
    // Only product identity may enter a pricing query.
    const { brand, model, category, confidence, multiple } = analysis
    work.research = confidence === 'high' && model && !multiple
      ? linkedResearch(adapters.research({ brand, model, category })) : []
    if (work.visionRuns?.length) work.research = work.research.filter((row) => row.url.startsWith('https://'))
    return 'generating'
  }
  const review = generate(work, analysis)
  review.askingCents = pricing(work.research, work.marketSearch ? minimumWebSales : 1)?.median ?? null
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
  const mode = target.parse(process.env.PUTER_TARGET)
  const vision = devProvider(mode, process.env.PUTER_IMAGE_ANALYSIS,
    () => readFileSync('/run/secrets/openai_api_key', 'utf8').trim(), fetch)
  const comps = devSoldLookup(mode, !!vision, process.env.PUTER_COMPS_API,
    () => readFileSync('/run/secrets/comps_api_key', 'utf8').trim(), fetch)
  const adapters = vision ? { vision, research, comps } : { identify, research }
  const pool = await connect(mode)
  while (true) {
    if (!await processNext(pool, adapters)) await sleep(1000)
  }
}
