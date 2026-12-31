import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'

const normalized = z.object({
  returned: z.int().nonnegative().max(500),
  items: z.array(z.object({
    title: z.string().min(1).max(120),
    url: z.string().regex(/^https:\/\/www\.ebay\.com\/itm\/[1-9]\d{8,13}$/),
    date: z.iso.date(),
    price: z.int32().positive(),
    shipping: z.int32().nonnegative().nullable(),
  })).max(500),
})
export type SoldPage = z.infer<typeof normalized>

async function read(db: Pool | PoolClient, key: string) {
  const { rows: [hit] } = await db.query<{ page: unknown; fetched_at: Date }>(
    "SELECT page, fetched_at FROM comps_cache WHERE query_key=$1 AND fetched_at > clock_timestamp() - interval '7 days'", [key])
  if (hit) return { page: normalized.parse(hit.page), fetchedAt: hit.fetched_at.toISOString(), cached: true }
}

function cacheKey(query: string) {
  return 'ebay:US:used:90d:240:ai:v1:' + query.toLowerCase().trim().replace(/\s+/g, ' ')
}

export function readCachedPage(pool: Pool, query: string) {
  return read(pool, cacheKey(query))
}

/** Cache the public sale page, never a draft's filtered matches, selected price or private fields. */
export async function cachedPage(pool: Pool, query: string, fetchPage: () => Promise<SoldPage>) {
  const key = cacheKey(query)
  const hit = await read(pool, key)
  if (hit) return hit

  // Serialize misses across workers without holding a transaction open during the HTTPS request.
  const client = await pool.connect()
  try {
    await client.query("SET lock_timeout = '50s'")
    await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [key])
    const other = await read(client, key)
    if (other) return other
    const page = normalized.parse(await fetchPage())
    const { rows: [saved] } = await client.query<{ fetched_at: Date }>(
      "WITH expired AS (DELETE FROM comps_cache WHERE query_key <> $1 AND fetched_at <= now() - interval '7 days') " +
      'INSERT INTO comps_cache(query_key, page) VALUES ($1,$2) ON CONFLICT(query_key) DO UPDATE ' +
      'SET page=excluded.page, fetched_at=excluded.fetched_at RETURNING fetched_at', [key, page])
    return { page, fetchedAt: saved.fetched_at.toISOString(), cached: false }
  } finally {
    // Discard this session so no lock or timeout can leak back into the pool, even after a failed request.
    client.release(true)
  }
}
