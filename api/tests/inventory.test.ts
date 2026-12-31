import { readFileSync } from 'node:fs'
import { manage } from '../src/manage.ts'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { connect, databaseName, prepare, verifyIdentity } from '../src/database.ts'
import { start } from '../src/server.ts'

if (process.env.PUTER_TARGET !== 'test') throw new Error('Use pnpm test:api')
const pool = await connect('test')
const registered = new Set<string>()
const exercised = new Set<string>()
const app = buildApp(pool, (server) => {
  server.addHook('onRoute', ({ method, url }) => {
    for (const verb of [method].flat()) registered.add(verb + ' ' + url)
  })
  server.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode < 300) exercised.add(request.method + ' ' + request.routeOptions.url)
  })
})

const headers = { 'x-puter-client': 'local' }
const draft = { sku: 'NEW-1', title: 'Desk', askingCents: 12000, minimumCents: 9000 }
const replacement = { title: 'Solid oak desk', revision: 1, askingCents: 11000, minimumCents: 9000 }

beforeAll(async () => {
  // Simulate an existing pre-Prisma volume, including the old seed marker.
  await pool.query(readFileSync('prisma/migrations/0000_inventory/migration.sql', 'utf8'))
  await pool.query("INSERT INTO items(sku,title) VALUES ('OLD','Existing unpriced draft')")
  await pool.query(readFileSync('prisma/migrations/0001_pricing/migration.sql', 'utf8'))
  await pool.query(`INSERT INTO seed_history VALUES (1);
    INSERT INTO items (sku,title,status,asking_cents,minimum_cents) VALUES
      ('DEMO-1','Oak side table','draft',7500,5500),
      ('DEMO-2','Adjustable desk lamp','active',2500,1800),
      ('DEMO-3','Folding camp chair','pending',3000,2000),
      ('DEMO-4','Ceramic planter','sold',1200,900)`)
  await prepare(pool, 'test')
  await manage('seed', 'test')
  await app.ready()
})

afterAll(async () => {
  await app.close()
  await pool.end()
  expect(exercised).toEqual(registered)
})

it('rejects unknown targets and mismatched database identity before writes', async () => {
  expect(databaseName('dev')).toBe('puter_dev')
  expect(() => databaseName('prod')).toThrow()
  await expect(start(undefined, 0)).rejects.toThrow()
  await expect(verifyIdentity(pool, 'dev')).rejects.toThrow('Database target mismatch')
  await expect(prepare(pool, 'dev')).rejects.toThrow('Database target mismatch')
  // The test network's only "db" is disposable and must reject the dev role.
  await expect(connect('dev')).rejects.toMatchObject({ code: '28P01' })
})

it('serves health over HTTP and releases its connections', async () => {
  const server = await start('test', 0)
  try {
    const address = server.addresses()[0]
    if (typeof address === 'string') throw new Error('Expected a TCP listener')
    const port = address.port
    await expect(start('test', port)).rejects.toMatchObject({ code: 'EADDRINUSE' })
    const result = await fetch('http://127.0.0.1:' + port + '/api/health')
    expect(await result.json()).toEqual({ status: 'ok' })
  } finally {
    await server.close()
  }
  expect((await app.inject('/api/health')).statusCode).toBe(200)
})

it('returns safe errors when JSON is malformed or the database is unavailable', async () => {
  const malformed = await app.inject({
    method: 'POST',
    url: '/api/items',
    payload: '{',
    headers: { ...headers, 'content-type': 'application/json' },
  })
  expect(malformed.statusCode).toBe(400)
  expect(malformed.json()).toEqual({ error: 'Invalid request' })

  const disconnected = await connect('test')
  const offlineApp = buildApp(disconnected)
  await disconnected.end()
  try {
    const result = await offlineApp.inject('/api/health')
    expect(result.statusCode).toBe(500)
    expect(result.json()).toEqual({ error: 'Service unavailable' })
  } finally {
    await offlineApp.close()
  }
})

it('upgrades existing inventory and seeds exactly once', async () => {
  const response = await app.inject('/api/items')
  expect(response.statusCode).toBe(200)
  expect(response.json().items.map((item: { sku: string }) => item.sku)).toEqual([
    'DEMO-1',
    'DEMO-10',
    'DEMO-11',
    'DEMO-12',
    'DEMO-2',
    'DEMO-3',
    'DEMO-4',
    'DEMO-5',
    'DEMO-6',
    'DEMO-7',
    'DEMO-8',
    'DEMO-9',
    'OLD',
  ])
  expect((await app.inject('/api/items/OLD')).json()).toEqual({
    sku: 'OLD',
    title: 'Existing unpriced draft',
    description: '',
    status: 'draft',
    revision: 1,
    askingCents: null,
    minimumCents: null,
  })
  expect((await app.inject('/api/items/MISSING')).statusCode).toBe(404)
  expect((await app.inject('/api/items/bad')).statusCode).toBe(400)
})

