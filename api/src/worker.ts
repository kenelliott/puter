import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Pool } from 'pg'
import { minimumLiveSales, pricing, publicPost, referenceText, remainingQuestions, withoutReference, type Analysis, type Phase, type VisionRun, type Workflow } from '../../shared/listing.ts'
import { linkedResearch } from '../../shared/review.ts'
import { connect, target } from './database.ts'
import { generate, identify, prepareProposal, research } from './drafting.ts'
import { analyze, committedCents, devProvider, generateProposal, type Provider } from './openai.ts'
import { applyLabel, labelRequest, locateLabel } from './labels.ts'
import { modelLookup, readSpecifications, sellerLookup } from './specifications.ts'
import { visionRequest } from './vision.ts'
import { productTerms } from './market.ts'
import { cachedSales, compsSales, devSoldLookup, verifiedSales, type SoldLookup } from './comps.ts'
import { processRewrite } from './rewrites.ts'
import { openAIJudge, saleScorer } from './sale-scoring.ts'
import { serveReplies } from './assistant.ts'

type Adapters = { research: typeof research; today?: string; comps?: SoldLookup; scoreSales?: boolean } & ({ identify: typeof identify } | { vision: Provider })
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
        CASE WHEN i.phase='researching' THEN interval '6 minutes' WHEN i.phase='analyzing' THEN interval '4 minutes' ELSE interval '2 minutes' END))
    FROM candidate c WHERE i.sku=c.sku
    RETURNING i.sku,i.revision,i.phase,i.workflow - 'claim' AS workflow,c.expired`, [id])
  return rows[0]
}

// Keep the claim intact and persist the hold before either paid inference.
async function reserveRun(pool: Pool, job: Job, id: string, pending: VisionRun) {
  const { sku, revision, phase, workflow: work } = job
  const saved = await pool.query(`UPDATE items SET workflow=workflow || $5::jsonb WHERE ${owned}`,
    [sku, revision, phase, id, { attempts: work.attempts, costCents: work.costCents, visionRuns: [...(work.visionRuns ?? []), pending] }])
  return saved.rowCount === 1
}

// A capture can be refreshed after paid title/description rewrites. Include those holds as well.
async function spent(pool: Pool, job: Job) {
  const runs = job.workflow.visionRuns ?? []
  if (!job.workflow.refresh) return committedCents(runs)
  const { rows } = await pool.query<{ run: VisionRun }>(
    'SELECT run FROM listing_rewrites WHERE sku=$1 AND run IS NOT NULL', [job.sku])
  return committedCents([...runs, ...rows.map(row => row.run)])
}

async function enrichKnowledge(pool: Pool, job: Job, id: string, adapters: Adapters) {
  const work = job.workflow
  const manual = work.refresh === 'model'
  if (!work.openai || (!manual && !work.modelResearch) || work.webPricing || work.reference) return
  const analysis = work.analysis!
  if (work.refresh === 'photos' && (work.review.model !== analysis.model || work.review.category !== analysis.category)) return
  const lookup = manual ? sellerLookup(analysis, work.review.model) : modelLookup(analysis)
  if (!lookup) {
    work.reference = { status: 'unidentified' }
    return
  }
  const runs = work.visionRuns ??= []
  if (!('vision' in adapters) || job.expired) {
    work.reference = { status: 'unavailable' }
    return
  }
  const category = work.refresh ? work.review.category : analysis.category
  const { run, proposal } = await generateProposal(adapters.vision, lookup, await spent(pool, job),
    pending => reserveRun(pool, job, id, pending), result => readSpecifications(result, lookup, category))
  runs.push(run)
  work.costCents += run.costCents
  work.reference = proposal ?? { status: run.outcome === 'budget' ? 'budget' : 'unavailable' }
  // Append only a new result. An older reference may have been edited or removed deliberately.
  if (work.refresh && proposal?.status === 'matched') {
    const text = work.review.agentDescription
    const extra = referenceText(proposal)
    const updated = [text, extra].filter(Boolean).join('\n\n')
    if (!text.includes(extra)) {
      if (updated.length <= 12000) work.review.agentDescription = updated
      else work.knowledgeFull = true
    }
  }
}

/** One optional read of a single label, inside the same claim and the same draft limit. */
async function checkLabel(pool: Pool, job: Job, id: string, provider: Provider, photos: Buffer[], analysis: Analysis) {
  const work = job.workflow
  const label = locateLabel(analysis, work.labelPhoto)
  if (!label) return analysis
  const request = await labelRequest(photos[label.photo - 1], label).catch(() => null)
  if (!request) return { ...analysis, label, identification: 'unavailable' as const }
  const { run, proposal } = await generateProposal(provider, request, await spent(pool, job),
    pending => reserveRun(pool, job, id, pending), result => applyLabel(result, analysis, label))
  work.visionRuns!.push(run)
  work.costCents += run.costCents
  return proposal ?? { ...analysis, label, identification: run.outcome === 'budget' ? 'budget' as const : 'unavailable' as const }
}

/** Only replace first-pass suggestions still untouched by the seller. Never change terms or approval. */
function mergePhotos(work: Workflow, next: Analysis) {
  const previous = work.analysis!
  const review = work.review
  const original = generate(work, previous)
  const reference = work.reference
  const keepModel = !!review.model && review.model !== previous.model
  const same = next.model === previous.model && next.category === previous.category && next.brand === previous.brand
  if (!same) {
    delete work.reference
    delete work.marketSearch
    delete work.knowledgeFull
    work.research = []
    review.parcel.confirmed = false
  }
  const fresh = generate(work, next)
  if (!keepModel && (next.model || !review.model)) review.model = next.model
  if (review.category === original.category && next.category) review.category = next.category
  if (review.category === next.category &&
      (review.facebookCategory === undefined || review.facebookCategory === original.facebookCategory)) {
    review.facebookCategory = fresh.facebookCategory
  }
  if (review.model === next.model && review.category === next.category) {
    for (const key of ['title', 'description', 'defects', 'condition'] as const) {
      if (review[key] === original[key] && fresh[key]) review[key] = fresh[key]
    }
  }
  if (review.agentDescription === original.agentDescription && review.model === next.model && !keepModel) review.agentDescription = fresh.agentDescription
  else if (!same) review.agentDescription = withoutReference(review.agentDescription, reference)
}

function finishRefresh(work: Workflow): Phase {
  delete work.refresh
  delete work.labelPhoto
  const analysis = work.analysis!
  const question = work.review.model === analysis.model ? analysis.question : remainingQuestions(analysis.question)
  return work.review.model && !analysis.multiple && !question ? 'ready' : 'needs-info'
}

async function identifyItem(pool: Pool, job: Job, id: string, adapters: Adapters): Promise<Phase> {
  const { sku, workflow: work } = job
  if (work.attempts >= 3) return 'failed'
  work.attempts++
  const photos = await pool.query<{ preview: Buffer }>(
    'SELECT preview FROM item_photos WHERE sku=$1 ORDER BY array_position($2::text[],digest)',
    [sku, work.photos])
  if (photos.rowCount !== work.photos.length) return 'failed'
  const previews = photos.rows.map(p => p.preview)
  const request = visionRequest(previews, work.notes)
  if (work.openai !== true) {
    // Enabling the provider cannot opt in a queued, resumed or legacy capture.
    if (work.visionRuns?.length) return 'failed'
    const local = 'identify' in adapters ? adapters.identify : identify
    work.analysis = local(work.photos, request)
  } else {
    if (!('vision' in adapters)) return 'failed'
    const runs = work.visionRuns ??= []
    const result = await analyze(adapters.vision, request, await spent(pool, job),
      pending => reserveRun(pool, job, id, pending))
    runs.push(result.run)
    work.costCents += result.run.costCents
    if (!result.analysis) return 'failed'
    const prepared = prepareProposal(result.analysis)
    const next = await checkLabel(pool, job, id, adapters.vision, previews, prepared)
    if (work.refresh === 'photos') mergePhotos(work, next)
    work.analysis = next
  }
  return 'researching'
}

async function advance(pool: Pool, job: Job, id: string, adapters: Adapters): Promise<Phase> {
  const { workflow: work } = job
  if (job.expired) {
    // No automatic resubmission after an uncertain outcome. Retain any billing hold.
    const last = work.visionRuns?.at(-1)
    if (last?.outcome === 'pending') last.outcome = 'expired'
    // A lost optional lookup must not discard the completed photo draft or trigger another search.
    if (job.phase !== 'generating' || (!work.modelResearch && work.refresh !== 'model') || !work.analysis) return 'failed'
  }
  if (job.phase === 'analyzing') return identifyItem(pool, job, id, adapters)
  const analysis = work.analysis!
  if (job.phase === 'researching') {
    if (work.openai) {
      // A queued draft reviewed for the retired web provider has no CompsAPI consent.
      if (!work.compsPricing || work.webPricing) return 'generating'
      if (work.refresh && (work.review.model !== analysis.model || work.review.category !== analysis.category)) return 'generating'
      const product = productTerms(analysis)
      const today = adapters.today ?? new Date().toISOString().slice(0, 10)
      let score
      if (product && adapters.scoreSales && adapters.comps && 'vision' in adapters) {
        const judge = openAIJudge(adapters.vision, await spent(pool, job),
          pending => reserveRun(pool, job, id, pending), run => {
            (work.visionRuns ??= []).push(run)
            work.costCents += run.costCents
          })
        score = saleScorer(judge, product, analysis.draft)
      }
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
  await enrichKnowledge(pool, job, id, adapters)
  if (work.refresh) {
    if (work.refresh === 'photos' && work.review.askingCents === null && work.marketSearch) {
      work.review.askingCents = pricing(work.research, minimumLiveSales)?.recommended ?? null
    }
    return finishRefresh(work)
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
  const refreshing = !!job.workflow.refresh
  let next: Phase
  try {
    next = await advance(pool, job, id, adapters)
  } catch {
    next = 'failed'
  }
  const { sku, revision, phase, workflow } = job
  if (next === 'failed' && workflow.refresh) {
    // The previous draft remains usable even when the optional refresh fails.
    workflow.refreshFailed = true
    delete workflow.refresh
    delete workflow.labelPhoto
    next = workflow.review.model ? 'ready' : 'needs-info'
  }
  const { review } = workflow
  const saved = await pool.query(`UPDATE items SET phase=$5, workflow=$6, title=COALESCE(NULLIF($7,''),title),
    description=$8, asking_cents=$9, condition=CASE WHEN $10 THEN $11 ELSE condition END,
    facebook_category=$12,
    revision=revision+1 WHERE ${owned}`,
    [sku, revision, phase, id, next, workflow, review.title,
      refreshing ? publicPost(review, 'eBay').description : review.description, review.askingCents,
      refreshing, review.condition, review.facebookCategory || null])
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
async function serveRewrites(pool: Pool, provider: Provider, signal: AbortSignal) {
  while (!signal.aborted) {
    if (!await processRewrite(pool, provider)) await sleep(500)
  }
}

if (import.meta.main) {
  const mode = target.parse(process.env.PUTER_TARGET)
  const vision = devProvider(mode, process.env.PUTER_IMAGE_ANALYSIS,
    () => readFileSync('/run/secrets/openai_api_key', 'utf8').trim(), fetch)
  const comps = devSoldLookup(mode, !!vision, process.env.PUTER_COMPS_API,
    () => readFileSync('/run/secrets/comps_api_key', 'utf8').trim(), fetch)
  const adapters: Adapters = vision
    ? { vision, research, comps, scoreSales: !!comps }
    : { identify, research }
  const pool = await connect(mode)
  // On a development reload, finish claimed work before handing off to the next process.
  const shutdown = new AbortController()
  process.once('SIGTERM', () => shutdown.abort())
  process.once('SIGINT', () => shutdown.abort())
  async function serveCaptures() {
    if (comps) await recoverCachedPrices(pool, new Date().toISOString().slice(0, 10))
    while (!shutdown.signal.aborted) {
      if (!await processNext(pool, adapters)) await sleep(1000)
    }
  }
  await Promise.all([
    serveCaptures(), vision && serveRewrites(pool, vision, shutdown.signal),
    mode === 'dev' && serveReplies(pool, vision, shutdown.signal),
  ])
  await pool.end()
}
