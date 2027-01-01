import type { Pool } from 'pg'
import { z } from 'zod'
import { draftFacebookCategory } from '../../shared/facebook-categories.ts'
import { defaultListingCondition, listingCondition } from '../../shared/review.ts'

const sku = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,63}$/)
export const cents = z.int32().positive().nullable()
export const fields = {
  title: z.string().trim().min(1).max(150),
  description: z.string().trim().max(5000).default(''),
  condition: listingCondition.optional(),
  facebookCategory: draftFacebookCategory.optional(),
  askingCents: cents.default(null),
  minimumCents: cents.default(null),
}

function validPrices({
  askingCents,
  minimumCents,
}: {
  askingCents: number | null
  minimumCents: number | null
}) {
  return minimumCents === null || (askingCents !== null && minimumCents <= askingCents)
}

export const params = z.strictObject({ sku })
export const createBody = z.strictObject({
  sku, ...fields, condition: listingCondition.default(defaultListingCondition),
}).refine(validPrices)
export const replaceBody = z.strictObject({ revision: z.int32().positive(), ...fields }).refine(validPrices)
export const deleteQuery = z.strictObject({
  revision: z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .transform(Number)
    .pipe(z.int32().positive()),
})

// This projection is private to the seller. Never pass it to a listing provider.
const columns = `sku, title, description, condition, facebook_category AS "facebookCategory", status, revision,
                 asking_cents AS "askingCents", minimum_cents AS "minimumCents"`

export function inventory(pool: Pool) {
  return {
    async list() {
      return (await pool.query(`SELECT ${columns} FROM items ORDER BY sku`)).rows
    },
    async get(key: string) {
      return (await pool.query(`SELECT ${columns} FROM items WHERE sku = $1`, [key])).rows[0]
    },
    async create(item: z.infer<typeof createBody>) {
      const result = await pool.query(
        `INSERT INTO items (sku, title, description, asking_cents, minimum_cents, condition, facebook_category)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (sku) DO NOTHING RETURNING ${columns}`,
        [item.sku, item.title, item.description, item.askingCents, item.minimumCents, item.condition, item.facebookCategory || null],
      )
      return result.rows[0]
    },
    // Keep the state and version checks inside the write to avoid races between tabs.
    async replace(key: string, item: z.infer<typeof replaceBody>) {
      const result = await pool.query(
        `UPDATE items SET title=$3, description=$4, asking_cents=$5, minimum_cents=$6,
                          condition=COALESCE($7, condition), facebook_category=NULLIF(COALESCE($8, facebook_category), ''),
                          revision=revision+1
         WHERE sku=$1 AND revision=$2 AND status='draft' AND workflow IS NULL RETURNING ${columns}`,
        [key, item.revision, item.title, item.description, item.askingCents, item.minimumCents, item.condition, item.facebookCategory],
      )
      return result.rows[0]
    },
    async remove(key: string, revision: number) {
      // Returning a listing to draft must not make conversation history disposable.
      const result = await pool.query(`DELETE FROM items WHERE sku=$1 AND revision=$2 AND status='draft' AND workflow IS NULL
        AND NOT EXISTS (SELECT 1 FROM conversations WHERE item_sku=$1)`, [
        key,
        revision,
      ])
      return result.rowCount === 1
    },
  }
}
