import { readFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { processNext } from '../src/worker.ts'
import { manage } from '../src/manage.ts'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { connect, databaseName, prepare, verifyIdentity } from '../src/database.ts'
import { start } from '../src/server.ts'
import { captureTests } from './captures.ts'
import { testListingEvents } from './events.ts'
import { simulatorTests } from './simulator.ts'
import { edgeTests } from './edge.ts'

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
  // A real loopback document lets Chromium verify the socket's local origin.
  // A Playwright-fulfilled document has no network address for this check.
  server.get('/', async (_request, reply) =>
    reply.type('text/html').send(readFileSync('../frontend/dist/index.html')))
})

const headers = { 'x-puter-client': 'local' }
const draft = { sku: 'NEW-1', title: 'Desk', condition: 'New', facebookCategory: 'Furniture', askingCents: 12000, minimumCents: 9000 }
const replacement = { title: 'Solid oak desk', facebookCategory: 'Furniture', condition: 'Used - Like New', revision: 1, askingCents: 11000, minimumCents: 9000 }

beforeAll(async () => {
  // Exercise the complete SQL chain on an empty schema before the legacy upgrade.
  const blank = await pool.connect()
  try {
    await blank.query('BEGIN')
    for (const migration of ['0000_inventory', '0001_pricing', '0002_listings', '0003_listing_links',
      '0004_captures', '0005_agent_description', '0006_automatic_research', '0007_comps_cache',
      '0008_listing_events', '0009_round_draft_suggestions', '0010_listing_rewrites', '0011_edge', '0012_facebook_category',
      '0013_messenger_simulator', '0014_simulator_approvals']) {
      await blank.query(readFileSync(`prisma/migrations/${migration}/migration.sql`, 'utf8'))
    }
    expect((await blank.query('SELECT count(*)::int AS n FROM messenger_simulations')).rows).toEqual([{ n: 3 }])
    expect((await blank.query('SELECT facebook_url, ebay_url, facebook_category FROM items')).rows).toEqual([])
    expect((await blank.query('SELECT sku, digest FROM item_photos')).rows).toEqual([])
    expect((await blank.query('SELECT query_key, page, fetched_at FROM comps_cache')).rows).toEqual([])
    expect((await blank.query('SELECT sku, run FROM listing_rewrites')).rows).toEqual([])
    expect((await blank.query('SELECT paused, origin FROM edge_access')).rows).toEqual([{ paused: false, origin: null }])
    const legacy = {
      review: { title: 'Headphones', facts: [
        { source: 'Unknown', text: 'Battery untested.', share: false },
        { source: 'Seller', text: 'Case included.', share: true },
      ] },
      approval: { revision: 1, approvedFacts: [{ source: 'Seller', text: 'Case included.' }] },
    }
    await blank.query(`INSERT INTO items(sku,title,phase,workflow) VALUES
      ('A','Headphones','approved',$1), ('B','Camera','ready',$2)`,
      [legacy, { review: { facts: [] }, approval: null }])
    await blank.query(readFileSync('prisma/migrations/0005_agent_description/migration.sql', 'utf8'))
    expect((await blank.query('SELECT workflow FROM items ORDER BY sku')).rows).toEqual([
      { workflow: {
        review: { title: 'Headphones', agentDescription: 'Unverified: Battery untested.\n\nCase included.' },
        approval: { revision: 1, agentDescription: 'Case included.' },
      } },
      { workflow: { review: { agentDescription: '' }, approval: null } },
    ])
    const oldSale = { source: 'Older entry', price: 100 }
    const prior = {
      analysis: { model: 'WH-1000XM5' }, approval: { revision: 1 },
      review: { manual: [oldSale], askingCents: 18000 },
      research: [{ source: 'Demo 2', price: 18000, url: '' }],
    }
    await blank.query("UPDATE items SET workflow=$1 WHERE sku='A'", [prior])
    await blank.query("UPDATE items SET workflow=$1 WHERE sku='B'", [{ review: { manual: [] }, research: [] }])
    await blank.query(readFileSync('prisma/migrations/0006_automatic_research/migration.sql', 'utf8'))
    expect((await blank.query('SELECT workflow FROM items ORDER BY sku')).rows).toEqual([
      { workflow: {
        ...prior, review: { askingCents: 18000 }, archivedComparables: [oldSale],
        research: [{ source: 'Sample listing 2', price: 18000, url: '/?sample-listing=xm5-2' }],
      } },
      { workflow: { review: {}, research: [] } },
    ])
  } finally {
    await blank.query('ROLLBACK')
    blank.release()
  }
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
  expect((await pool.query('SELECT query_key FROM comps_cache')).rows).toEqual([])
  expect((await pool.query('SELECT id FROM listing_rewrites')).rows).toEqual([])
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
    condition: null,
    facebookCategory: null,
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
    { condition: 'Like new' }, { facebookCategory: 'Desks' },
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
  expect((await put('OLD', { ...replacement, condition: 'Refurbished' })).statusCode).toBe(400)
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

const edit = {
  title: 'Updated kit', description: 'Body and lens', askingCents: 75000, revision: 1,
  status: 'active', facebookUrl: null, ebayUrl: null,
}
const update = (sku: string, changes: object = {}) =>
  app.inject({ method: 'PUT', url: '/api/listings/' + sku, headers, payload: { ...edit, ...changes } })
const detail = async (sku: string) => (await app.inject('/api/listings/' + sku)).json()

it('validates and preserves the seller’s category unless it is explicitly cleared', async () => {
  await pool.query("INSERT INTO items(sku,title,facebook_category) VALUES ('CAT','Desk','Furniture')")
  expect((await update('CAT', { facebookCategory: 'Desks' })).statusCode).toBe(400)
  expect((await update('CAT')).statusCode).toBe(204)
  expect(await detail('CAT')).toMatchObject({ revision: 2, facebookCategory: 'Furniture' })
  expect((await update('CAT', { revision: 2, facebookCategory: '' })).statusCode).toBe(204)
  expect(await detail('CAT')).toMatchObject({ revision: 3, facebookCategory: null })
})

it('preserves old condition notes on unrelated edits and accepts only Marketplace grades on changes', async () => {
  await pool.query("INSERT INTO items(sku,title,condition) VALUES ('GRADE','Desk','Some wear on legs')")
  expect((await update('GRADE', { condition: 'Excellent' })).statusCode).toBe(400)
  expect(await detail('GRADE')).toMatchObject({ revision: 1, condition: 'Some wear on legs' })
  expect((await update('GRADE')).statusCode).toBe(204)
  expect(await detail('GRADE')).toMatchObject({ revision: 2, condition: 'Some wear on legs' })
  expect((await update('GRADE', { revision: 2, condition: 'Used - Fair' })).statusCode).toBe(204)
  expect(await detail('GRADE')).toMatchObject({ revision: 3, condition: 'Used - Fair' })
})

const created = '2026-11-12T14:00:00.000Z'
const deleteVersion = '?revision=1&createdAt=' + encodeURIComponent(created)
const deleteLocal = (sku: string, query = deleteVersion) =>
  app.inject({ method: 'DELETE', url: '/api/listings/' + sku + query, headers })

it('rejects unauthorized, invalid and stale deletions and preserves confirmed pickup reservations', async () => {
  await pool.query(`INSERT INTO items(sku,title,created_at,status,event_at,agreed_cents)
    VALUES ('KEEP-PICKUP','Reserved',$1,'pending','2026-11-13T09:00:00Z',5000)`, [created])
  const before = await detail('KEEP-PICKUP')
  expect((await app.inject({ method: 'DELETE', url: '/api/listings/KEEP-PICKUP' + deleteVersion })).statusCode).toBe(403)
  for (const query of ['', '?revision=1', deleteVersion.replace('=1&', '=0&'), deleteVersion + '&force=true']) {
    expect((await deleteLocal('KEEP-PICKUP', query)).statusCode).toBe(400)
  }
  expect((await deleteLocal('bad')).statusCode).toBe(400)
  expect((await deleteLocal('KEEP-PICKUP')).statusCode).toBe(409)
  expect(await detail('KEEP-PICKUP')).toEqual(before)
  const missing = await deleteLocal('UNKNOWN')
  expect(missing.statusCode).toBe(404)
  expect(missing.json()).toEqual({ error: 'missing' })
})

it('atomically deletes the selected local listing and its related data once, even with a concurrent retry', async () => {
  await pool.query(`INSERT INTO items(sku,title,status,phase,workflow,created_at,ebay_url)
    VALUES ('REMOVE-ONE','Camera','active','published','{}',$1,'https://www.ebay.com/itm/123456789012')`, [created])
  await pool.query(`INSERT INTO item_photos VALUES ('REMOVE-ONE','image','original','preview');
    INSERT INTO listing_rewrites(id,sku,revision,field,expires_at)
      VALUES ('40000000-0000-4000-8000-000000000000','REMOVE-ONE',1,'title','2026-11-12');
    INSERT INTO conversations VALUES ('thread-delete','REMOVE-ONE','Buyer','eBay');
    INSERT INTO messages(id,conversation_id,sender,body,sent_at)
      VALUES ('message-delete','thread-delete','buyer','Available?','2026-11-12')`)
  const original = await detail('REMOVE-ONE')
  const unrelated = await detail('DEMO-5')
  const conflict = await deleteLocal('REMOVE-ONE', deleteVersion.replace('=1&', '=2&'))
  expect(conflict.statusCode).toBe(409)
  expect(conflict.json()).toEqual({ error: 'conflict' })
  expect(await detail('REMOVE-ONE')).toEqual(original)
  const attempts = await Promise.all([deleteLocal('REMOVE-ONE'), deleteLocal('REMOVE-ONE')])
  expect(attempts.map(r => r.statusCode).sort()).toEqual([204,404])
  expect(attempts.find(r => r.statusCode === 204)?.body).toBe('')
  expect((await deleteLocal('REMOVE-ONE')).statusCode).toBe(404)
  expect((await app.inject('/api/listings/REMOVE-ONE')).statusCode).toBe(404)
  expect((await app.inject('/api/listings')).json().listings).not.toContainEqual(expect.objectContaining({ sku: 'REMOVE-ONE' }))
  expect((await pool.query(`SELECT sku FROM item_photos WHERE sku='REMOVE-ONE'
    UNION ALL SELECT sku FROM listing_rewrites WHERE sku='REMOVE-ONE'
    UNION ALL SELECT id FROM conversations WHERE item_sku='REMOVE-ONE'
    UNION ALL SELECT id FROM messages WHERE conversation_id='thread-delete'`)).rows).toEqual([])
  expect(await detail('DEMO-5')).toEqual(unrelated)
  await pool.query("INSERT INTO items(sku,title,created_at) VALUES ('REMOVE-ONE','Replacement','2026-11-14')")
  expect((await deleteLocal('REMOVE-ONE')).statusCode).toBe(409)
  expect(await detail('REMOVE-ONE')).toMatchObject({ title: 'Replacement', revision: 1 })
})

it.each(['draft', 'sold', 'removed'])('can delete a local %s listing with its current version', async status => {
  const sku = 'DELETE-' + status.toUpperCase()
  await pool.query('INSERT INTO items(sku,title,status,created_at) VALUES ($1,$1,$2,$3)', [sku, status, created])
  expect((await deleteLocal(sku)).statusCode).toBe(204)
  expect((await app.inject('/api/items/' + sku)).statusCode).toBe(404)
})

it('denies unauthorized or invalid edits without changing the item', async () => {
  const original = await detail('DEMO-5')
  expect(original).toMatchObject({ facebookUrl: null, ebayUrl: null })
  expect((await app.inject({ method: 'PUT', url: '/api/listings/DEMO-5', payload: edit })).statusCode).toBe(403)
  expect((await update('bad')).statusCode).toBe(400)
  expect((await update('MISSING')).statusCode).toBe(404)
  for (const changes of [
    { title: ' ' }, { description: 'x'.repeat(5001) }, { revision: 0 }, { askingCents: 1.2 },
    { status: 'other' }, { minimumCents: 1 }, { agreedCents: 90000 }, { askingCents: null },
    { facebookUrl: 'javascript:alert(1)' }, { ebayUrl: 'https://www.ebay.com.example.org/itm/12' },
    { facebookUrl: 'https://www.facebook.com/redirect/123' }, { ebayUrl: 'http://ebay.com/itm/12' },
    { ebayUrl: 'https://user@www.ebay.com/itm/1' }, { ebayUrl: 'https://www.ebay.com:8888/itm/1' },
    { status: 'sold' }, { status: 'pending' }, { askingCents: 74999 },
  ]) {
    expect((await update('DEMO-5', changes)).statusCode).toBe(400)
  }
  expect(await detail('DEMO-5')).toEqual(original)
})

it('saves one revision, normalizes listing URLs and preserves history on retries', async () => {
  const original = await detail('DEMO-5')
  const links = {
    facebookUrl: 'https://www.facebook.com/marketplace/item/123/',
    ebayUrl: 'https://www.ebay.com/itm/Camera/456',
  }
  const save = () => update('DEMO-5', { ...links, ebayUrl: links.ebayUrl + '?tracking=123', status: 'removed' })
  const results = await Promise.all([save(), save()])
  expect(results.map((result) => result.statusCode).sort()).toEqual([204, 409])
  expect((await save()).statusCode).toBe(409)
  expect(await detail('DEMO-5')).toEqual({
    ...original, ...edit, ...links, status: 'removed', revision: 2, eventAt: expect.any(String),
  })
  expect((await update('DEMO-5', { revision: 2 })).statusCode).toBe(204)
  expect(await detail('DEMO-5')).toMatchObject({ ...edit, revision: 3, eventAt: null })
  expect((await update('DEMO-5', { revision: 3, status: 'draft' })).statusCode).toBe(204)
  const deletion = await app.inject({ method: 'DELETE', url: '/api/items/DEMO-5?revision=4', headers })
  expect(deletion.statusCode).toBe(409)
  expect((await detail('DEMO-5')).threads).toEqual(original.threads)
})

it('supports unpriced drafts and updates dashboard channels when a link is added or cleared', async () => {
  await app.inject({ method: 'POST', url: '/api/items', headers, payload: { sku: 'EDIT', title: 'Kit' } })
  expect((await detail('EDIT')).condition).toBe('Used - Good')
  expect((await update('EDIT', { status: 'draft', askingCents: null })).statusCode).toBe(204)
  expect((await update('EDIT', { revision: 2, ebayUrl: 'https://ebay.com/itm/123' })).statusCode).toBe(204)
  const grid = async () => (await app.inject('/api/listings')).json().listings
    .find((listing: { sku: string }) => listing.sku === 'EDIT')
  expect(await grid()).toMatchObject({ channels: ['eBay'], status: 'active' })
  expect((await update('EDIT', { revision: 3, status: 'draft' })).statusCode).toBe(204)
  expect((await grid()).channels).toEqual([])
})

const pickup = {
  status: 'pending',
  confirmation: { kind: 'pickup', agreedCents: 50000, pickupAt: '2099-12-30T16:00:00.000Z', agreed: true },
}

it('reserves only available items at a confirmed price and free pickup slot', async () => {
  expect((await update('DEMO-8', pickup)).statusCode).toBe(409)
  expect((await update('DEMO-9', pickup)).statusCode).toBe(409)
  expect((await update('DEMO-2', { ...pickup, ebayUrl: 'https://ebay.com/itm/123' })).statusCode).toBe(409)
  expect((await update('DEMO-2', { ...pickup, confirmation: { ...pickup.confirmation, agreed: false } })).statusCode).toBe(400)
  expect((await update('DEMO-2', { confirmation: pickup.confirmation })).statusCode).toBe(400)
  expect((await update('DEMO-2', { status: 'sold', confirmation: pickup.confirmation })).statusCode).toBe(400)
  expect((await update('DEMO-2', { ...pickup, confirmation: { ...pickup.confirmation, agreedCents: 1799 } })).statusCode).toBe(400)
  for (const pickupAt of ['2020-01-01T05:30:00.000Z', '2099-12-30T16:10:00.000Z']) {
    expect((await update('DEMO-2', { ...pickup, confirmation: { ...pickup.confirmation, pickupAt } })).statusCode).toBe(400)
  }
  await app.inject({ method: 'POST', url: '/api/items', headers, payload: { sku: 'OTHER', title: 'Kit' } })
  expect((await update('OTHER')).statusCode).toBe(204)
  const attempts = await Promise.all([update('DEMO-2', pickup), update('OTHER', { ...pickup, revision: 2 })])
  expect(attempts.map((r) => r.statusCode).sort()).toEqual([204, 409])
  const winner = attempts[0].statusCode === 204 ? 'DEMO-2' : 'OTHER'
  const held = await detail(winner)
  const loser = await detail(winner === 'OTHER' ? 'DEMO-2' : 'OTHER')
  expect(loser).toMatchObject({ status: 'active', agreedCents: null, eventAt: null })
  expect(held).toMatchObject({ status: 'pending', agreedCents: 50000, eventAt: pickup.confirmation.pickupAt })
  expect((await update(winner, { revision: held.revision })).statusCode).toBe(409)
  expect((await update(winner, { revision: held.revision, status: 'removed',
    confirmation: { kind: 'release', unpaidAndCancelled: true } })).statusCode).toBe(204)
  expect(await detail(winner)).toMatchObject({ status: 'removed', agreedCents: null })
})

it('protects pending terms and requires seller confirmation to record a sale', async () => {
  const sale = { kind: 'sale', paid: true, handedOver: true, agreedCents: 30000 }
  const original = await detail('DEMO-6')
  expect((await update('DEMO-6', { status: 'removed' })).statusCode).toBe(409)
  for (const change of [{ paid: false }, { handedOver: false }, { agreedCents: 29999 }]) {
    expect((await update('DEMO-6', { status: 'sold', confirmation: { ...sale, ...change } })).statusCode).toBe(400)
  }
  expect((await update('DEMO-6', { status: 'sold', confirmation: { ...sale, agreedCents: 31000 } })).statusCode).toBe(409)
  expect(await detail('DEMO-6')).toEqual(original)
  expect((await update('DEMO-6', { status: 'pending' })).statusCode).toBe(204)
  expect((await update('DEMO-6', { revision: 2, status: 'sold', confirmation: sale })).statusCode).toBe(204)
  expect((await update('DEMO-6', { revision: 3 })).statusCode).toBe(409)
  expect((await update('DEMO-6', { revision: 3, status: 'sold', askingCents: 33000 })).statusCode).toBe(204)
  expect(await detail('DEMO-6')).toMatchObject({
    revision: 4, status: 'sold', askingCents: 33000, agreedCents: 30000, notes: null,
  })
})

captureTests(app, pool)
edgeTests(app, pool)
simulatorTests(app, pool)

it('upgrades untouched generated asks once and preserves saved, approved and protected prices', async () => {
  const migration = readFileSync('prisma/migrations/0009_round_draft_suggestions/migration.sql', 'utf8')
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    for (const [sku, phase, revision, price, floor, expected] of [
      ['MIXER', 'needs-info', 4, 18748, null, 18500],
      ['SMALL', 'ready', 4, 1250, null, 1300],
      ['ALIGNED', 'ready', 4, 18500, null, 18500],
      ['EDITED', 'ready', 5, 18748, null, 18748],
      ['APPROVED', 'approved', 4, 18748, null, 18748],
      ['FLOOR', 'needs-info', 4, 18748, 18700, 18748],
    ] as const) {
      const workflow = {
        attempts: 1, approval: phase === 'approved' ? { revision } : null,
        research: [{ price }], review: { askingCents: price, minimumCents: floor, markets: [] },
      }
      await db.query(`INSERT INTO items(sku,title,phase,revision,asking_cents,minimum_cents,workflow)
        VALUES ($1,'Test',$2,$3,$4,$5,$6)`, ['CAP-' + sku, phase, revision, price, floor, workflow])
      await db.query(migration)
      await db.query(migration)
      const { rows } = await db.query('SELECT revision, asking_cents, workflow FROM items WHERE sku=$1', ['CAP-' + sku])
      expect(rows).toEqual([{
        revision: price === expected ? revision : revision + 1,
        asking_cents: expected, workflow: { ...workflow, review: { ...workflow.review, askingCents: expected } },
      }])
    }
  } finally {
    await db.query('ROLLBACK')
    db.release()
  }
})

it('streams committed changes to same-origin listing subscribers', async () => {
  await testListingEvents(pool)
})

it('runs the phone capture and approval flow against the migrated test server', async () => {
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  let finished = false
  const browser = promisify(execFile)('node', ['../frontend/tests/capture.browser.ts', origin], { timeout: 50000 })
    .finally(() => { finished = true })
  async function worker() {
    while (!finished) {
      if (!await processNext(pool)) await sleep(100)
    }
  }
  await Promise.all([browser, worker()])
  const approved = await pool.query(`SELECT workflow #>> '{approval,agentDescription}' AS knowledge
    FROM items WHERE workflow->>'notes' = 'Phone demo headphones'`)
  expect(approved.rows).toEqual([{ knowledge: 'Includes case.\nBattery has not been tested.' }])
  const result = await pool.query(`SELECT phase,workflow->>'notes' AS note,
    (SELECT count(*)::int FROM item_photos p WHERE p.sku=items.sku) AS count
    FROM items WHERE workflow->>'notes' LIKE 'Phone demo %' ORDER BY note`)
  expect(result.rows).toEqual([
    { note: 'Phone demo camera', phase: 'needs-info', count: 2 },
    { note: 'Phone demo headphones', phase: 'approved', count: 2 },
    { note: 'Phone demo lamp', phase: 'needs-info', count: 2 },
  ])
}, 60000)
