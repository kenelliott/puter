import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { z } from 'zod'
import { canRefresh, draftAiLimitCents, manualModelCode, matchesResearch, publicPost, withoutReference, type Phase, type Workflow } from '../../shared/listing.ts'
import { approvalSchema, draftSchema, market } from '../../shared/review.ts'
import { facebookCategory } from '../../shared/facebook-categories.ts'
import { facebookReview } from '../../shared/edge.ts'
import { committedCents } from './openai.ts'
import { initialReview } from './drafting.ts'
import { params } from './inventory.ts'
import { listingEdit } from './listing.ts'
import { digest, registerPhotos } from './photos.ts'
import { requestRewrite, rewriteCommand } from './rewrites.ts'

const unique = (values: string[]) => new Set(values).size === values.length
const manifest = z.strictObject({
  id: z.uuid(),
  photos: z.array(digest).min(1).max(10).refine(unique),
  notes: z.string().trim().max(500),
  facebookCategory: facebookCategory.optional(),
  reviewed: z.literal(true),
  openai: z.boolean().default(false),
  compsPricing: z.boolean().default(false),
  modelResearch: z.boolean().default(false),
}).refine(({ openai, compsPricing, modelResearch }) => openai || (!compsPricing && !modelResearch))
const revision = z.int32().positive()
const command = z.union([
  rewriteCommand,
  z.strictObject({ revision, action: z.literal('save'), review: draftSchema, researchModel: z.literal(true).optional() }),
  z.strictObject({ revision, action: z.literal('reanalyze'), review: draftSchema, reviewed: z.literal(true),
    labelPhoto: z.int().min(1).max(10).optional() }),
  z.strictObject({ revision, action: z.literal('approve'), review: approvalSchema, facebook: facebookReview.optional() }),
  z.strictObject({ revision, action: z.enum(['retry', 'simulate']) }),
  z.strictObject({ revision, action: z.literal('confirm'), market, url: z.string() }),
])
type Command = z.infer<typeof command>
type Capture = { revision: number; workflow: Workflow; phase: Phase; status: string }

/** In-memory fake only. Reconcile a lost acknowledgment using the same approval key. */
export function demoPublisher(afterAccept?: () => void) {
  const posts = new Map<string, ReturnType<typeof publicPost>>()
  return {
    posts,
    publish(key: string, post: ReturnType<typeof publicPost>) {
      if (!posts.has(key)) {
        posts.set(key, post)
        afterAccept?.()
      }
      return 'Demo ' + key
    },
  }
}

function decide(item: Capture, change: Command) {
  const { phase, workflow } = item
  if (item.status !== 'draft' || change.revision !== item.revision) return 'stale'
  if (change.action === 'reanalyze') {
    return canRefresh(workflow, phase) && workflow.attempts < 3 &&
      (!change.labelPhoto || change.labelPhoto <= workflow.photos.length) ? 'analyzing' : 'conflict'
  }
  if (change.action === 'save' && change.researchModel) {
    if (!canRefresh(workflow, phase) || workflow.analysis?.multiple ||
        change.review.model === workflow.review.model) return 'conflict'
    return manualModelCode(change.review.model) ? 'generating' : 'invalid'
  }
  if (change.action === 'retry') {
    return phase === 'failed' && workflow.attempts < 3 && workflow.visionRuns?.at(-1)?.outcome !== 'budget'
      ? 'analyzing' : 'conflict'
  }
  if (change.action === 'confirm' || change.action === 'simulate') {
    const channel = change.action === 'confirm' ? change.market : 'eBay'
    if (phase !== 'approved' || workflow.approval?.revision !== item.revision ||
      !workflow.review.markets.includes(channel)) return 'conflict'
    return change.action === 'simulate' ? 'approved' : 'published'
  }
  if (!('review' in change) || !['ready', 'needs-info', 'approved', 'failed'].includes(phase)) return 'conflict'
  const { review } = change
  if (change.action === 'save') return review.model ? 'ready' : 'needs-info'
  if (change.action === 'approve' && change.facebook) {
    const { photos } = change.facebook
    if (!review.markets.includes('Facebook') || !unique(photos) ||
        photos.some(digest => !workflow.photos.includes(digest))) return 'invalid'
  }
  if (workflow.analysis?.multiple) return 'invalid'
  return 'approved'
}

