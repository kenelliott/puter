import type { Pool } from 'pg'
import { z } from 'zod'
import { cents, deleteQuery, fields } from './inventory.ts'

// A seller may reuse a SKU. The creation time prevents a delayed retry from
// deleting a replacement listing that also starts at revision one.
export const listingDeletion = deleteQuery.extend({ createdAt: z.iso.datetime({ precision: 3 }) })

/** Delete the local listing and its dependent records together. Never release a pending pickup here. */
export async function deleteListing(pool: Pool, sku: string, expected: z.infer<typeof listingDeletion>) {
  const deleted = await pool.query(
    `DELETE FROM items WHERE sku=$1 AND revision=$2 AND created_at=$3 AND status <> 'pending'`,
    [sku, expected.revision, expected.createdAt],
  )
  if (deleted.rowCount) return 'ok'
  const current = await pool.query('SELECT 1 FROM items WHERE sku=$1', [sku])
  return current.rowCount ? 'conflict' : 'missing'
}

// Accept direct item links, never arbitrary redirects or credential-bearing URLs.
// Remove tracking parameters without fetching anything from the marketplace.
function listingUrl(pattern: RegExp) {
  return z.string().trim().max(2048).regex(pattern)
    .transform((value) => value.split(/[?#]/, 1)[0]).nullable()
}

const confirmation = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('pickup'),
    agreed: z.literal(true),
    agreedCents: cents.unwrap(),
    pickupAt: z.iso.datetime().transform((value) => new Date(value))
      .refine((time) => time.getTime() % 1_800_000 === 0),
  }),
  z.strictObject({
    kind: z.literal('sale'),
    paid: z.literal(true),
    handedOver: z.literal(true),
    agreedCents: cents.unwrap(),
  }),
  z.strictObject({ kind: z.literal('release'), unpaidAndCancelled: z.literal(true) }),
])

export const listingEdit = z.strictObject({
  revision: z.int32().positive(),
  title: fields.title,
  description: fields.description.removeDefault(),
  condition: fields.condition,
  facebookCategory: fields.facebookCategory,
  askingCents: cents,
  status: z.enum(['draft', 'active', 'removed', 'sold', 'pending']),
  facebookUrl: listingUrl(/^https:\/\/(?:(?:www|m)\.)?facebook\.com\/marketplace\/item\/\d+\/?(?:[?#].*)?$/i),
  ebayUrl: listingUrl(/^https:\/\/(?:(?:www|m)\.)?ebay\.com\/itm\/(?:[\w%-]+\/)?\d+\/?(?:[?#].*)?$/i),
  confirmation: confirmation.optional(),
})
type Edit = z.infer<typeof listingEdit>

// Preserve channels known independently of manually entered links.
export function withChannels<T extends { channels: string[]; facebookUrl: string | null; ebayUrl: string | null }>(item: T) {
  const channels = new Set(item.channels)
  if (item.facebookUrl) channels.add('Facebook')
  if (item.ebayUrl) channels.add('eBay')
  return { ...item, channels: [...channels] }
}

type Current = {
  phase: string | null
  status: Edit['status']
  minimumCents: number | null
  agreedCents: number | null
  onEbay: boolean
  revision: number
}

function validateEdit(current: Current, edit: Edit) {
  const { confirmation: evidence, status, askingCents } = edit
  const { minimumCents, agreedCents } = current
  if (edit.revision !== current.revision) return 'stale'
  // Photo drafts go through the approval workflow. A generic edit cannot publish them.
  if (current.phase && (current.phase !== 'published' || status === 'draft')) return 'conflict'
  if (current.phase && edit.ebayUrl && edit.facebookUrl) return 'conflict'
  if (askingCents === null && status === 'active') return 'invalid'
  if (minimumCents !== null && (askingCents ?? 0) < minimumCents) return 'invalid'
  if (current.status === status) return evidence ? 'invalid' : 'ok'
  if (current.status === 'sold') return 'conflict'
  if (status === 'pending' || status === 'sold') {
    if (!evidence || evidence.kind === 'release') return 'invalid'
    if (evidence.agreedCents < (minimumCents ?? 0)) return 'invalid'
    if (status === 'pending') {
      if (evidence.kind !== 'pickup' || evidence.pickupAt.getTime() <= Date.now()) return 'invalid'
      // An eBay listing may still sell without a conversation. There is no order sync yet.
      if (current.status !== 'active' || current.onEbay || edit.ebayUrl) return 'conflict'
    } else {
      if (evidence.kind !== 'sale') return 'invalid'
      if (current.status === 'pending' && agreedCents !== evidence.agreedCents) return 'conflict'
    }
    return 'ok'
  }
  if (current.status === 'pending') {
    return status === 'removed' && evidence?.kind === 'release' ? 'ok' : 'conflict'
  }
  return evidence ? 'invalid' : 'ok'
}

/** Update seller-owned fields only. A revision change invalidates all checks above. */
export async function saveListing(pool: Pool, sku: string, edit: Edit) {
  const { rows: [current] } = await pool.query<Current>(
    `SELECT status, phase, revision, minimum_cents AS "minimumCents", agreed_cents AS "agreedCents",
            ('eBay' = ANY(channels) OR ebay_url IS NOT NULL) AS "onEbay"
     FROM items WHERE sku=$1`, [sku])
  if (!current) return 'missing'
  const decision = validateEdit(current, edit)
  if (decision !== 'ok') return decision
  const evidence = edit.confirmation
  const amount = evidence && evidence.kind !== 'release' ? evidence.agreedCents : null
  const pickup = evidence?.kind === 'pickup' ? evidence.pickupAt : null
  try {
    const result = await pool.query(
      `UPDATE items SET title=$3, description=$4, asking_cents=$5, facebook_url=$6, ebay_url=$7,
        status=$8, condition=COALESCE($11, condition), revision=revision+1,
        facebook_category=NULLIF(COALESCE($12, facebook_category), ''),
        workflow=jsonb_set(workflow,'{approval}','null'::jsonb),
        agreed_cents=CASE WHEN status=$8 THEN agreed_cents ELSE $9 END,
        event_at=CASE WHEN status=$8 THEN event_at WHEN $8 IN ('sold','removed') THEN CURRENT_TIMESTAMP
                      ELSE $10::timestamptz END,
        notes=CASE WHEN status=$8 THEN notes END
       WHERE sku=$1 AND revision=$2`,
      [sku, edit.revision, edit.title, edit.description, edit.askingCents, edit.facebookUrl,
        edit.ebayUrl, edit.status, amount, pickup, edit.condition, edit.facebookCategory],
    )
    return result.rowCount === 1 ? 'ok' : 'stale'
  } catch (error) {
    if (error instanceof Error && 'constraint' in error && error.constraint === 'items_pending_pickup') {
      return 'occupied'
    }
    throw error
  }
}
