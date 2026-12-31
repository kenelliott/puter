import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool } from 'pg'
import { minimumLiveSales, pricing, type Phase, type Workflow } from '../../shared/listing.ts'
import { linkedResearch } from '../../shared/review.ts'
import { connect, target } from './database.ts'
import { generate, identify, prepareProposal, research } from './drafting.ts'
import { analyze, committedCents, devProvider, type Provider } from './openai.ts'
import { visionRequest } from './vision.ts'
import { productTerms } from './market.ts'
import { cachedSales, compsSales, devSoldLookup, verifiedSales, type SoldLookup } from './comps.ts'
import { processRewrite } from './rewrites.ts'
import { localJudge, saleScorer, type Judge } from './sale-scoring.ts'

type Adapters = { research: typeof research; today?: string; comps?: SoldLookup; judge?: Judge } & ({ identify: typeof identify } | { vision: Provider })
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

/** Hold the row lock only to claim work. Allow three cache waits and provider deadlines for pricing. */
async function claim(pool: Pool, id: string) {
  const { rows } = await pool.query<Job>(`
    WITH candidate AS (
      SELECT sku, workflow ? 'claim' AS expired FROM items
      WHERE status='draft' AND phase IN ('analyzing','researching','generating')
        AND (NOT workflow ? 'claim' OR (workflow #>> '{claim,until}')::timestamptz <= clock_timestamp())
      ORDER BY created_at,sku LIMIT 1 FOR UPDATE SKIP LOCKED
    )
    UPDATE items i SET workflow=jsonb_set(i.workflow,'{claim}',
      jsonb_build_object('id',$1::text,'until',clock_timestamp() +
        CASE WHEN i.phase='researching' THEN interval '6 minutes' ELSE interval '2 minutes' END))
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
    if (work.openai) {
      // A queued draft reviewed for the retired web provider has no CompsAPI consent.
      if (!work.compsPricing || work.webPricing) return 'generating'
      const product = productTerms(analysis)
      const today = adapters.today ?? new Date().toISOString().slice(0, 10)
      const score = product && adapters.judge ? saleScorer(adapters.judge, product, analysis.draft) : undefined
      const result = await compsSales(adapters.comps, product, today, pool, score)
      work.research = result.research
      work.marketSearch = result.marketSearch
      return 'generating'
    }
    // Only product identity may enter a pricing query.
    const { brand, model, category, confidence, multiple } = analysis
    work.research = confidence === 'high' && model && !multiple
      ? linkedResearch(adapters.research({ brand, model, category })) : []
    return 'generating'
  }
  const review = generate(work, analysis)
  review.askingCents = pricing(work.research, work.marketSearch ? minimumLiveSales : 1)?.recommended ?? null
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

/** Repair untouched first-pass suggestions from saved evidence and cached pages only.
 * No transport is available here. A concurrent seller edit wins the revision check. */
export async function recoverCachedPrices(pool: Pool, today: string) {
  const { rows } = await pool.query<Pick<Job, 'sku' | 'revision' | 'workflow'>>(`
    SELECT sku, revision, workflow FROM items
    WHERE status='draft' AND phase IN ('needs-info','ready') AND revision=4
      AND minimum_cents IS NULL
      AND workflow @> '{"openai":true,"compsPricing":true,"approval":null,"attempts":1,
        "review":{"minimumCents":null},
        "marketSearch":{"provider":"compsapi","status":"complete"}}'
      AND workflow #> '{review,askingCents}' = COALESCE(to_jsonb(asking_cents),'null'::jsonb)
      AND workflow #> '{review,markets}'='[]'::jsonb
      AND workflow #>> '{analysis,model}' <> ''
      AND jsonb_typeof(workflow -> 'research')='array'
      AND ((asking_cents IS NULL AND NOT (workflow -> 'marketSearch' ? 'cachedPages'))
        OR (asking_cents IS NOT NULL AND NOT jsonb_path_exists(workflow, '$.research[*].rating')))`)
  for (const { sku, revision, workflow } of rows) {
    if (!workflow.analysis || workflow.webPricing) continue
    const product = productTerms(workflow.analysis)
    if (!product?.model) continue
    const prior = workflow.review.askingCents
    let research = workflow.research
    let marketSearch = workflow.marketSearch!
    if (prior !== null) {
      // Require the original computed ask in both places. Never adjust a manual price.
      if (pricing(research, minimumLiveSales)?.recommended !== prior) continue
      research = verifiedSales(product, research)
      if (research.length === workflow.research.length) continue
    } else if (research.length >= minimumLiveSales) continue

    if (!pricing(research, minimumLiveSales)) {
      const cached = await cachedSales(pool, product, today)
      // Only substitute a fresh set if it retains every valid sale at its recorded price.
      if (pricing(cached.research, minimumLiveSales) &&
          research.every(old => cached.research.some(row => row.url === old.url && row.price === old.price))) {
        research = cached.research
        marketSearch = { ...cached.marketSearch, searches: marketSearch.searches, cached: marketSearch.searches === 0 }
      } else if (prior === null) continue
    }
    // If the invalid matches were the only support, withdraw the automatic suggestion.
    const asking = pricing(research, minimumLiveSales)?.recommended ?? null
    await pool.query(`UPDATE items SET asking_cents=$3, revision=revision+1,
        workflow=jsonb_set(workflow, '{review,askingCents}', COALESCE(to_jsonb($3::integer),'null'::jsonb)) || $4::jsonb
      WHERE sku=$1 AND revision=$2 AND status='draft' AND asking_cents IS NOT DISTINCT FROM $5::integer`,
    [sku, revision, asking, { research, marketSearch }, prior])
  }
}

// Interactive rewrites must not wait behind a long photo or pricing job.
async function serveRewrites(pool: Pool, provider: Provider) {
  while (true) {
    if (!await processRewrite(pool, provider)) await sleep(500)
  }
}

if (import.meta.main) {
  const mode = target.parse(process.env.PUTER_TARGET)
  const vision = devProvider(mode, process.env.PUTER_IMAGE_ANALYSIS,
    () => readFileSync('/run/secrets/openai_api_key', 'utf8').trim(), fetch)
  const comps = devSoldLookup(mode, !!vision, process.env.PUTER_COMPS_API,
    () => readFileSync('/run/secrets/comps_api_key', 'utf8').trim(), fetch)
  const judge = localJudge(mode, !!comps, fetch)
  const adapters = vision ? { vision, research, comps, judge } : { identify, research }
  const pool = await connect(mode)
  if (vision) void serveRewrites(pool, vision)
  if (comps) await recoverCachedPrices(pool, new Date().toISOString().slice(0, 10))
  while (true) {
    if (!await processNext(pool, adapters)) await sleep(1000)
  }
}
