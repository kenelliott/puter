import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { expect, it } from 'vitest'
import { buildApp } from '../src/app.ts'
import { demoPublisher } from '../src/captures.ts'
import { identify, readAnalysis, research, visionRequest } from '../src/drafting.ts'
import { fingerprint, preview } from '../src/photos.ts'
import { processNext } from '../src/worker.ts'
import { photoPath, pricing, proceeds, samplePostage, suggestedCopy } from '../../shared/listing.ts'

const headers = { 'x-puter-client': 'local' }
const binary = { ...headers, 'content-type': 'application/octet-stream' }
const fixture = (name: string) => readFileSync('fixtures/' + name + '.jpg')
const camera = fixture('camera')
const headphones = fixture('headphones')
const lamp = fixture('lamp')
const second = fixture('table')
const id = (n: number) => '10000000-0000-4000-8000-' + String(n).padStart(12, '0')
const sku = (n: number) => 'CAP-' + id(n)
const capture = (n: number, files: Buffer[]) => ({
  id: id(n), photos: files.map(fingerprint), notes: 'No box ' + n, reviewed: true,
})
const url = (n: number) => '/api/captures/' + sku(n)
const path = (n: number, file: Buffer) => photoPath(sku(n), fingerprint(file))
const post = (n: number, files: Buffer[]) => ({
  method: 'POST' as const, url: '/api/captures', headers, payload: capture(n, files),
})
const put = (n: number, file: Buffer) => ({
  method: 'PUT' as const, url: path(n, file), headers: binary, payload: file,
})
const edit = (n: number, revision: number, action: string, data = {}) => ({
  method: 'PUT' as const, url: url(n), headers, payload: { revision, action, ...data },
})

