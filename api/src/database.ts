import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/client/index.js'
import { seed } from './seed.ts'
import { Pool } from 'pg'
import { z } from 'zod'

export const target = z.enum(['dev', 'test'])
type Target = z.infer<typeof target>

// Connection details are fixed to Compose service DNS and synthetic credentials.
// No configurable URL, inherited PGHOST or fallback to a developer's database.
export function databaseName(mode: unknown) {
  return 'puter_' + target.parse(mode)
}

export async function connect(mode: Target) {
  if (!existsSync('/.dockerenv')) throw new Error('Use the Docker runner')
  const database = databaseName(mode)
  const pool = new Pool({
    host: 'db',
    port: 5432,
    database,
    user: database + '_app',
    password: 'local-' + database,
    ssl: false,
    connectionTimeoutMillis: 5000,
  })
  try {
    await verifyIdentity(pool, mode)
    return pool
  } catch (error) {
    await pool.end()
    throw error
  }
}

/** Check the read-only bootstrap marker as well as the connected role and DB. */
export async function verifyIdentity(pool: Pool, mode: Target) {
  const name = databaseName(mode)
  const result = await pool.query(
    `SELECT 1 FROM bootstrap.identity
     WHERE target = $1 AND current_database() = $1 AND current_user = $2`,
    [name, name + '_app'],
  )
  if (result.rowCount !== 1) throw new Error('Database target mismatch')
}

export function client(pool: Pool) {
  return new PrismaClient({ adapter: new PrismaPg(pool) })
}

export function migrate(mode: Target, ...args: string[]) {
  execFileSync('./node_modules/.bin/prisma', ['migrate', ...args], {
    stdio: 'inherit',
    env: {
      PATH: process.env.PATH,
      HOME: '/tmp',
      PUTER_TARGET: target.parse(mode),
      CHECKPOINT_DISABLE: '1',
    },
  })
}

/** Adopt the two legacy SQL migrations only when their tables already exist. */
export async function prepare(pool: Pool, mode: Target, task = 'setup') {
  await verifyIdentity(pool, mode)
  if (task === 'status') return migrate(mode, 'status')
  if (task === 'diff')
    return migrate(
      mode,
      'diff',
      '--from-config-datasource',
      '--to-schema',
      'prisma/schema.prisma',
      '--script',
    )
  if (task !== 'seed') {
    const {
      rows: [tables],
    } = await pool.query(`SELECT to_regclass('public.items') AS items,
      to_regclass('public.seed_history') AS seeds, to_regclass('public._prisma_migrations') AS history`)
    if (tables.items && !tables.history) {
      migrate(mode, 'resolve', '--applied', '0000_inventory')
      if (tables.seeds) migrate(mode, 'resolve', '--applied', '0001_pricing')
    }
    migrate(mode, 'deploy')
  }
  if (task !== 'migrate') {
    const db = client(pool)
    try {
      await seed(db)
    } finally {
      await db.$disconnect()
    }
  }
}