it('returns listing previews and ordered buyer threads without duplicating seeds', async () => {
  const { listings } = (await app.inject('/api/listings')).json()
  expect(listings).toHaveLength(13)
  expect(listings.filter((item: { status: string }) => item.status === 'removed')).toHaveLength(2)
  const camera = listings.find((item: { sku: string }) => item.sku === 'DEMO-5')
  expect(camera).not.toHaveProperty('minimumCents')
  expect(camera.photo).toBe('/products/camera.jpg')
  expect(camera.threads).toHaveLength(2)
  expect(camera.threads[0].messages).toHaveLength(1)
  const details = (await app.inject('/api/listings/DEMO-5')).json()
  expect(details.threads[0].messages.map((m: { sender: string }) => m.sender)).toEqual([
    'buyer',
    'seller',
    'buyer',
  ])
  expect(details.threads[0].messages[0].offerCents).toBeLessThan(details.minimumCents)
  expect(details.threads[0].messages[2].unread).toBe(true)
  expect((await app.inject('/api/listings/DEMO-6')).json().agreedCents).toBe(30000)
  expect((await app.inject('/api/listings/DEMO-10')).json().threads).toEqual([])
  expect((await app.inject('/api/listings/MISSING')).statusCode).toBe(404)
  expect((await app.inject('/api/listings/bad')).statusCode).toBe(400)
})

it('runs the guarded schema workflows and refuses unsupported commands', async () => {
  await expect(manage('reset', 'test')).rejects.toThrow()
  await expect(manage('setup', 'prod')).rejects.toThrow()
  await manage('status', 'test')
  await manage('diff', 'test')
  await manage('migrate', 'test')
})

it('rejects writes from other origins and malformed or inconsistent prices', async () => {
  for (const method of ['POST', 'PUT', 'DELETE'] as const) {
    const url = method === 'POST' ? '/api/items' : '/api/items/OLD'
    expect((await app.inject({ method, url })).statusCode).toBe(403)
  }
  for (const changes of [
    { title: ' ' },
    { minimumCents: 12001 },
    { askingCents: null },
    { minimumCents: 0 },
    { askingCents: 25.5 },
    { status: 'sold' },
    { sku: 'a/b' },
  ]) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/items',
      headers,
      payload: { ...draft, ...changes },
    })
    expect(response.statusCode).toBe(400)
  }
  expect((await app.inject('/api/items/NEW-1')).statusCode).toBe(404)
})

it('creates only one draft for duplicate concurrent submissions', async () => {
  const post = () => app.inject({ method: 'POST', url: '/api/items', headers, payload: draft })
  const responses = await Promise.all([post(), post()])
  expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409])
  expect(responses.find((r) => r.statusCode === 201)?.headers.location).toBe('/api/items/NEW-1')
  expect((await app.inject('/api/items/NEW-1')).json()).toEqual({
    ...draft,
    description: '',
    revision: 1,
    status: 'draft',
  })
})

it('allows only one update per revision and never edits active listings', async () => {
  const put = (sku: string, payload: object) =>
    app.inject({ method: 'PUT', url: '/api/items/' + sku, headers, payload })
  expect((await put('OLD', { title: 'No revision' })).statusCode).toBe(400)
  expect((await put('MISSING', replacement)).statusCode).toBe(409)
  expect((await put('DEMO-2', replacement)).statusCode).toBe(409)
  const results = await Promise.all([put('OLD', replacement), put('OLD', replacement)])
  expect(results.map((r) => r.statusCode).sort()).toEqual([200, 409])
  expect((await app.inject('/api/items/OLD')).json()).toMatchObject({ ...replacement, revision: 2 })
})

it('deletes a current draft only and does not resurrect it on restart', async () => {
  const remove = async (suffix: string) =>
    (
      await app.inject({
        method: 'DELETE',
        url: '/api/items/' + suffix,
        headers,
      })
    ).statusCode
  expect(await remove('DEMO-1')).toBe(400)
  expect(await remove('DEMO-1?revision=2')).toBe(409)
  expect(await remove('DEMO-2?revision=1')).toBe(409)
  expect(await remove('DEMO-1?revision=1')).toBe(204)
  expect(await remove('DEMO-1?revision=1')).toBe(409)
  await prepare(pool, 'test')
  expect((await app.inject('/api/items/DEMO-1')).statusCode).toBe(404)
  expect((await app.inject('/api/items/DEMO-2')).json().revision).toBe(1)
})
