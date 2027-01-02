import { responseText } from './openai-fixture.ts'
import sharp from 'sharp'
import { readFileSync } from 'node:fs'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { buildApp } from '../src/app.ts'
import { demoPublisher } from '../src/captures.ts'
import { identify, initialReview, research } from '../src/drafting.ts'
import { readAnalysis, visionRequest } from '../src/vision.ts'
import { specificationExample } from './specification-example.ts'
import { checkPhotos } from './photo-check.ts'
import { fingerprint, preview } from '../src/photos.ts'
import { processNext, recoverCachedPrices } from '../src/worker.ts'
import { processRewrite } from '../src/rewrites.ts'
import { compsSales, type SoldLookup } from '../src/comps.ts'
import { saleScorer } from '../src/sale-scoring.ts'
import { devProvider, visionSettings, type Transport } from '../src/openai.ts'
import { photoPath, pricing, proceeds, publicPost, samplePostage, suggestedCopy } from '../../shared/listing.ts'

const headers = { 'x-puter-client': 'local' }
const binary = { ...headers, 'content-type': 'application/octet-stream' }
const fixture = (name: string) => readFileSync('fixtures/' + name + '.jpg')
const camera = fixture('camera')
const headphones = fixture('headphones')
const lamp = fixture('lamp')
const second = fixture('table')
// Synthetic response for a stand mixer. It is never selected based on uploaded content.
const mixer = {
  brand: 'KitchenAid', category: 'Stand mixer', facebookCategory: 'Appliances', model: '', confidence: 'low', multiple: false,
  observation: 'Metallic finish and metal bowl.', accessories: 'Bowl shown.',
  question: 'Can you confirm the model number from the label?',
  evidence: [{ photo: 2, detail: 'Brand on front trim.' }, { photo: 3, detail: '5 QT and 325 W markings.' }],
  draft: {
    title: 'KitchenAid 5 Quart Tilt-Head Stand Mixer',
    description: 'This KitchenAid has a tilt head and a metallic finish. It’s the 5-quart size, rated at 325 watts.',
    condition: 'Used - Good', defects: 'There are a few marks on the housing.',
    agentDescription: 'Confirm operation and which attachments are included.',
  },
}
function responseFor(answer: unknown) {
  return { status: 'completed', output: [
    { type: 'reasoning' },
    { type: 'message', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(answer) }] },
  ] }
}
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
    const unreadable = await app.inject(put(1, camera.subarray(0, 30)))
    expect(unreadable.statusCode).toBe(400)
    expect(unreadable.json()).toEqual({ error: 'Invalid image or dimensions' })
    expect((await app.inject(put(1, Buffer.alloc(12 * 1024 * 1024 + 1)))).statusCode).toBe(413)
  })

  it('deletes a partially uploaded draft and rejects late uploads without queuing analysis', async () => {
    expect((await app.inject(post(91, [camera, lamp]))).statusCode).toBe(201)
    expect((await app.inject(put(91, camera))).statusCode).toBe(204)
    const { createdAt, revision } = await get(91)
    const version = new URLSearchParams({ createdAt, revision: String(revision) })
    const removed = await app.inject({ method: 'DELETE', url: '/api/listings/' + sku(91) + '?' + version, headers })
    expect(removed.statusCode).toBe(204)
    expect((await app.inject(path(91, camera))).statusCode).toBe(404)
    expect((await app.inject(put(91, lamp))).statusCode).toBe(404)
    expect((await app.inject('/api/listings/' + sku(91))).statusCode).toBe(404)
  })

  it('accepts a 24 MP phone JPEG and queues analysis after the second photo', async () => {
    const large = await sharp({ create: { width: 5712, height: 4284, channels: 3, background: 'gray' } })
      .withMetadata({ orientation: 6 }).jpeg().toBuffer()
    expect((await app.inject(post(90, [large, camera]))).statusCode).toBe(201)
    expect((await app.inject(put(90, large))).statusCode).toBe(204)
    expect(await get(90)).toMatchObject({ phase: 'uploading', photos: [{ digest: fingerprint(large) }] })
    const served = await app.inject(path(90, large))
    expect(served.statusCode).toBe(200)
    const metadata = await sharp(served.rawPayload).metadata()
    expect(metadata).toMatchObject({ format: 'jpeg', width: 1200, height: 1600 })
    expect(metadata.exif).toBeUndefined()
    expect(metadata.orientation).toBeUndefined()
    expect((await app.inject(put(90, camera))).statusCode).toBe(204)
    expect((await get(90)).phase).toBe('analyzing')
    await drain()
  })

  it('decodes phone formats, strips metadata and rejects oversized dimensions', async () => {
    // Synthetic 80x64 blue HEVC image. Sharp's prebuilt HEIF encoder would generate AVIF instead.
    const heic = Buffer.from('AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAT9tZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5waXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAFjAAEAAAAAAAAAIQAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEAAAAAv2lwcnAAAAChaXBjbwAAAHVodmNDAQNwAAAAAAAAAAAAHvAA/P34+AAADwMgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQCEAAQAoQgEBA3AAAAMAkAAAAwAAAwAeoCiBBZbqSSmubAgAAAMACAAAAwAIQCIAAQAHRAHBcrAiQAAAABRpc3BlAAAAAAAAAFAAAABAAAAAEHBpeGkAAAAAAwgICAAAABZpcG1hAAAAAAAAAAEAAQOBAoMAAAApbWRhdAAAAB0oAa8TgOUzwJ//+GQor/4CHV/v1CtUPRZzDgIEaw==', 'base64')
    const blue = sharp({ create: { width: 80, height: 64, channels: 3, background: 'blue' } })
      .withExif({ IFD0: { ImageDescription: 'private-note' } })
    const png = await blue.clone().png().toBuffer()
    const webp = await blue.clone().webp().toBuffer()
    expect(webp.includes('private-note')).toBe(true)
    for (const [type, original] of Object.entries({ png, webp, heic })) {
      const jpeg = await preview(original)
      expect(jpeg?.subarray(0, 2).toString('hex'), type).toBe('ffd8')
      expect(jpeg?.includes('private-note')).toBe(false)
      expect(await sharp(jpeg!).metadata()).toMatchObject({ width: 80, height: 64, format: 'jpeg' })
    }
    expect(await preview(heic.subarray(0, 35))).toBeNull()
    const wide = await sharp({ create: { width: 10001, height: 1, channels: 3, background: 'blue' } }).png().toBuffer()
    expect(await preview(wide)).toBeNull()
    expect(await preview(await sharp(wide).rotate(90).png().toBuffer())).toBeNull()
  })

  it('resumes three isolated captures, survives duplicate deliveries and serves only the normalized copy', async () => {
    const start = (facebookCategory: string) => app.inject({ ...post(1, [camera, second]),
      payload: { ...capture(1, [camera, second]), facebookCategory } })
    expect((await start('Unknown')).statusCode).toBe(400)
    const starts = await Promise.all([start('Antiques & Collectibles'), start('Antiques & Collectibles')])
    expect((await start('Tools')).statusCode).toBe(409)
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
    expect(await get(1)).toMatchObject({ facebookCategory: 'Antiques & Collectibles', workflow: {
      analysis: { facebookCategory: 'Electronics & computers' }, review: { facebookCategory: 'Antiques & Collectibles' },
    } })
    expect((await get(1)).description).toBe('This Fujifilm camera has a silver top and a textured black body.\nNo box 1')
    const sample = await get(2)
    expect(sample.description).toBe('I’m selling a pair of Sony WH-1000XM5 headphones in black. ' +
      'They fit over the ears and have a padded headband.\nNo box 2')
    expect(sample.workflow.analysis.accessories).toBe('')
    expect(JSON.stringify(sample.workflow.analysis.evidence)).not.toContain('carrying case')
    expect((await get(3)).phase).toBe('needs-info')
    const listings = (await app.inject('/api/listings')).json().listings
    expect(listings[0]).not.toHaveProperty('workflow')
    expect(listings[0]).not.toHaveProperty('photos')
    expect((await app.inject(put(1,camera))).statusCode).toBe(204)
    expect((await get(1)).revision).toBe(4)
  })

  it('prepares an offline request without printing image data or accepting duplicate or invalid files', async () => {
    const encoded = camera.toString('base64')
    const check = await checkPhotos([encoded, second.toString('base64')])
    expect(check).toEqual({ images: 2, normalizedBytes: expect.any(Number), requestBytes: expect.any(Number) })
    expect(check.requestBytes).toBeGreaterThan(check.normalizedBytes)
    await expect(checkPhotos([encoded, encoded])).rejects.toThrow('Duplicate')
    await expect(checkPhotos(['YWJj'])).rejects.toThrow('Unsupported')
    await expect(checkPhotos([])).rejects.toThrow()
    expect(() => visionRequest([], '')).toThrow()
    expect(() => visionRequest(Array(11).fill(camera), '')).toThrow()
    expect(() => visionRequest([camera], 'a'.repeat(501))).toThrow()
  })

  it('rejects invalid photo evidence, ambiguous guesses and model-supplied business decisions', () => {
    expect(readAnalysis(responseFor(mixer), 4)).toEqual(mixer)
    expect(() => readAnalysis(responseFor(mixer), 2)).toThrow('Unknown evidence photo')
    expect(() => readAnalysis({ status: 'completed', output: [] }, 1)).toThrow()
    const valid = responseFor(mixer)
    expect(() => readAnalysis({ ...valid, output: [...valid.output, ...valid.output] }, 4)).toThrow()
    for (const patch of [
      { draft: { ...mixer.draft, condition: 'Excellent' } },
      { facebookCategory: 'Small kitchen appliances' },
      { question: '' }, { model: 'Guess' }, { askingCents: 15000 }, { multiple: true, model: 'Guess' },
      { model: 'Example', confidence: 'high', evidence: [] },
      { evidence: [{ photo: 0, detail: 'Invalid' }] }, { draft: { ...mixer.draft, status: 'approved' } },
    ]) expect(() => readAnalysis(responseFor({ ...mixer, ...patch }), 4)).toThrow()
  })

  it('replays an uncertain four-view draft through the real worker without running model-specific research', async () => {
    const files = [second, lamp, headphones, camera]
    expect((await app.inject(post(8, files))).statusCode).toBe(201)
    for (const file of [...files].reverse()) expect((await app.inject(put(8, file))).statusCode).toBe(204)
    const requests: ReturnType<typeof visionRequest>[] = []
    const adapters = {
      identify(ids: string[], request: ReturnType<typeof visionRequest>) {
        requests.push(request)
        return readAnalysis(responseFor(mixer), ids.length)
      },
      research: vi.fn(research),
    }
    for (let stage = 0; stage < 3; stage++) await processNext(pool, adapters)
    expect(requests).toHaveLength(1)
    expect(requests[0].instructions).toContain('like a seller talking to one buyer')
    expect(requests[0].instructions).toContain('Never invent a personal story')
    expect(requests[0].text.format.schema).toMatchObject({
      required: expect.arrayContaining(['facebookCategory']),
      properties: { facebookCategory: { enum: expect.arrayContaining(['', 'Appliances', 'Furniture']) } },
    })
    const content = requests[0].input[0].content
    expect(content[0]).toEqual({ type: 'input_text', text: 'No box 8' })
    expect(content).toHaveLength(5)
    for (const [index, file] of files.entries()) {
      const copy = await preview(file)
      const part = content[index + 1]
      expect(part).toMatchObject({ type: 'input_image', detail: 'high' })
      expect('image_url' in part && part.image_url === 'data:image/jpeg;base64,' + copy!.toString('base64')).toBe(true)
    }
    expect(adapters.research).not.toHaveBeenCalled()
    const item = await get(8)
    expect(item).toMatchObject({
      phase: 'needs-info', status: 'draft',
      workflow: { approval: null, research: [], analysis: mixer, review: {
        ...mixer.draft, category: 'Stand mixer', facebookCategory: 'Appliances',
        description: mixer.draft.description + '\nNo box 8', askingCents: null, model: '',
      } },
    })
    expect(item.facebookCategory).toBe('Appliances')
    const postCopy = publicPost(item.workflow.review, 'eBay')
    expect(postCopy.category).toBe('Stand mixer')
    expect(postCopy.description).toBe(mixer.draft.description + '\nNo box 8\n\n' + mixer.draft.defects)
    expect(JSON.stringify(postCopy)).not.toContain(mixer.draft.agentDescription)
  })

  it('keeps analysis, pricing evidence and buyer-safe knowledge separate from publication', async () => {
    const { workflow } = await get(2)
    expect(workflow.review.condition).toBe('Used - Good')
    expect(workflow.review.facebookCategory).toBe('Electronics & computers')
    const samples = workflow.research
    expect(samples.map((row: { url: string }) => row.url)).toEqual(
      [1, 2, 3, 4].map((id) => '/?sample-listing=xm5-' + id))
    expect(workflow.review).not.toHaveProperty('manual')
    expect(pricing([...samples, samples[0], { ...samples[0], match: 'Exclude' }])).toEqual({
      count: 3, low: 16000, high: 20000, median: 18000, confidence: 'Moderate',
      quick: 16000, recommended: 18000, highAsk: 20000,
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
    expect(() => readAnalysis({ status: 'incomplete' }, 1)).toThrow()
    for (const content of [{ type: 'refusal' }, { type: 'output_text', text: '{"status":"sold"}' }]) {
      expect(() => readAnalysis({ status: 'completed', output: [{ type: 'message', content: [content] }] }, 1)).toThrow()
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
    expect(workflow.review.facebookCategory).toBe('Antiques & Collectibles')
    const review = { ...workflow.review, model: 'X-T30 II', agentDescription: 'Includes a strap.\nNo charger.' }
    Object.assign(review, suggestedCopy(workflow.analysis, review, workflow.notes))
    expect((await app.inject({ method: 'PUT', url: '/api/items/' + sku(1), headers, payload: { revision: 4, title: 'x' } })).statusCode).toBe(409)
    expect((await app.inject({ method: 'PUT', url: '/api/listings/' + sku(1), headers, payload: {
      revision: 4, title: 'x', status: 'active', askingCents: 300, description: '', facebookUrl: null, ebayUrl: null,
    } })).statusCode).toBe(409)
    expect((await app.inject({ method: 'DELETE', url: '/api/items/' + sku(1) + '?revision=4', headers })).statusCode).toBe(409)
    const save = () => app.inject(edit(1,4,'save',{review}))
    expect((await app.inject(edit(1,4,'save',{review:{...review,manual:[]}}))).statusCode).toBe(400)
    expect((await app.inject(edit(1,4,'save',{review:{...review,condition:'Used'}}))).statusCode).toBe(400)
    const results = await Promise.all([save(),save()])
    expect(results.map((r) => r.statusCode).sort()).toEqual([204,409])
    await drain()
    expect(await get(1)).toMatchObject({ title: 'Fujifilm X-T30 II Camera', revision: 5, phase: 'ready',
      workflow: { review: { agentDescription: review.agentDescription }, approval: null } })
  })

  it('checks terms, invalidates edits, reconciles an accepted demo and blocks a second publication', async () => {
    const { workflow } = await get(2)
    const review = {
      ...workflow.review, condition: 'Used - Good', minimumCents: 15000, markets: ['Facebook','eBay'],
      agentDescription: 'The case is included.\nBattery life is untested.',
      defects: 'Scratch on ear cup', fulfillment: 'both', fees: 2900, parcel: { ...workflow.review.parcel, confirmed: true },
    }
    const approve = (revision: number, patch = {}) => app.inject(edit(2,revision,'approve',{review:{...review,...patch}}))
    for (const invalid of [
      { minimumCents: 18001 }, { askingCents: null }, { minimumCents: null }, { condition: '' }, { condition: 'Good' }, { model: '' },
      { markets: [] }, { markets: ['Facebook'] }, { title: 'x'.repeat(81) }, { category: '' }, { description: '' },
      { facebookCategory: '' }, { facebookCategory: 'Electronics' }, { facebookCategory: undefined },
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
      expect(post.condition).toBe('Used - Good')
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
    const identity = { brand: 'Fujifilm', model: 'X-T30', category: 'Camera' }
    const answer = responseFor({
      ...identity, confidence: 'high', multiple: false, observation: 'Silver body.', question: '', accessories: '',
      evidence: [{ photo: 1, detail: 'Model marking on the camera body.' }],
      draft: { title: 'Fujifilm X-T30 Camera', description: 'Silver body.', condition: 'Used - Fair', defects: '',
        agentDescription: 'Confirm lens inclusion.' },
    })
    await processNext(pool, { identify: () => readAnalysis(answer, 1), research })
    const provider = vi.fn((query: Parameters<typeof research>[0]) => {
      const sample = {
        source: query.model, kind: 'Sold', match: 'Exact', price: 16000,
        shipping: 0, date: '2026-12-20', condition: 'Good',
      } as const
      return [
        { ...sample, url: 'https://example.invalid/listing/1' },
        { ...sample, url: '', price: 32000 },
        { ...sample, url: 'javascript:void(0)', price: 48000 },
      ]
    })
    await processNext(pool, { identify, research: provider })
    expect(provider).toHaveBeenCalledExactlyOnceWith(identity)
    await drain()
    const { workflow } = await get(7)
    expect(workflow.research).toEqual([expect.objectContaining({ url: 'https://example.invalid/listing/1' })])
    expect(workflow.review.condition).toBe('Used - Fair')
    expect(workflow.review.askingCents).toBe(16000)
  })

  it('rejects a mixed photo set even after filling in the missing fields', async () => {
    expect((await app.inject(post(6,[headphones,camera]))).statusCode).toBe(201)
    for (const file of [headphones,camera]) expect((await app.inject(put(6,file))).statusCode).toBe(204)
    await drain()
    const item = await get(6)
    expect(item.workflow.analysis.multiple).toBe(true)
    const review = { ...item.workflow.review, title: 'Mixed', description: 'Mixed', category: 'Test', facebookCategory: 'Miscellaneous',
      model: 'Test', condition: 'Used - Good', markets: ['Facebook'], askingCents: 100, minimumCents: 100 }
    expect((await app.inject(edit(6,item.revision,'approve',{review}))).statusCode).toBe(400)
  })

  const settings = visionSettings.parse({ model: 'gpt-4.1-mini-2025-04-14', limitCents: 1 })
  const enabled = buildApp(pool, undefined, undefined, true)
  app.addHook('onClose', async () => { await enabled.close() })
  const reviewed = (n: number, file: Buffer) => ({
    ...post(n, [file]), payload: { ...capture(n, [file]), openai: true },
  })
  const uploadReviewed = async (n: number, file: Buffer) => {
    expect((await enabled.inject(reviewed(n, file))).statusCode).toBe(201)
    expect((await enabled.inject(put(n, file))).statusCode).toBe(204)
  }
  const counted = () => Response.json({ input_tokens: 10000 })
  const analyzed = () => Response.json({
    ...responseFor({ ...mixer, evidence: [{ photo: 1, detail: 'Brand visible.' }] }),
    usage: { input_tokens: 10000, output_tokens: 500 },
  })

  const exactMixer = () => Response.json({
    ...responseFor({ ...mixer, model: 'MX-42', confidence: 'high', question: '', evidence: [{ photo: 1, detail: 'Model: MX-42' }] }),
    usage: { input_tokens: 10000, output_tokens: 500 },
  })
  async function startLookup(n: number, send: Transport) {
    const request = reviewed(n, camera)
    const manifest = { ...request, payload: { ...request.payload, modelResearch: true } }
    expect((await enabled.inject(manifest)).statusCode).toBe(201)
    expect((await enabled.inject(request)).statusCode).toBe(409)
    expect((await enabled.inject(put(n, camera))).statusCode).toBe(204)
    const adapters = { vision: { settings: { ...settings, limitCents: 25 }, send }, research }
    for (let stage = 0; stage < 3; stage++) expect(await processNext(pool, adapters)).toBe(true)
    return get(n)
  }

  it('reads one rotated label before research and keeps the public copy separate', async () => {
    const label = { photo: 1, rotation: '180', left: 200, top: 250, right: 800, bottom: 650 }
    const send = vi.fn<Transport>(async (url, init) => {
      if (url.endsWith('/input_tokens')) return counted()
      const body = JSON.parse(String(init.body))
      if (body.tools) return Response.json(specificationExample())
      const proposal = body.text.format.name === 'product_label' ? { status: 'exact', model: 'MX-42', marking: 'Model' }
        : { ...mixer, label, evidence: [], question: 'Is it tested?' }
      return Response.json({ ...responseFor(proposal), usage: { input_tokens: 10000, output_tokens: 100 } })
    })
    const { workflow } = await startLookup(126, send)
    expect(send).toHaveBeenCalledTimes(6)
    expect(String(send.mock.calls[3][1].body)).not.toContain('No box')
    expect(workflow).toMatchObject({ attempts: 1, costCents: 4,
      analysis: { model: 'MX-42', question: 'Is it tested?', identification: 'recovered' },
      review: { model: 'MX-42', agentDescription: expect.stringContaining('325 W') },
      visionRuns: [{ outcome: 'completed' }, { purpose: 'label' }, { purpose: 'specifications' }] })
  })

  it('reanalyzes a reviewed draft once per revision, preserves edits and never falls back to demo', async () => {
    const send = vi.fn<Transport>(async url => url.endsWith('/input_tokens') ? counted() : analyzed())
    const { workflow } = await startLookup(127, send)
    const review = { ...workflow.review, title: 'Edited mixer', facebookCategory: 'Household', agentDescription: 'My test note',
      askingCents: 4300, minimumCents: 4200, condition: 'Used - Fair', markets: ['Facebook'] }
    const fields = { review, reviewed: true, labelPhoto: 1 }
    const request = edit(127, 4, 'reanalyze', fields)
    expect((await app.inject(request)).statusCode).toBe(409)
    expect((await enabled.inject(edit(127, 4, 'reanalyze', { review }))).statusCode).toBe(400)
    expect((await enabled.inject(edit(127, 4, 'reanalyze', { ...fields, labelPhoto: 2 }))).statusCode).toBe(409)
    const responses = await Promise.all([enabled.inject(request), enabled.inject(request)])
    expect(responses.map(r => r.statusCode).sort()).toEqual([204, 409])
    send.mockResolvedValueOnce(counted()).mockResolvedValueOnce(analyzed())
      .mockResolvedValueOnce(counted()).mockResolvedValueOnce(Response.json({
        ...responseFor({ model: 'MX-42', marking: 'Model No', status: 'exact' }),
        usage: { input_tokens: 10000, output_tokens: 100 },
      })).mockResolvedValueOnce(counted()).mockResolvedValueOnce(Response.json(specificationExample()))
    const adapters = { vision: { settings: { ...settings, limitCents: 25 }, send }, research }
    for (let stage = 0; stage < 3; stage++) expect(await processNext(pool, adapters)).toBe(true)
    const refreshed = await get(127)
    expect(refreshed).toMatchObject({ revision: 8, phase: 'ready', workflow: {
      attempts: 2, approval: null, analysis: { identification: 'recovered', model: 'MX-42' },
      review: { ...review, model: 'MX-42', agentDescription: expect.stringContaining('My test note') },
    } })
    expect(refreshed.workflow.review.agentDescription).toContain('325 W')
    expect(refreshed.workflow.refresh).toBeUndefined()
    expect((await enabled.inject(edit(127, 8, 'reanalyze', { ...fields, review: refreshed.workflow.review }))).statusCode).toBe(204)
    send.mockRejectedValueOnce(new Error('offline'))
    await processNext(pool, adapters)
    expect((await get(127)).workflow).toMatchObject({ attempts: 3, refreshFailed: true, review: refreshed.workflow.review })
    expect((await enabled.inject(edit(127, 10, 'reanalyze', fields))).statusCode).toBe(409)
  })

  it('researches a seller-entered public code on save without resending photos or inventing evidence', async () => {
    const send = vi.fn<Transport>(async (url, init) => url.endsWith('/input_tokens') ? counted()
      : JSON.parse(String(init.body)).tools ? Response.json(specificationExample()) : analyzed())
    const { workflow } = await startLookup(128, send)
    const review = { ...workflow.review, model: 'MX-42', agentDescription: 'Private seller fact.' }
    const fields = { review, researchModel: true }
    const request = edit(128, 4, 'save', fields)
    expect((await app.inject(request)).statusCode).toBe(409)
    expect((await enabled.inject(edit(128, 4, 'save', { ...fields, review: { ...review, model: 'SN-999' } }))).statusCode).toBe(400)
    expect((await enabled.inject(request)).statusCode).toBe(204)
    expect((await enabled.inject(request)).statusCode).toBe(409)
    expect(await processNext(pool, { vision: { settings: { ...settings, limitCents: 25 }, send }, research })).toBe(true)
    const saved = await get(128)
    expect(saved.workflow.analysis).toEqual(workflow.analysis)
    expect(saved.workflow.review.agentDescription).toContain('Private seller fact.')
    expect(saved.workflow.review.agentDescription).toContain('Power - 325 W')
    expect(saved.workflow.reference.model).toBe('MX-42')
    expect(send).toHaveBeenCalledTimes(4)
    for (const [, init] of send.mock.calls.slice(2)) expect(String(init.body)).not.toMatch(/Private seller|data:image|No box/)
    expect((await enabled.inject(edit(128, 6, 'save', { review: saved.workflow.review, researchModel: true }))).statusCode).toBe(409)
  })

  it('blocks photo refresh on demo drafts and retains the first pass when a label request exceeds budget', async () => {
    await upload(129, camera)
    await drain()
    const demo = await get(129)
    expect((await enabled.inject(edit(129, demo.revision, 'reanalyze',
      { review: demo.workflow.review, reviewed: true }))).statusCode).toBe(409)
    await uploadReviewed(130, camera)
    const send = vi.fn<Transport>(async url => url.endsWith('/input_tokens') ? counted() : Response.json({
      ...responseFor({ ...mixer, evidence: [{ photo: 1, detail: 'A label is visible.' }] }),
      usage: { input_tokens: 10000, output_tokens: 500 },
    }))
    const adapters = { vision: { settings, send }, research }
    for (let stage = 0; stage < 3; stage++) expect(await processNext(pool, adapters)).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(await get(130)).toMatchObject({ phase: 'needs-info', workflow: {
      analysis: { identification: 'budget' }, review: { title: mixer.draft.title },
      costCents: 1, visionRuns: [{ outcome: 'completed' }, { purpose: 'label', outcome: 'budget', costCents: 0 }],
    } })
  })

  it('adds manufacturer facts only to reviewed private knowledge, preserving approval and invalidating stale matches', async () => {
    let held
    const send = vi.fn<Transport>(async (url, init) => {
      if (url.endsWith('/input_tokens')) return counted()
      if (!JSON.parse(String(init.body)).tools) return exactMixer()
      held = (await get(120)).workflow.visionRuns.at(-1)
      return Response.json(specificationExample())
    })
    const { workflow, phase } = await startLookup(120, send)
    expect(phase).toBe('ready')
    expect(held).toMatchObject({ outcome: 'pending', purpose: 'specifications', heldCents: 3 })
    expect(send).toHaveBeenCalledTimes(4)
    for (const [, init] of send.mock.calls.slice(2)) {
      const body = JSON.parse(String(init.body))
      expect(JSON.parse(body.input)).toEqual({ brand: 'KitchenAid', model: 'MX-42' })
      expect(body.tools).toEqual([{ type: 'web_search', search_context_size: 'low', filters: { allowed_domains: ['kitchenaid.com'] } }])
      expect(String(init.body)).not.toMatch(/No box|data:image|Confirm operation/)
    }
    expect(JSON.parse(String(send.mock.calls[3][1].body))).toMatchObject({
      store: false, max_tool_calls: 1, tool_choice: 'required', include: ['web_search_call.action.sources'],
    })
    expect(workflow).toMatchObject({ costCents: 3, reference: { status: 'matched', model: 'MX-42' }, research: [] })
    const review = { ...workflow.review, markets: ['Facebook'], askingCents: 5000, minimumCents: 4000 }
    expect(review.agentDescription).toContain(mixer.draft.agentDescription)
    expect(review.agentDescription).toContain('Power - 325 W')
    expect(JSON.stringify(publicPost(review, 'Facebook'))).not.toContain('325 W')
    expect((await enabled.inject(edit(120, 4, 'approve', { review }))).statusCode).toBe(204)
    expect((await get(120)).workflow.approval.agentDescription).toBe(review.agentDescription)
    review.model = 'MX-43'
    expect((await enabled.inject(edit(120, 5, 'save', { review }))).statusCode).toBe(400)
    review.agentDescription = 'Seller tested the switch.'
    expect((await enabled.inject(edit(120, 5, 'save', { review }))).statusCode).toBe(204)
    expect((await get(120)).workflow.reference).toBeUndefined()
  })

  it('keeps the photo draft on research failure, skips unidentified captures and never opts older drafts in', async () => {
    const send = vi.fn<Transport>(async (url, init) => {
      if (url.endsWith('/input_tokens')) return counted()
      if (JSON.parse(String(init.body)).tools) throw new Error('Lost response')
      return exactMixer()
    })
    const item = await startLookup(121, send)
    expect(item).toMatchObject({ phase: 'ready', workflow: { reference: { status: 'unavailable' },
      review: { agentDescription: mixer.draft.agentDescription } } })
    expect(item.workflow.visionRuns.at(-1)).toMatchObject({ outcome: 'provider', heldCents: 3 })
    const noModel = vi.fn<Transport>(async url => url.endsWith('/input_tokens') ? counted() : analyzed())
    expect((await startLookup(122, noModel)).workflow.reference).toEqual({ status: 'unidentified' })
    expect(noModel).toHaveBeenCalledTimes(2)
    await uploadReviewed(123, camera)
    const adapters = { vision: { settings: { ...settings, limitCents: 25 }, send }, research }
    for (let stage = 0; stage < 3; stage++) await processNext(pool, adapters)
    expect((await get(123)).workflow.reference).toBeUndefined()
    expect(send).toHaveBeenCalledTimes(6)
    const demo = post(124, [camera])
    expect((await app.inject({ ...demo, payload: { ...demo.payload, modelResearch: true } })).statusCode).toBe(400)
  })

  it('retains a lost search reservation and finishes from photo evidence without resubmitting', async () => {
    const request = reviewed(125, camera)
    expect((await enabled.inject({ ...request, payload: { ...request.payload, modelResearch: true } })).statusCode).toBe(201)
    expect((await enabled.inject(put(125, camera))).statusCode).toBe(204)
    const send = vi.fn<Transport>(async (url, init) => {
      if (url.endsWith('/input_tokens')) return counted()
      if (!JSON.parse(String(init.body)).tools) return exactMixer()
      await pool.query(`UPDATE items SET workflow=jsonb_set(workflow,'{claim,until}',to_jsonb('2000-01-01'::text))
        WHERE sku=$1`, [sku(125)])
      return Response.json(specificationExample())
    })
    const adapters = { vision: { settings: { ...settings, limitCents: 25 }, send }, research }
    for (let stage = 0; stage < 2; stage++) expect(await processNext(pool, adapters)).toBe(true)
    expect(await processNext(pool, adapters)).toBe(false)
    expect(await processNext(pool, adapters)).toBe(true)
    expect(send).toHaveBeenCalledTimes(4)
    const item = await get(125)
    expect(item).toMatchObject({ phase: 'ready', workflow: { reference: { status: 'unavailable' },
      review: { agentDescription: mixer.draft.agentDescription } } })
    expect(item.workflow.visionRuns.at(-1)).toMatchObject({ outcome: 'expired', purpose: 'specifications', heldCents: 3 })
  })

  it('rewrites one public field without saving, double billing, resending photos or exposing private fields', async () => {
    const fields = { title: 'My mixer', model: 'KSM150PSS', category: 'Stand mixer',
      description: 'Metal mixer\nNo box 40', condition: 'Used - Good', defects: 'Scuff on base' }
    const request = (n: number, field = 'title', revision = 4) =>
      edit(40, revision, 'regenerate', { id: id(n), field, fields })
    expect((await enabled.inject(request(40))).statusCode).toBe(404)
    await uploadReviewed(40, camera)
    expect((await enabled.inject(request(40, 'title', 1))).statusCode).toBe(409)
    const send = vi.fn<Transport>(async (url) => url.endsWith('/input_tokens') ? counted() : analyzed())
    const vision = { settings: { ...settings, limitCents: 5 }, send }
    for (let i = 0; i < 3; i++) await processNext(pool, { vision, research })
    const before = await get(40)
    expect(before.revision).toBe(4)
    expect(before.workflow.review.condition).toBe('Used - Good')
    expect((await app.inject(request(40))).statusCode).toBe(409)
    expect((await enabled.inject({ ...request(40), headers: {} })).statusCode).toBe(403)
    expect((await enabled.inject(request(40, 'agentDescription'))).statusCode).toBe(400)
    expect((await enabled.inject(request(40, 'title', 3))).statusCode).toBe(409)
    expect((await enabled.inject(edit(40, 4, 'regenerate', { id: id(40), field: 'title',
      fields: { ...fields, minimumCents: 1 } }))).statusCode).toBe(400)
    const waitForQueue = async (n: number) => vi.waitFor(async () => {
      expect((await pool.query('SELECT 1 FROM listing_rewrites WHERE id=$1 AND fields IS NOT NULL', [id(n)])).rowCount).toBe(1)
    })
    let suggestion = 'KitchenAid KSM150PSS mixer'
    send.mockClear().mockImplementation(async (url) => url.endsWith('/input_tokens') ? counted() :
      Response.json({ ...responseFor({ suggestion }), usage: { input_tokens: 10000, output_tokens: 40 } }))
    const title = enabled.inject(request(40)).then(r => r)
    await waitForQueue(40)
    expect((await enabled.inject(request(41))).statusCode).toBe(409)
    expect((await Promise.all([processRewrite(pool, vision), processRewrite(pool, vision)])).sort()).toEqual([false, true])
    expect((await title).json()).toEqual({ suggestion })
    expect((await enabled.inject(request(40))).statusCode).toBe(409)
    expect(send).toHaveBeenCalledTimes(2)
    for (const [, init] of send.mock.calls) {
      const body = JSON.parse(String(init.body))
      expect(body.input[0].content).toEqual([{ type: 'input_text', text: expect.any(String) }])
      expect(JSON.parse(body.input[0].content[0].text)).toEqual({ fields, context: { brand: 'KitchenAid' },
        edited: expect.arrayContaining(['model', 'title', 'description', 'defects']), publicNotes: 'No box 40' })
      expect(body.instructions).toContain('listing title')
    }
    const rewrite = async (n: number) => {
      const result = enabled.inject(request(n, 'description')).then(r => r)
      await waitForQueue(n)
      expect(await processRewrite(pool, vision)).toBe(true)
      return result
    }
    fields.title = suggestion
    suggestion = 'Selling my KitchenAid stand mixer.'
    expect((await rewrite(42)).json()).toEqual({ suggestion: suggestion + '\nNo box 40' })
    suggestion = 'This works perfectly.'
    const unsupported = await rewrite(43)
    expect(unsupported.statusCode).toBe(503)
    expect(unsupported.json().reason).toBe('performance')
    suggestion = 'Metal mixer'
    const repeated = await rewrite(44)
    expect(repeated.statusCode).toBe(503)
    expect(repeated.json().reason).toBe('unchanged')
    expect((await rewrite(45)).statusCode).toBe(429)
    expect(send).toHaveBeenCalledTimes(8)
    expect(await get(40)).toEqual(before)
    expect((await pool.query('SELECT fields,finished,suggestion FROM listing_rewrites WHERE sku=$1', [sku(40)])).rows)
      .toEqual(Array(5).fill({ fields: null, finished: true, suggestion: null }))

    // A draft that exhausted the former cap can use the increase without resetting its history.
    const provider = devProvider('dev', 'true', () => 'synthetic', send)!
    suggestion = 'My mixer has a metal finish.'
    const resumed = enabled.inject(request(46, 'description')).then(r => r)
    await waitForQueue(46)
    expect(await processRewrite(pool, provider)).toBe(true)
    expect((await resumed).json()).toEqual({ suggestion: suggestion + '\nNo box 40' })
    expect((await pool.query('SELECT id FROM listing_rewrites WHERE sku=$1', [sku(40)])).rowCount).toBe(6)
    expect(await get(40)).toEqual(before)
  })

  it('prioritizes saved and unsaved corrections, accepts supported claims and records only safe rejection codes', async () => {
    await uploadReviewed(42, lamp)
    const send = vi.fn<Transport>(async (url) => url.endsWith('/input_tokens') ? counted() : analyzed())
    const vision = { settings: { ...settings, limitCents: 5 }, send }
    for (let i = 0; i < 3; i++) await processNext(pool, { vision, research })
    const { workflow: { review }, revision } = await get(42)
    const condition = 'New'
    const { title, model, category, defects } = review
    const description = 'My mixer includes a bowl.\nNo box 42'
    const fields = { title, model, category, description, condition, defects }
    const rewrite = async (n: number, version: number, suggestion: string) => {
      send.mockClear().mockImplementation(async url => url.endsWith('/input_tokens') ? counted() :
        Response.json({ ...responseFor({ suggestion }), usage: { input_tokens: 10000, output_tokens: 40 } }))
      const response = enabled.inject(edit(42, version, 'regenerate', { field: 'description', id: id(n), fields })).then(r => r)
      await vi.waitFor(async () => {
        expect((await pool.query('SELECT 1 FROM listing_rewrites WHERE id=$1', [id(n)])).rowCount).toBe(1)
      })
      expect(await processRewrite(pool, vision)).toBe(true)
      const result = await response
      const body = JSON.parse(String(send.mock.calls[1][1].body))
      const data = JSON.parse(body.input[0].content[0].text)
      if (fields.description === review.description) expect(data.edited).toEqual(['condition'])
      else expect(data.edited).toEqual(expect.arrayContaining(['condition','description']))
      expect(data.fields.condition).toBe(condition)
      expect(data.context).toEqual({ brand: 'KitchenAid' })
      expect(data.fields.defects).toBe('')
      return result
    }
    const copy = 'This brand new KitchenAid mixer comes with a bowl.'
    expect((await rewrite(61, revision, copy)).json()).toEqual({ suggestion: copy + '\nNo box 42' })
    const conditionOnly = 'This KitchenAid stand mixer is brand new. It has a 325-watt motor.'
    fields.description = review.description
    const mixed = 'This KitchenAid stand mixer is brand new. It comes with a whisk. It has a 325-watt motor.'
    expect((await rewrite(63, revision, mixed)).json()).toEqual({ suggestion: conditionOnly + '\nNo box 42' })
    fields.description = description
    expect((await enabled.inject(edit(42, revision, 'save', { review: { ...review, ...fields } }))).statusCode).toBe(204)
    const rejection = await rewrite(62, revision + 1, 'This mixer includes a spare whisk.')
    expect(rejection.json()).toEqual({ error: 'Rewrite unavailable', reason: 'accessories' })
    const { rows: [saved] } = await pool.query('SELECT run,fields,suggestion FROM listing_rewrites WHERE id=$1', [id(62)])
    expect(saved).toMatchObject({ run: { outcome: 'invalid', reason: 'accessories', costCents: 1 }, fields: null, suggestion: null })
    expect(JSON.stringify(saved)).not.toContain('whisk')
    expect((await get(42)).workflow.review).toMatchObject(fields)
  })

  it('discards a rewrite if another tab saves during generation and never retries expired input', async () => {
    await uploadReviewed(41, camera)
    const send = vi.fn<Transport>(async (url) => url.endsWith('/input_tokens') ? counted() : analyzed())
    const vision = { settings: { ...settings, limitCents: 5 }, send }
    for (let i = 0; i < 3; i++) await processNext(pool, { vision, research })
    const { workflow: { review }, revision } = await get(41)
    const { title, model, description, category, condition, defects } = review
    const fields = { title, model, description, category, condition, defects }
    send.mockClear().mockImplementation(async (url, init) => {
      if (url.endsWith('/input_tokens')) return counted()
      const body = JSON.parse(String(init.body))
      expect(JSON.parse(body.input[0].content[0].text).context).toEqual({ brand: mixer.brand, observation: mixer.observation })
      const saved = await enabled.inject(edit(41, revision, 'save', { review: { ...review, title: 'My correction' } }))
      expect(saved.statusCode).toBe(204)
      return Response.json({ ...responseFor({ suggestion: 'Another title' }), usage: { input_tokens: 10000, output_tokens: 40 } })
    })
    const result = enabled.inject(edit(41, revision, 'regenerate', { field: 'title', id: id(50), fields })).then(r => r)
    await vi.waitFor(async () => {
      expect((await pool.query('SELECT 1 FROM listing_rewrites WHERE id=$1', [id(50)])).rowCount).toBe(1)
    })
    expect(await processRewrite(pool, vision)).toBe(true)
    expect((await result).statusCode).toBe(503)
    expect((await get(41)).title).toBe('My correction')
    await pool.query(`INSERT INTO listing_rewrites(id,sku,revision,field,fields,expires_at)
      VALUES ($1,$2,$3,'title',$4,now()-interval '1 minute')`, [id(51),sku(41),revision+1,fields])
    expect(await processRewrite(pool, vision)).toBe(false)
    expect((await pool.query('SELECT fields,finished FROM listing_rewrites WHERE id=$1',[id(51)])).rows)
      .toEqual([{ fields: null, finished: true }])
    expect(send).toHaveBeenCalledTimes(2)
  })

  it('requires matching consent, keeps demo captures local and never downgrades reviewed captures', async () => {
    expect((await enabled.inject('/api/listings')).json().openai).toBe(true)
    expect((await app.inject('/api/listings')).json().openai).toBe(false)
    expect((await app.inject(reviewed(13, camera))).statusCode).toBe(409)
    expect((await enabled.inject(post(13, [camera]))).statusCode).toBe(409)
    expect((await app.inject('/api/listings/' + sku(13))).statusCode).toBe(404)
    await upload(13, camera)
    expect((await enabled.inject(reviewed(13, camera))).statusCode).toBe(409)
    const send = vi.fn<Transport>(async (url) => url.endsWith('/input_tokens') ? counted() : analyzed())
    const vision = devProvider('dev', 'true', () => 'synthetic', send)!
    await processNext(pool, { vision, research })
    await drain()
    expect(send).not.toHaveBeenCalled()
    expect((await get(13)).workflow.analysis.brand).toBe('Fujifilm')
    await uploadReviewed(14, lamp)
    expect((await enabled.inject(reviewed(14, lamp))).statusCode).toBe(200)
    await processNext(pool)
    expect(await get(14)).toMatchObject({ phase: 'failed', workflow: { openai: true, analysis: null } })
    expect((await app.inject(edit(14, 2, 'retry'))).statusCode).toBe(409)
    expect((await enabled.inject(edit(14, 2, 'retry'))).statusCode).toBe(204)
    await processNext(pool, { vision, research })
    await drain()
    expect(send).toHaveBeenCalledTimes(2)
    expect((await get(14)).workflow.review.title).toBe(mixer.draft.title)
  })

  it('releases locks during a provider call and commits one measured result despite concurrent workers', async () => {
    await uploadReviewed(9, lamp)
    let competing: boolean | undefined
    let held: number | undefined
    const send = vi.fn<Transport>(async (url) => {
      if (url.endsWith('/input_tokens')) return counted()
      const row = await pool.query(`SELECT workflow FROM items WHERE sku=$1 FOR UPDATE NOWAIT`, [sku(9)])
      held = row.rows[0].workflow.visionRuns[0].heldCents
      competing = await processNext(pool)
      return analyzed()
    })
    await processNext(pool, { vision: { settings, send }, research })
    expect(held).toBe(1)
    expect(competing).toBe(false)
    expect(send).toHaveBeenCalledTimes(2)
    await drain()
    const item = await get(9)
    expect(item.workflow).not.toHaveProperty('claim')
    expect(item).toMatchObject({
      phase: 'needs-info', revision: 4, workflow: { attempts: 1, costCents: 1, approval: null,
        visionRuns: [{ outcome: 'completed', inputTokens: 10000, outputTokens: 500, costCents: 1, heldCents: 0 }],
      },
    })
  })

  it('keeps demo prices, packing and agent claims out of a provider result for the same model', async () => {
    await uploadReviewed(12, headphones)
    const answer = identify([fingerprint(headphones)], visionRequest([headphones], ''))
    const send: Transport = async (url) => url.endsWith('/input_tokens') ? counted() : Response.json({
      ...responseFor({ ...answer, evidence: [{ photo: 1, detail: 'WH-1000XM5 on headband.' }],
        draft: { ...answer.draft, agentDescription: '' } }),
      usage: { input_tokens: 10000, output_tokens: 500 },
    })
    await processNext(pool, { vision: { settings, send }, research })
    await drain()
    const { workflow } = await get(12)
    expect(workflow.review.model).toBe('WH-1000XM5')
    expect(workflow.research).toEqual([])
    expect(workflow.review.askingCents).toBeNull()
    expect(workflow.review.parcel.weightOz).toBe(0)
    expect(workflow.review.agentDescription).not.toContain('sample')
  })

  it('keeps a product series out of exact-model research and separates pictured items from promises', async () => {
    const files = [camera, lamp, second, headphones]
    const manifest = { ...capture(15, files), notes: '', openai: true }
    expect((await enabled.inject({ ...post(15, files), payload: manifest })).statusCode).toBe(201)
    for (const file of files) expect((await enabled.inject(put(15, file))).statusCode).toBe(204)
    const uncertain = {
      ...mixer, model: 'Example Series Stand Mixer', confidence: 'high',
      question: 'Has it been tested? Please provide the model number.',
      draft: {
        ...mixer.draft, description: 'Metallic finish. Includes the pictured bowl.',
        agentDescription: 'Confirm operation. Ask for the model or serial number.',
      },
    }
    const send = vi.fn<Transport>(async (url) => url.endsWith('/input_tokens') ? counted() : Response.json({
      ...responseFor(uncertain), usage: { input_tokens: 11000, output_tokens: 400 },
    }))
    const lookup = vi.fn(research)
    const adapters = { vision: { settings, send }, research: lookup }
    for (let stage = 0; stage < 3; stage++) await processNext(pool, adapters)
    expect(send).toHaveBeenCalledTimes(2)
    expect(lookup).not.toHaveBeenCalled()
    const item = await get(15)
    expect(item).toMatchObject({
      phase: 'needs-info', status: 'draft', workflow: {
        approval: null, analysis: { model: '', confidence: 'low', question: uncertain.question },
        review: { title: mixer.draft.title, model: '', askingCents: null, defects: mixer.draft.defects,
          description: 'Metallic finish.', agentDescription: 'Confirm operation.' },
      },
    })
  })

  it('rejects retired pricing requests and skips both providers for legacy queued research', async () => {
    const request = reviewed(16, camera)
    const old = { ...request, payload: { ...request.payload, webPricing: true } }
    expect((await app.inject({ ...old, payload: { ...old.payload, openai: false } })).statusCode).toBe(400)
    expect((await enabled.inject(old)).statusCode).toBe(400)
    await uploadReviewed(16, camera)
    const send = vi.fn<Transport>().mockResolvedValueOnce(counted()).mockResolvedValueOnce(analyzed())
    const comps = vi.fn()
    const adapters = { research, vision: { settings, send }, comps }
    await processNext(pool, adapters)
    await pool.query("UPDATE items SET workflow=jsonb_set(workflow,'{webPricing}','true') WHERE sku=$1", [sku(16)])
    await processNext(pool, adapters)
    await processNext(pool, adapters)
    expect(send).toHaveBeenCalledTimes(2)
    for (const [, init] of send.mock.calls) expect(JSON.parse(String(init.body))).not.toHaveProperty('tools')
    expect(comps).not.toHaveBeenCalled()
    expect(await get(16)).toMatchObject({ workflow: { research: [], review: { askingCents: null } } })
  })
  const configured = buildApp(pool, undefined, undefined, true, true)
  app.addHook('onClose', async () => { await configured.close() })
  it('requires current pricing consent and prices a reviewed capture once without web search', async () => {
    expect((await configured.inject('/api/listings')).json().comps).toBe(true)
    const request = reviewed(18, camera)
    const selected = { ...request, payload: { ...request.payload, compsPricing: true } }
    expect((await enabled.inject(selected)).statusCode).toBe(409)
    for (const patch of [{ webPricing: true }, { openai: false }]) {
      expect((await configured.inject({ ...selected, payload: { ...selected.payload, ...patch } })).statusCode).toBe(400)
    }
    expect((await configured.inject(selected)).statusCode).toBe(201)
    expect((await configured.inject(selected)).statusCode).toBe(200)
    expect((await configured.inject(request)).statusCode).toBe(409)
    expect((await configured.inject(put(18, camera))).statusCode).toBe(204)
    const send = vi.fn<Transport>().mockResolvedValueOnce(counted()).mockResolvedValueOnce(analyzed())
    const items = [100,110,122.49,130,140,800].map((price, i) => ({
      title: 'KitchenAid Stand Mixer', item_id: '10000000000' + i, url: 'https://www.ebay.com/itm/10000000000' + i,
      last_sold: '2026-12-21T01:00:00Z', price, condition: 'used', ai: { kind: 'item', junk: false },
    }))
    const comps = vi.fn(async () => Response.json({ ok: true, source: 'ebay', site: 'US', items }))
    const rating = () => Response.json(responseText('{"sale_0":"strong"}'))
    send.mockResolvedValueOnce(counted()).mockResolvedValueOnce(rating())
    const adapters = { research, vision: { settings: { ...settings, limitCents: 25 }, send }, comps,
      scoreSales: true, today: '2026-12-31' }
    for (let stage = 0; stage < 3; stage++) expect(await processNext(pool, adapters)).toBe(true)
    expect(comps).toHaveBeenCalledExactlyOnceWith('KitchenAid Stand mixer')
    expect(send).toHaveBeenCalledTimes(4)
    const item = await get(18)
    expect(item.workflow).toMatchObject({
      compsPricing: true, approval: null, review: { askingCents: 12000, minimumCents: null },
      marketSearch: { provider: 'compsapi', searches: 1, returned: 6, status: 'complete', cached: false },
    })
    expect(item.workflow.research).toHaveLength(6)
    expect(item.workflow.visionRuns).toHaveLength(2)
    expect(item.workflow.visionRuns?.[1]).toMatchObject({ purpose: 'scoring', outcome: 'completed', costCents: 1 })
    expect(item.workflow.costCents).toBe(2)
    expect(JSON.parse(String(send.mock.calls[3][1].body)).text.format.name).toBe('sale_relevance')
    expect(item.workflow.research[0]).toMatchObject({ match: 'Similar', rating: { score: 70, method: 'OpenAI' } })
    expect(pricing(item.workflow.research)?.median).toBe(12249)
    expect(item.askingCents).toBe(12000)
    expect(item.workflow).not.toHaveProperty('webPricing')
    expect(JSON.stringify(item.workflow.review)).not.toContain('ebay.com')
    const review = { ...item.workflow.review, category: 'Camera', askingCents: 5000 }
    expect((await configured.inject(edit(18, item.revision, 'save', { review }))).statusCode).toBe(204)
    expect((await get(18)).workflow.research).toEqual([])

    const repeat = reviewed(19, lamp)
    expect((await configured.inject({ ...repeat, payload: { ...repeat.payload, compsPricing: true } })).statusCode).toBe(201)
    expect((await configured.inject(put(19, lamp))).statusCode).toBe(204)
    send.mockResolvedValueOnce(counted()).mockResolvedValueOnce(analyzed())
      .mockResolvedValueOnce(counted()).mockResolvedValueOnce(rating())
    for (let stage = 0; stage < 3; stage++) expect(await processNext(pool, adapters)).toBe(true)
    expect(comps).toHaveBeenCalledTimes(1)
    expect(send).toHaveBeenCalledTimes(8)
    expect(JSON.parse(String(send.mock.calls[7][1].body)).text.format.name).toBe('sale_relevance')
    expect(await get(19)).toMatchObject({ workflow: {
      review: { askingCents: 12000, minimumCents: null },
      marketSearch: { cached: true, searches: 0, fetchedAt: item.workflow.marketSearch.fetchedAt },
    } })
  })

  it('uses cached alternatives after two sparse queries and restores only untouched legacy drafts offline', async () => {
    const today = '2026-12-31'
    const product = { brand: 'KitchenAid', category: 'Stand mixer', model: '', specs: ['5 QT'] }
    const items = ['KSM150PT', 'KSM150', 'KSM150PS', 'Other'].map((name, i) => ({
      title: 'KitchenAid ' + name + ' 5qt Stand Mixer', item_id: '30000000000' + i,
      url: 'https://www.ebay.com/itm/30000000000' + i, condition: 'used',
      price: [120, 157.49, 170, 260][i], last_sold: '2026-12-20T12:00:00Z', ai: { kind: 'item', junk: false },
    }))
    const response = (rows: typeof items) => Response.json({ ok: true, source: 'ebay', site: 'US', items: rows })
    const misleading = {
      ...items[0], title: 'KitchenAid KSM150PACS 5qt Stand Mixer Bowl', price: 23,
      item_id: '300000000099', url: 'https://www.ebay.com/itm/300000000099',
    }
    await compsSales(async () => response([...items, misleading]), product, today, pool)
    const request = reviewed(20, camera)
    expect((await configured.inject({ ...request, payload: { ...request.payload, compsPricing: true } })).statusCode).toBe(201)
    expect((await configured.inject(put(20, camera))).statusCode).toBe(204)
    const send = vi.fn<Transport>().mockResolvedValueOnce(counted()).mockResolvedValueOnce(Response.json({
      ...responseFor({ ...mixer, model: 'KSM150PACS', confidence: 'high', question: '',
        evidence: [{ photo: 1, detail: 'Model KSM150PACS 5 QT 325 W' }] }),
      usage: { input_tokens: 10000, output_tokens: 500 },
    }))
    const comps = vi.fn<SoldLookup>(async () => response([]))
    const adapters = { research, vision: { settings, send }, comps, today }
    for (let i = 0; i < 3; i++) expect(await processNext(pool, adapters)).toBe(true)
    expect(comps.mock.calls).toEqual([['KitchenAid KSM150PACS'], ['KitchenAid KSM150']])
    expect(send).toHaveBeenCalledTimes(2)
    const item = await get(20)
    expect(item).toMatchObject({ askingCents: 15500, workflow: {
      marketSearch: { cached: false, searches: 2, cachedPages: 1, returned: 5 },
      review: { askingCents: 15500, model: 'KSM150PACS' },
      research: [{ match: 'Family' }, { match: 'Family' }, { match: 'Family' }, { match: 'Similar' }],
    } })
    const old = { ...item.workflow, review: { ...item.workflow.review, askingCents: null },
      marketSearch: { provider: 'compsapi', status: 'complete', returned: 0, searches: 1, costCents: null }, research: [] }
    await pool.query(`UPDATE items SET workflow=$2, asking_cents=NULL WHERE sku=$1`, [sku(20), old])
    await pool.query(`INSERT INTO items(sku,title,revision,phase,workflow)
      VALUES ($1,'Edited',5,'ready',$2), ($3,'Approved',4,'approved',$2)`, [sku(21), old, sku(22)])
    const missing = { ...old, research: [{ ...item.workflow.research[0], price: 9900 }] }
    await pool.query(`INSERT INTO items(sku,title,revision,phase,workflow)
      VALUES ($1,'Stale',4,'ready',$2), ($3,'Sparse',4,'ready',$4)`, [
      sku(23), missing, sku(24), { ...old, research: item.workflow.research.slice(0, 2) },
    ])
    await recoverCachedPrices(pool, today)
    await recoverCachedPrices(pool, today)
    expect(await get(20)).toMatchObject({ revision: 5, askingCents: 15500, workflow: {
      research: item.workflow.research, review: item.workflow.review, marketSearch: { cachedPages: 3, searches: 1 },
    } })
    for (const n of [21, 22]) expect(await get(n)).toMatchObject({ askingCents: null, workflow: old })
    expect(await get(23)).toMatchObject({ revision: 4, askingCents: null, workflow: missing })
    expect(await get(24)).toMatchObject({ revision: 5, askingCents: 15500, workflow: { research: item.workflow.research } })

    // A majority of bowls made the old estimator discard the complete mixers.
    const bowls = Array.from({ length: 8 }, (_, i) => ({
      ...item.workflow.research[0], source: misleading.title, price: 2300, url: 'https://www.ebay.com/itm/40000000000' + i,
    }))
    const contaminated = { ...item.workflow, research: [...bowls, ...item.workflow.research],
      review: { ...item.workflow.review, askingCents: 2300 } }
    expect(pricing(contaminated.research)?.recommended).toBe(2300)
    const unsupported = { ...contaminated, analysis: { ...contaminated.analysis, brand: 'OtherBrand' }, research: bowls }
    for (const [n, revision, price, work] of [
      [25, 4, 2300, contaminated], [26, 5, 2300, contaminated], [27, 4, 2300, unsupported],
      [28, 4, 9900, { ...contaminated, review: { ...contaminated.review, askingCents: 9900 } }],
      [29, 4, 2300, { ...contaminated, research: bowls }],
    ] as const) {
      await pool.query(`INSERT INTO items(sku,title,revision,phase,workflow,asking_cents)
        VALUES ($1,'Mixer',$2,'ready',$3,$4)`, [sku(n), revision, work, price])
    }
    await recoverCachedPrices(pool, today)
    await recoverCachedPrices(pool, today)
    for (const n of [25,29]) {
      expect(await get(n)).toMatchObject({ revision: 5, askingCents: 15500, workflow: {
        research: item.workflow.research, review: item.workflow.review, marketSearch: { searches: 2 },
      } })
    }
    expect(await get(26)).toMatchObject({ revision: 5, askingCents: 2300, workflow: contaminated })
    expect(await get(27)).toMatchObject({ revision: 5, askingCents: null, workflow: { review: { askingCents: null }, research: [] } })
    expect(await get(28)).toMatchObject({ revision: 4, askingCents: 9900 })
    await pool.query('DELETE FROM items WHERE sku=ANY($1)', [[20,21,22,23,24,25,26,27,28,29].map(sku)])
    expect(comps).toHaveBeenCalledTimes(2)
  })

  it('rechecks unscored automatic prices across categories and leaves scored drafts alone', async () => {
    const research = [1, 2, 3].map(i => ({
      source: 'Acme PX123 Projector Remote', match: 'Exact', kind: 'Sold', price: 2000,
      url: 'https://www.ebay.com/itm/90000000000' + i, shipping: null, condition: 'Used', date: '2026-12-25',
    }))
    const legacy = { photos: [], notes: '', costCents: 0, research, attempts: 1, approval: null, openai: true, compsPricing: true,
      analysis: { category: 'Projector', model: 'PX123', brand: 'Acme', confidence: 'high', question: '', multiple: false },
      marketSearch: { provider: 'compsapi', status: 'complete', searches: 1, costCents: null },
      review: { ...initialReview(), askingCents: 2000 },
    }
    const rated = { ...legacy, research: research.map(row => ({ ...row, rating: { method: 'Rules', score: 95 } })) }
    await pool.query(`INSERT INTO items(sku,title,revision,phase,workflow,asking_cents)
      VALUES ($1,'Legacy',4,'ready',$2,2000),($3,'Rated',4,'ready',$4,2000)`, [sku(92), legacy, sku(93), rated])
    await recoverCachedPrices(pool, '2026-12-31')
    expect(await get(92)).toMatchObject({ revision: 5, askingCents: null, workflow: { research: [] } })
    expect(await get(93)).toMatchObject({ revision: 4, askingCents: 2000, workflow: rated })
  })

  it('keeps an editable draft on a CompsAPI outage without retrying or using OpenAI pricing', async () => {
    const request = reviewed(17, lamp)
    expect((await configured.inject({ ...request, payload: { ...request.payload, compsPricing: true } })).statusCode).toBe(201)
    expect((await configured.inject(put(17, lamp))).statusCode).toBe(204)
    const send = vi.fn<Transport>().mockResolvedValueOnce(counted()).mockResolvedValueOnce(Response.json({
      ...responseFor({ ...mixer, brand: 'Other', evidence: [{ photo: 1, detail: 'Brand visible.' }] }),
      usage: { input_tokens: 10000, output_tokens: 500 },
    }))
    const comps = vi.fn<SoldLookup>(async () => new Response(null, { status: 429 }))
    const adapters = { research, vision: { settings, send }, comps, today: '2026-12-31' }
    for (let stage = 0; stage < 3; stage++) expect(await processNext(pool, adapters)).toBe(true)
    expect(send).toHaveBeenCalledTimes(2)
    expect(comps).toHaveBeenCalledExactlyOnceWith('Other Stand mixer')
    const item = await get(17)
    expect(item).toMatchObject({
      phase: 'needs-info', workflow: { attempts: 1, research: [], review: { askingCents: null },
        marketSearch: { status: 'unavailable', searches: 1, costCents: null } },
    })
    const review = { ...item.workflow.review, askingCents: 15000 }
    expect((await enabled.inject(edit(17, item.revision, 'save', { review }))).statusCode).toBe(204)
    expect((await get(17)).workflow.review.askingCents).toBe(15000)
  })

  it('supplements qualified family sales from a cached category page without paying for a wider search', async () => {
    const today = '2026-12-31'
    const product = { brand: 'Sample', category: 'Stand mixer', model: 'SM150XX', specs: ['5 QT'] }
    const page = (names: string[]) => Response.json({ ok: true, source: 'ebay', site: 'US', items: names.map(name => ({
      title: 'Sample ' + name + ' 5qt Stand Mixer', condition: 'used', ai: { kind: 'item', junk: false },
      item_id: '40000000000' + name.at(-1), url: 'https://www.ebay.com/itm/40000000000' + name.at(-1),
      price: 150, last_sold: today + 'T00:00:00Z',
    })) })
    const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(page([])).mockResolvedValueOnce(page(['SM150A1','SM150B2','SM150C3']))
    const score = () => saleScorer(async (_, titles) => titles.map(() => 'comparable' as const), product, undefined)
    const initial = await compsSales(lookup, product, today, pool, score())
    expect(initial.research).toHaveLength(3)
    await compsSales(async () => page(['SM150A1','SM150D4','Other5']), { ...product, model: '' }, today, pool)
    const result = await compsSales(lookup, product, today, pool, score())
    expect(lookup).toHaveBeenCalledTimes(2)
    expect(result.marketSearch).toMatchObject({ cachedPages: 3, searches: 0 })
    expect(result.research).toHaveLength(4)
    expect(result.research.every(r => r.match === 'Family' && r.rating?.score === 87)).toBe(true)
  })

  it('shares concurrent lookups, filters variants and sale ages on reuse, and refreshes after seven days', async () => {
    const base = { brand: 'TestCo', category: 'Stand Mixer', model: '', specs: ['5 qt'] }
    const items = ['Tilt-Head', 'Bowl Lift', 'Tilt-Head'].map((type, i) => ({
      title: 'TestCo 5qt ' + type + ' Stand Mixer', item_id: '20000000000' + i,
      url: 'https://www.ebay.com/itm/20000000000' + i + '?tracking=ignored', condition: 'Used',
      last_sold: (i === 2 ? '2026-10-03' : '2026-12-22') + 'T00:00:00Z', price: 150 + i,
      ai: { kind: 'item', junk: false }, ignored: 'unrelated provider field',
    }))
    const lookup = vi.fn<SoldLookup>(async () => Response.json({ ok: true, source: 'ebay', site: 'US', items }))
    const results = await Promise.all([base, { ...base, brand: 'TESTCO' }].map((product) =>
      compsSales(lookup, product, '2026-12-31', pool)))
    expect(lookup).toHaveBeenCalledTimes(1)
    expect(results.map((r) => r.marketSearch.searches).sort()).toEqual([0, 1])
    expect(results.map((r) => r.research.length)).toEqual([3, 3])
    const target = { ...base, specs: ['5 Quart', 'tilt head'] }
    const reuse = await compsSales(lookup, target, '2027-01-03', pool)
    expect(reuse.marketSearch).toMatchObject({ cached: true, searches: 0, returned: 3 })
    expect(reuse.research).toMatchObject([{ price: 15000 }])
    expect(pricing(reuse.research, 3)).toBeNull()
    const { rows } = await pool.query("SELECT query_key, page FROM comps_cache WHERE query_key LIKE '%testco %'")
    expect(rows).toHaveLength(1)
    expect(JSON.stringify(rows)).not.toMatch(/tracking|unrelated|No box|agentDescription|minimumCents/)
    await pool.query("UPDATE comps_cache SET fetched_at=clock_timestamp()-interval '7 days' WHERE query_key=$1", [rows[0].query_key])
    lookup.mockRejectedValueOnce(new Error('unavailable'))
    const failed = await compsSales(lookup, base, '2027-01-07', pool)
    expect(failed).toMatchObject({ research: [], marketSearch: { status: 'unavailable', searches: 1 } })
    const fresh = await compsSales(lookup, base, '2027-01-07', pool)
    expect(fresh.marketSearch).toMatchObject({ cached: false, searches: 1, status: 'complete' })
    expect(lookup).toHaveBeenCalledTimes(3)
    await compsSales(lookup, { ...base, model: 'ABC-11' }, '2027-01-07', pool)
    expect(lookup).toHaveBeenCalledTimes(4)
  })

  it('caches valid empty pages without caching malformed or unclassified responses', async () => {
    const product = { brand: 'TestCo', category: 'Camera', specs: [], model: 'XX-2' }
    const response = (items: unknown[]) => Response.json({ ok: true, source: 'ebay', site: 'US', items })
    const lookup = vi.fn<SoldLookup>().mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(response([{ ai: null }])).mockResolvedValueOnce(response([])).mockResolvedValueOnce(response([]))
    for (const status of ['unavailable', 'unavailable', 'complete', 'complete']) {
      const result = await compsSales(lookup, product, '2026-12-31', pool)
      expect(result.marketSearch.status).toBe(status)
      expect(result.research).toEqual([])
    }
    expect(lookup.mock.calls).toEqual([['TestCo XX-2'], ['TestCo XX-2'], ['TestCo XX-2'], ['TestCo Camera']])
  })

  it('recovers expired claims without duplicate inference or overwriting a newer seller revision', async () => {
    await uploadReviewed(10, lamp)
    let recovered = false
    let edited = 0
    const send = vi.fn<Transport>(async (url) => {
      if (url.endsWith('/input_tokens')) return counted()
      await pool.query(`UPDATE items SET workflow=jsonb_set(workflow,'{claim,until}',to_jsonb('2000-01-01'::text))
        WHERE sku=$1`, [sku(10)])
      recovered = await processNext(pool)
      const { workflow } = await get(10)
      edited = (await app.inject(edit(10,2,'save',{ review: { ...workflow.review, title: 'Seller correction' } }))).statusCode
      return analyzed()
    })
    expect(await processNext(pool, { vision: { settings, send }, research })).toBe(false)
    expect(recovered).toBe(true)
    expect(edited).toBe(204)
    expect(send).toHaveBeenCalledTimes(2)
    expect(await get(10)).toMatchObject({
      revision: 3, title: 'Seller correction', workflow: { analysis: null, visionRuns: [{ outcome: 'expired', heldCents: 1 }] },
    })
  })

  it('retains an uncertain charge across a retry and stops before another provider request', async () => {
    await uploadReviewed(11, lamp)
    const send = vi.fn<Transport>(async (url) => {
      if (url.endsWith('/input_tokens')) return counted()
      throw new Error('Lost response')
    })
    const adapters = { vision: { settings, send }, research }
    await processNext(pool, adapters)
    expect((await enabled.inject(edit(11, 2, 'retry'))).statusCode).toBe(204)
    await processNext(pool, adapters)
    expect(send).toHaveBeenCalledTimes(2)
    expect(await get(11)).toMatchObject({
      phase: 'failed', revision: 4, workflow: { attempts: 2, costCents: 0, analysis: null,
        visionRuns: [{ outcome: 'provider', heldCents: 1 }, { outcome: 'budget', heldCents: 0 }],
      },
    })
    expect((await enabled.inject(edit(11, 4, 'retry'))).statusCode).toBe(409)
    expect((await get(11)).revision).toBe(4)
  })

  it('caps automatic work and leaves failures editable with no fabricated market data', async () => {
    await upload(4, headphones)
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
