import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { example, products, simulatorCatalog, simulatorFacts, simulatorItem, type SimulatorFacts } from '../../shared/simulator.ts'

// Demo floors and approved prices stay outside the shared browser module.
const floors = { mixer: 30000, headphones: 15000, camera: 75000 }
export type SimulatorListing = SimulatorFacts & { title: string; price: number; minimum: number }

// Any marketplace can be tested before publication, without a paired extension.
// Confirming a post advances the revision once while retaining its approval.
const eligible = `
  minimum_cents > 0 AND asking_cents >= minimum_cents
  AND workflow #> '{review,askingCents}' = to_jsonb(asking_cents)
  AND workflow #> '{review,minimumCents}' = to_jsonb(minimum_cents)
  AND workflow #>> '{review,title}' = title
  AND jsonb_typeof(workflow #> '{approval,agentDescription}') = 'string'
  AND workflow #>> '{review,fulfillment}' IN ('pickup','shipping','both')
  AND ((phase='approved' AND status='draft' AND workflow #> '{approval,revision}' = to_jsonb(revision))
    OR (phase='published' AND status='active' AND workflow #> '{approval,revision}' = to_jsonb(revision-1)))`

/** Return only picker metadata. Neither price limits nor the full workflow go to the browser. */
export async function simulatorItems(pool: Pool) {
  const { rows } = await pool.query(`SELECT sku, title, asking_cents AS price,
    (workflow #>> '{approval,revision}')::integer AS revision,
    COALESCE(workflow #>> '{approval,facebook,photos,0}',workflow #>> '{photos,0}') AS digest
    FROM items WHERE ${eligible} ORDER BY created_at DESC, sku`)
  return simulatorCatalog.parse({ items: rows })
}

const context = simulatorFacts.extend({
  title: simulatorItem.shape.title, price: simulatorItem.shape.price, minimum: z.int32().positive(),
})

/** Lock the approved revision before the transcript. Worker claims already hold the
 * transcript lock, so use a snapshot there and revalidate before saving a result. */
export async function simulatorListing(db: PoolClient, sku: string, revision?: number) {
  const key = example.safeParse(sku)
  if (key.success) {
    const { title, price, knowledge, area } = products[key.data]
    return { title, price, knowledge, area, minimum: floors[key.data], fulfillment: 'pickup' as const }
  }
  const { rows: [row] } = await db.query(`SELECT title, asking_cents AS price, minimum_cents AS minimum,
    workflow #>> '{approval,agentDescription}' AS knowledge,
    COALESCE(workflow #>> '{approval,facebook,area}', '') AS area,
    workflow #>> '{review,fulfillment}' AS fulfillment
    FROM items WHERE sku=$1 AND ${eligible}
    ${revision === undefined ? '' : "AND workflow #> '{approval,revision}' = to_jsonb($2::integer) FOR SHARE"}`,
  revision === undefined ? [sku] : [sku, revision])
  if (row) return context.parse(row)
}
