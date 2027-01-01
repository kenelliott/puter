import type { PoolClient } from 'pg'
import type { Card, EdgeCommand } from '../../shared/edge.ts'
import type { Workflow } from '../../shared/listing.ts'

type Trial = Extract<EdgeCommand, { action: 'trial' }>['trial']
export type Approved = {
  sku: string; version: string; paused: boolean; prepared: number | null; trial: Trial | null
  workflow: Workflow & { approval: { revision: number; agentDescription: string; facebook: { photos: string[]; area: string } } }
  phase: 'approved' | 'published'
}

// Confirmation advances the inventory revision once without changing the approved snapshot.
// A later edit, sale, pending pickup or competing channel makes the entire selection ineligible.
export const eligible = `
  i.ebay_url IS NULL AND cardinality(i.channels)=0
  AND i.workflow #> '{review,markets}' ? 'Facebook'
  AND jsonb_array_length(i.workflow #> '{approval,facebook,photos}') > 0
  AND i.minimum_cents > 0 AND i.asking_cents >= i.minimum_cents
  AND i.asking_cents = (i.workflow #>> '{review,askingCents}')::integer
  AND i.minimum_cents = (i.workflow #>> '{review,minimumCents}')::integer
  AND (
    (i.phase='approved' AND i.status='draft' AND i.facebook_url IS NULL
     AND i.workflow #>> '{approval,states,Facebook}'='Awaiting confirmation'
     AND i.revision=(i.workflow #>> '{approval,revision}')::integer)
    OR (i.phase='published' AND i.status='active' AND i.facebook_url IS NOT NULL
     AND i.workflow #>> '{approval,states,Facebook}'='Confirmed by seller'
     AND i.revision=(i.workflow #>> '{approval,revision}')::integer+1)
  )`

/** Serialize actions with edits and reservations. Never return these private rows to the sidebar. */
export async function approved(db: PoolClient, sku?: string) {
  return (await db.query<Approved>(`SELECT i.sku, i.phase, i.workflow, p.version, p.paused,
    p.prepared_revision AS prepared, p.trial
    FROM items i JOIN facebook_preparations p ON p.sku=i.sku WHERE ${eligible}
    ${sku ? 'AND i.sku=$1 FOR UPDATE OF i' : 'ORDER BY i.created_at DESC, i.sku'}`, sku ? [sku] : [])).rows
}

export function summarize(row: Approved): Card {
  const { sku, version, paused, prepared, phase, trial, workflow: { approval, review } } = row
  const revision = approval.revision
  const state = phase === 'published' ? 'Confirmed' : !prepared ? 'Ready' :
    prepared === revision && trial?.matches !== false ? 'Draft prepared' : 'Needs review'
  return { sku, version, paused, revision, title: review.title, askingCents: review.askingCents!, state }
}
