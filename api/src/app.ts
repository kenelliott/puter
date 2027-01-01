import Fastify, { type FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { ZodError } from 'zod'
import { client } from './database.ts'
import { createBody, deleteQuery, inventory, params, replaceBody } from './inventory.ts'
import { deleteListing, listingDeletion, listingEdit, saveListing, withChannels } from './listing.ts'
import { demoPublisher, registerCaptures } from './captures.ts'
import { registerEvents } from './events.ts'
import { registerSimulator } from './simulator.ts'
import { registerEdge } from './edge.ts'

/** Development-only seller API. The caller owns the pool lifecycle. */
export function buildApp(pool: Pool, observe?: (app: FastifyInstance) => void, publisher = demoPublisher(), openai = false, comps = false) {
  const app = Fastify({ exposeHeadRoutes: false, bodyLimit: 32_768 })
  observe?.(app)
  const items = inventory(pool)
  const db = client(pool)
  app.addHook('onClose', async () => db.$disconnect())

  app.setErrorHandler((error: Error & { statusCode?: number }, _request, reply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: 'Invalid item or revision' })
    const status = error.statusCode ?? 500
    return reply.code(status).send({ error: status >= 500 ? 'Service unavailable' : 'Invalid request' })
  })

  // A custom header prevents cross-origin form writes. This is not seller authentication.
  app.addHook('onRequest', async (request, reply) => {
    if (request.routeOptions.url === '/api/edge') return
    if (request.headers.origin?.startsWith('chrome-extension:') || request.headers.authorization) {
      return reply.code(403).send({ error: 'Use the paired sidebar' })
    }
    if (request.method !== 'GET' && request.headers['x-puter-client'] !== 'local') {
      return reply.code(403).send({ error: 'Expected local client header' })
    }
  })

  registerCaptures(app, pool, publisher, openai, comps)
  registerEvents(app, pool)
  registerEdge(app, pool)
  registerSimulator(app, pool)
  app.get('/api/health', async () => {
    await pool.query('SELECT 1 FROM items LIMIT 1')
    return { status: 'ok' }
  })

  // The grid only needs the latest preview per buyer. Load full histories on demand.
  app.get('/api/listings', async () => ({
    openai, comps,
    listings: (await db.item.findMany({
      omit: { minimumCents: true, workflow: true },
      orderBy: [{ createdAt: 'desc' }, { sku: 'asc' }],
      include: {
        threads: {
          omit: { latestRequest: true },
          where: { messages: { some: {} } },
          include: {
            _count: { select: { messages: true } },
            messages: { orderBy: { sentAt: 'desc' }, take: 1 },
          },
        },
      },
    })).map(withChannels),
  }))
  app.get('/api/listings/:sku', async (request, reply) => {
    const listing = await db.item.findUnique({
      where: params.parse(request.params),
      include: {
        photos: { select: { digest: true } },
        threads: {
          omit: { latestRequest: true },
          orderBy: { id: 'asc' },
          include: {
            messages: { orderBy: { sentAt: 'asc' } },
          },
        },
      },
    })
    return listing ? { ...withChannels(listing), openai } : reply.code(404).send({ error: 'Listing not found' })
  })

  app.put('/api/listings/:sku', async (request, reply) => {
    const { sku } = params.parse(request.params)
    const result = await saveListing(pool, sku, listingEdit.parse(request.body))
    if (result === 'ok') return reply.code(204).send()
    const status = result === 'missing' ? 404 : result === 'invalid' ? 400 : 409
    return reply.code(status).send({ error: result })
  })

  app.delete('/api/listings/:sku', async (request, reply) => {
    const { sku } = params.parse(request.params)
    const result = await deleteListing(pool, sku, listingDeletion.parse(request.query))
    if (result === 'ok') return reply.code(204).send()
    return reply.code(result === 'missing' ? 404 : 409).send({ error: result })
  })

  app.get('/api/items', async () => ({ items: await items.list() }))
  app.get('/api/items/:sku', async (request, reply) => {
    const { sku } = params.parse(request.params)
    return (await items.get(sku)) ?? reply.code(404).send({ error: 'Item not found' })
  })

  app.post('/api/items', async (request, reply) => {
    const item = await items.create(createBody.parse(request.body))
    if (!item) return reply.code(409).send({ error: 'SKU already exists' })
    return reply
      .code(201)
      .header('location', '/api/items/' + item.sku)
      .send(item)
  })

  // A conditional mutation fails equally for an absent, stale or no-longer-draft item.
  const conflict = { error: 'Current draft and matching revision required' }
  app.put('/api/items/:sku', async (request, reply) => {
    const { sku } = params.parse(request.params)
    const item = await items.replace(sku, replaceBody.parse(request.body))
    return item ?? reply.code(409).send(conflict)
  })
  app.delete('/api/items/:sku', async (request, reply) => {
    const { sku } = params.parse(request.params)
    const { revision } = deleteQuery.parse(request.query)
    if (!(await items.remove(sku, revision))) return reply.code(409).send(conflict)
    return reply.code(204).send()
  })

  return app
}