export function registerCaptures(app: FastifyInstance, pool: Pool, publisher: ReturnType<typeof demoPublisher>, openai: boolean, comps: boolean) {
  registerPhotos(app, pool)
  app.post('/api/captures', async (request, reply) => {
    const { id, photos, notes, facebookCategory, openai: consent, compsPricing, modelResearch } = manifest.parse(request.body)
    if (consent !== openai || compsPricing !== comps) return reply.code(409).send({ error: 'Analysis mode changed' })
    const sku = 'CAP-' + id.toUpperCase()
    const work: Workflow = {
      photos, notes, openai, compsPricing, modelResearch, attempts: 0, costCents: 0, analysis: null,
      requestedFacebookCategory: facebookCategory,
      research: [], review: { ...initialReview(), facebookCategory }, approval: null,
    }
    const created = await pool.query(`INSERT INTO items(sku,title,phase,workflow,facebook_category)
      VALUES ($1,'Photo draft','uploading',$2,$3) ON CONFLICT DO NOTHING`, [sku, work, facebookCategory])
    if (!created.rowCount) {
      const prior = await pool.query(`SELECT 1 FROM items WHERE sku=$1 AND
        workflow->'photos'=$2::jsonb AND workflow->>'notes'=$3 AND
        (workflow->>'requestedFacebookCategory') IS NOT DISTINCT FROM $7 AND
        COALESCE(workflow->>'openai','false')=$4 AND COALESCE(workflow->>'webPricing','false')='false'
        AND COALESCE(workflow->>'compsPricing','false')=$5 AND COALESCE(workflow->>'modelResearch','false')=$6`,
      [sku, JSON.stringify(photos), notes, String(openai), String(compsPricing), String(modelResearch), facebookCategory])
      if (!prior.rowCount) return reply.code(409).send({ error: 'Capture ID already used' })
    }
    return reply.code(created.rowCount ? 201 : 200).send({ sku })
  })

  app.put('/api/captures/:sku', { bodyLimit: 65536 }, async (request, reply) => {
    const { sku } = params.parse(request.params)
    const change = command.parse(request.body)
    const { rows: [item] } = await pool.query<Capture>(
      'SELECT revision,phase,status,workflow FROM items WHERE sku=$1 AND workflow IS NOT NULL', [sku])
    if (!item) return reply.code(404).send({ error: 'Capture missing' })
    if (change.action === 'regenerate') {
      if (!openai) return reply.code(409).send({ error: 'OpenAI is disabled' })
      const result = await requestRewrite(pool, sku, change)
      return reply.code(result.status).send(result.suggestion
        ? { suggestion: result.suggestion } : { error: 'Rewrite unavailable', reason: result.reason })
    }
    if (change.action === 'retry' && item.workflow.openai && !openai) {
      return reply.code(409).send({ error: 'Image analysis is off' })
    }
    const phase = decide(item, change)
    if (phase === 'invalid') return reply.code(400).send({ error: 'Check required fields and fulfillment' })
    if (phase === 'conflict' || phase === 'stale') return reply.code(409).send({ error: phase })
    const work = item.workflow
    if (phase === 'generating' || change.action === 'reanalyze') {
      if (!openai || committedCents(work.visionRuns ?? []) >= draftAiLimitCents) {
        return reply.code(409).send({ error: 'Analysis unavailable' })
      }
      work.refresh = change.action === 'reanalyze' ? 'photos' : 'model'
      work.labelPhoto = change.action === 'reanalyze' ? change.labelPhoto : undefined
      delete work.refreshFailed
    }
    if ('review' in change) {
      const ref = work.reference
      if (ref?.status === 'matched' && (ref.model !== change.review.model || ref.category !== change.review.category)) {
        const text = change.review.agentDescription
        if (withoutReference(text, ref) !== text) return reply.code(400).send({ error: 'Review model specifications' })
        delete work.reference
      }
      if (work.refresh === 'model') delete work.reference
      if (!work.reference) delete work.knowledgeFull
      work.review = change.review
      if (!matchesResearch(work, change.review)) work.research = []
      work.approval = change.action === 'approve' ? {
        revision: item.revision + 1,
        facebook: change.facebook,
        agentDescription: change.review.agentDescription,
        states: Object.fromEntries(change.review.markets.map((channel) =>
          [channel, channel === 'Facebook' ? 'Awaiting confirmation' : 'Ready for demo'])),
      } : null
    }
    let facebook = null
    let ebay = null
    if (change.action === 'confirm') {
      if (change.market === 'Facebook') facebook = listingEdit.shape.facebookUrl.parse(change.url)
      else ebay = listingEdit.shape.ebayUrl.parse(change.url)
      work.approval!.states[change.market] = 'Confirmed by seller'
      const other = change.market === 'Facebook' ? 'eBay' : 'Facebook'
      if (work.approval!.states[other]) work.approval!.states[other] = 'Blocked by active channel'
    }

    const review = work.review
    // Lock and recheck the approval before the fake sink. No external operation is performed here.
    const db = await pool.connect()
    try {
      await db.query('BEGIN')
      const current = await db.query(`SELECT 1 FROM items WHERE sku=$1 AND revision=$2
        AND status='draft' FOR UPDATE`, [sku, item.revision])
      if (!current.rowCount) {
        await db.query('ROLLBACK')
        return reply.code(409).send({ error: 'stale' })
      }
      // A rewrite may already have reserved part of this draft's budget. Serialize new paid work.
      if (work.refresh) {
        const active = await db.query(`SELECT 1 FROM listing_rewrites WHERE sku=$1 AND NOT finished
          AND expires_at>clock_timestamp()`, [sku])
        if (active.rowCount) {
          await db.query('ROLLBACK')
          return reply.code(409).send({ error: 'A rewrite is in progress' })
        }
      }
      if (change.action === 'simulate') {
        const key = sku + '-' + item.revision
        work.approval!.states.eBay = publisher.publish(key, publicPost(review, 'eBay'))
      }
      if (change.action === 'approve' && change.facebook) {
        await db.query(`INSERT INTO facebook_preparations(sku) VALUES ($1)
          ON CONFLICT (sku) DO UPDATE SET version=gen_random_uuid()`, [sku])
      }
      if (change.action === 'confirm') {
        await db.query('UPDATE facebook_preparations SET version=gen_random_uuid() WHERE sku=$1', [sku])
      }
      await db.query(`UPDATE items SET workflow=$2, phase=$3, revision=revision+$4,
          title=COALESCE(NULLIF($5,''),title), description=$6, asking_cents=$7, minimum_cents=$8,
          condition=$9, status=$10, facebook_url=$11, ebay_url=$12, facebook_category=$13 WHERE sku=$1`,
        [sku, work, phase, change.action === 'simulate' ? 0 : 1, review.title,
          publicPost(review, 'eBay').description, review.askingCents, review.minimumCents, review.condition,
          phase === 'published' ? 'active' : 'draft', facebook, ebay, review.facebookCategory || null])
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    } finally {
      db.release()
    }
    return reply.code(204).send()
  })
}