export function captureTests(app: FastifyInstance, pool: Pool) {
  const get = async (n: number) => (await app.inject('/api/listings/' + sku(n))).json()
  const upload = async (n: number, file: Buffer) => {
    expect((await app.inject(post(n, [file]))).statusCode).toBe(201)
    expect((await app.inject(put(n, file))).statusCode).toBe(204)
  }
  const drain = async () => {
    for (let job = 0; job < 20; job++) if (!await processNext(pool)) return
    throw new Error('Worker failed to drain')
  }

  it('denies unreviewed manifests, malformed transfers and writes without the local header', async () => {
    for (const request of [post(1, [camera]), put(1, camera), edit(1, 1, 'retry')]) {
      expect((await app.inject({ ...request, headers: {} })).statusCode).toBe(403)
    }
    for (const change of [{ photos: [] }, { reviewed: false }, { photos: ['bad'] }, { id: 'x' }]) {
      expect((await app.inject({ ...post(1, [camera]), payload: { ...capture(1,[camera]), ...change } })).statusCode).toBe(400)
    }
    expect((await app.inject(post(1, [camera, camera]))).statusCode).toBe(400)
    expect((await app.inject(edit(1, 1, 'retry'))).statusCode).toBe(404)
    expect((await app.inject(edit(1, 1, 'bad'))).statusCode).toBe(400)
    expect((await app.inject(put(1, camera))).statusCode).toBe(404)
    expect((await app.inject(path(1, camera))).statusCode).toBe(404)
    expect((await app.inject(url(1) + '/photos/bad')).statusCode).toBe(400)
    expect((await app.inject({ ...put(1, camera), payload: lamp })).statusCode).toBe(400)
    expect((await app.inject(put(1, Buffer.from('<svg/>')))).statusCode).toBe(400)
    expect((await app.inject(put(1, camera.subarray(0, 30)))).statusCode).toBe(400)
    expect((await app.inject(put(1, Buffer.alloc(12 * 1024 * 1024 + 1)))).statusCode).toBe(413)
  })

  it('decodes phone formats, strips metadata and rejects oversized dimensions', async () => {
    for (const type of ['png', 'webp', 'heic']) {
      const original = execFileSync('convert', ['-size', '80x64', 'xc:blue', '-comment', 'private-note', type + ':-'],
        { stdio: ['ignore', 'pipe', 'ignore'] })
      const jpeg = await preview(original)
      expect(jpeg?.subarray(0, 2).toString('hex'), type).toBe('ffd8')
      expect(jpeg?.includes('private-note')).toBe(false)
    }
    const wide = execFileSync('convert', ['-size', '10001x1', 'xc:blue', 'png:-'])
    expect(await preview(wide)).toBeNull()
  })

  it('resumes three isolated captures, survives duplicate deliveries and serves only the normalized copy', async () => {
    const starts = await Promise.all([app.inject(post(1,[camera,second])), app.inject(post(1,[camera,second]))])
    expect(starts.map((r) => r.statusCode).sort()).toEqual([200,201])
    expect(starts[0].json()).toEqual({ sku: sku(1) })
    expect((await app.inject(post(1,[lamp]))).statusCode).toBe(409)
    expect((await app.inject(put(1,lamp))).statusCode).toBe(409)
    expect((await app.inject(put(1,second))).statusCode).toBe(204)
    expect(await get(1)).toMatchObject({ phase: 'uploading', photos: [{ digest: fingerprint(second) }] })
    expect((await app.inject(edit(1, 1, 'retry'))).statusCode).toBe(409)
    await upload(2, headphones)
    await upload(3, lamp)
    const results = await Promise.all([app.inject(put(1,camera)), app.inject(put(1,camera))])
    expect(results.map((r) => r.statusCode)).toEqual([204,204])
    expect(await get(1)).toMatchObject({
      photo: path(1,camera), phase: 'analyzing', workflow: { photos: [fingerprint(camera),fingerprint(second)] },
    })
    const response = await app.inject(path(1,camera))
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toBe('image/jpeg')
    expect(response.rawPayload).toEqual(await preview(camera))
    expect(response.rawPayload.equals(camera)).toBe(false)
    await Promise.all([processNext(pool), processNext(pool)])
    await drain()
    await expect(processNext(pool)).resolves.toBe(false)
    for (const n of [1,2,3]) {
      const item = await get(n)
      expect(item.workflow.notes).toBe('No box ' + n)
      expect(item.workflow.attempts).toBe(1)
      expect(item.photos).toHaveLength(n === 1 ? 2 : 1)
      expect(item.status).toBe('draft')
      expect(item.revision).toBe(4)
    }
    expect((await get(1)).workflow.analysis.question).toContain('X-T30 II')
    expect((await get(3)).phase).toBe('needs-info')
    const listings = (await app.inject('/api/listings')).json().listings
    expect(listings[0]).not.toHaveProperty('workflow')
    expect(listings[0]).not.toHaveProperty('photos')
    expect((await app.inject(put(1,camera))).statusCode).toBe(204)
    expect((await get(1)).revision).toBe(4)
  })

  it('keeps analysis, pricing evidence and buyer-safe knowledge separate from publication', async () => {
    const { workflow } = await get(2)
    const samples = workflow.research
    expect(samples.map((row: { url: string }) => row.url)).toEqual(
      [1, 2, 3, 4].map((id) => '/?sample-listing=xm5-' + id))
    expect(workflow.review).not.toHaveProperty('manual')
    expect(pricing([...samples, samples[0], { ...samples[0], match: 'Exclude' }])).toEqual({
      count: 3, low: 16000, high: 20000, median: 18000, confidence: 'Moderate', quick: 16200, highAsk: 19800,
    })
    expect(pricing([samples[3]])).toBeNull()
    expect(pricing([{ ...samples[0], match: 'Similar', url: 'https://example.invalid/1' }])?.confidence).toBe('Low')
    expect(samplePostage(workflow.review.parcel)).toBeNull()
    expect(samplePostage({ ...workflow.review.parcel, confirmed: true })).toEqual({ near: 1000, far: 1800 })
    expect(proceeds(20500,1200,1200,2900,200)).toBe(17400)
    const request = visionRequest([headphones], 'Public note')
    expect(request.input[0].content).toHaveLength(2)
    expect(request).not.toHaveProperty('tools')
    expect(request.store).toBe(false)
    expect(() => readAnalysis({ status: 'incomplete' })).toThrow()
    for (const content of [{ type: 'refusal' }, { type: 'output_text', text: '{"status":"sold"}' }]) {
      expect(() => readAnalysis({ status: 'completed', output: [{ type: 'message', content: [content] }] })).toThrow()
    }
    expect(() => identify([], request)).toThrow()
    const both = identify([fingerprint(headphones),fingerprint(camera)],visionRequest([headphones,camera],''))
    expect(both.question).toContain('Multiple products')
    const review = workflow.review
    review.minimumCents = 12345
    expect(review).not.toHaveProperty('facts')
    expect(review.agentDescription).toContain('Actual battery life is untested')
    expect(review.agentDescription).toContain('carrying case')
    expect(review.agentDescription).not.toContain('12345')
    expect(workflow.approval).toBeNull()
  })

  it('saves the answer and rejects stale or alternate writes, including after worker restart', async () => {
    const { workflow } = await get(1)
    const review = { ...workflow.review, model: 'X-T30 II', agentDescription: 'Includes a strap.\nNo charger.' }
    Object.assign(review, suggestedCopy(workflow.analysis, review, workflow.notes))
    expect((await app.inject({ method: 'PUT', url: '/api/items/' + sku(1), headers, payload: { revision: 4, title: 'x' } })).statusCode).toBe(409)
    expect((await app.inject({ method: 'PUT', url: '/api/listings/' + sku(1), headers, payload: {
      revision: 4, title: 'x', status: 'active', askingCents: 300, description: '', facebookUrl: null, ebayUrl: null,
    } })).statusCode).toBe(409)
    expect((await app.inject({ method: 'DELETE', url: '/api/items/' + sku(1) + '?revision=4', headers })).statusCode).toBe(409)
    const save = () => app.inject(edit(1,4,'save',{review}))
    expect((await app.inject(edit(1,4,'save',{review:{...review,manual:[]}}))).statusCode).toBe(400)
    const results = await Promise.all([save(),save()])
    expect(results.map((r) => r.statusCode).sort()).toEqual([204,409])
    await drain()
    expect(await get(1)).toMatchObject({ title: 'Fujifilm X-T30 II Camera', revision: 5, phase: 'ready',
      workflow: { review: { agentDescription: review.agentDescription }, approval: null } })
  })

  it('checks terms, invalidates edits, reconciles an accepted demo and blocks a second publication', async () => {
    const { workflow } = await get(2)
    const review = {
      ...workflow.review, condition: 'Good', minimumCents: 15000, markets: ['Facebook','eBay'],
      agentDescription: 'The case is included.\nBattery life is untested.',
      defects: 'Scratch on ear cup', fulfillment: 'both', fees: 2900, parcel: { ...workflow.review.parcel, confirmed: true },
    }
    const approve = (revision: number, patch = {}) => app.inject(edit(2,revision,'approve',{review:{...review,...patch}}))
    for (const invalid of [
      { minimumCents: 18001 }, { askingCents: null }, { minimumCents: null }, { condition: '' }, { model: '' },
      { markets: [] }, { markets: ['Facebook'] }, { title: 'x'.repeat(81) }, { category: '' }, { description: '' },
      { parcel: workflow.review.parcel }, { fulfillment: 'shipping' }, { markets: ['other'] },
      { fees: 0 }, { fees: null }, { fees: 0, fulfillment: 'shipping', markets: ['eBay'] },
      { agentDescription: ['invalid'] }, { agentDescription: 'a'.repeat(12001) }, { facts: [] },
      { manual: workflow.research }, { research: workflow.research },
    ]) expect((await approve(4,invalid)).statusCode).toBe(400)
    expect(await get(2)).toMatchObject({ revision: 4, workflow: { approval: null } })
    expect((await approve(4)).statusCode).toBe(204)
    expect((await get(2)).workflow.approval.states.Facebook).toBe('Awaiting confirmation')
    expect((await get(2)).workflow.approval.agentDescription).toEqual(review.agentDescription)
    expect((await app.inject(edit(2,5,'save',{review:{...review,agentDescription:''}}))).statusCode).toBe(204)
    expect((await app.inject(edit(2,5,'simulate'))).statusCode).toBe(409)
    expect((await app.inject(edit(2,6,'simulate'))).statusCode).toBe(409)
    expect((await get(2)).workflow.approval).toBeNull()
    expect((await approve(6)).statusCode).toBe(204)
    const sink = demoPublisher(() => { throw new Error('Lost response') })
    const offline = buildApp(pool, undefined, sink)
    try {
      expect((await offline.inject(edit(2,7,'simulate'))).statusCode).toBe(500)
      expect((await offline.inject(edit(2,7,'simulate'))).statusCode).toBe(204)
      expect(sink.posts.size).toBe(1)
      const post = [...sink.posts.values()][0]
      expect(post.description).toContain('Scratch on ear cup')
      expect(post).not.toHaveProperty('facts')
      expect(post).not.toHaveProperty('agentDescription')
      expect(post.description).not.toContain('The case is included.')
      expect(post).not.toHaveProperty('minimumCents')
    } finally {
      await offline.close()
    }
    const confirm = (market: string, link: string) => app.inject(edit(2,7,'confirm',{market,url:link}))
    expect((await confirm('eBay','https://example.invalid/')).statusCode).toBe(400)
    const confirmed = await Promise.all([confirm('Facebook','https://facebook.com/marketplace/item/123/'),
      confirm('eBay','https://ebay.com/itm/456')])
    expect(confirmed.map((r) => r.statusCode).sort()).toEqual([204,409])
    expect(await get(2)).toMatchObject({ status: 'active', phase: 'published', revision: 8 })
    expect((await app.inject(edit(2,8,'simulate'))).statusCode).toBe(409)
    const published = await get(2)
    const update = (patch: object) => app.inject({
      method: 'PUT', url: '/api/listings/' + sku(2), headers, payload: {
        title: 'Updated title', revision: 8, status: 'active', description: 'Scratch on ear cup',
        askingCents: 20000, facebookUrl: published.facebookUrl, ebayUrl: published.ebayUrl, ...patch,
      },
    })
    expect((await update({ facebookUrl: 'https://facebook.com/marketplace/item/1', ebayUrl: 'https://ebay.com/itm/2' })).statusCode).toBe(409)
    expect((await update({})).statusCode).toBe(204)
    expect((await get(2)).workflow.approval).toBeNull()
  })

  it('withdraws demo comparisons when the seller corrects the matched product', async () => {
    await upload(5, headphones)
    await drain()
    const { workflow, revision } = await get(5)
    expect(workflow.research.length).toBeGreaterThan(0)
    const review = { ...workflow.review, model: 'Different product', title: 'Corrected', askingCents: null }
    expect((await app.inject(edit(5, revision, 'save', { review }))).statusCode).toBe(204)
    expect((await get(5)).workflow.research).toEqual([])
  })

  it('uses only linked provider sales for the automatic recommendation', async () => {
    await upload(7, camera)
    await processNext(pool)
    await processNext(pool, { identify, research(analysis) {
      const [sample] = research({ ...analysis, model: 'WH-1000XM5' })
      return [
        { ...sample, url: 'https://example.invalid/listing/1' },
        { ...sample, url: '', price: 32000 },
        { ...sample, url: 'javascript:void(0)', price: 48000 },
      ]
    } })
    await drain()
    const { workflow } = await get(7)
    expect(workflow.research).toEqual([expect.objectContaining({ url: 'https://example.invalid/listing/1' })])
    expect(workflow.review.askingCents).toBe(16000)
  })

  it('rejects a mixed photo set even after filling in the missing fields', async () => {
    expect((await app.inject(post(6,[headphones,camera]))).statusCode).toBe(201)
    for (const file of [headphones,camera]) expect((await app.inject(put(6,file))).statusCode).toBe(204)
    await drain()
    const item = await get(6)
    expect(item.workflow.analysis.multiple).toBe(true)
    const review = { ...item.workflow.review, title: 'Mixed', description: 'Mixed', category: 'Test',
      model: 'Test', condition: 'Good', markets: ['Facebook'], askingCents: 100, minimumCents: 100 }
    expect((await app.inject(edit(6,item.revision,'approve',{review}))).statusCode).toBe(400)
  })

  it('caps automatic work and leaves failures editable with no fabricated market data', async () => {
    await upload(4, lamp)
    const failed = () => { throw new Error('Offline') }
    await processNext(pool, { identify, research })
    await processNext(pool, { identify, research: failed })
    for (const v of [3,5]) {
      expect((await app.inject(edit(4,v,'retry'))).statusCode).toBe(204)
      await processNext(pool,{ identify: failed, research })
    }
    expect((await app.inject(edit(4,7,'retry'))).statusCode).toBe(409)
    const { workflow } = await get(4)
    expect(workflow.research).toEqual([])
    expect((await app.inject(edit(4,7,'save',{review:{...workflow.review,title:'Manual lamp'}}))).statusCode).toBe(204)
    expect((await get(4)).title).toBe('Manual lamp')
  })
}
