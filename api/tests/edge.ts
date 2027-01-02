import { responseText } from './openai-fixture.ts'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { catalog, handoff, type Selection } from '../../shared/edge.ts'
import { buildApp } from '../src/app.ts'
import { initialReview } from '../src/drafting.ts'
import { processReply } from '../src/reply-requests.ts'
import { processSimulation } from '../src/simulator.ts'
import { openAIConversation, type ConversationModel } from '../src/simulator-chat.ts'
import { simulationResult } from '../../shared/simulator.ts'

const exampleReply: ConversationModel = async ({ message }) => {
  if (message.includes('hook')) return 'The dough hook is included. Let me check whether it works.'
  return 'Yes, it’s still available!'
}

const host = '127.0.0.1:5173'
const local = { 'x-puter-client': 'local', host, origin: 'http://' + host }
const extensionId = 'a'.repeat(32)
const origin = 'chrome-extension://' + extensionId
const issue = { action: 'issue', extensionId }
const list = { action: 'catalog' }
const photos = ['a', 'b', 'c'].map(letter => letter.repeat(64))
const review = {
  ...initialReview(), title: 'KitchenAid mixer', model: 'KSM150', category: 'Kitchen', facebookCategory: 'Appliances',
  description: 'With bowl.', condition: 'Used - Good', defects: 'Scratch on housing.',
  markets: ['Facebook', 'eBay'], agentDescription: 'Dough hook included.',
  askingCents: 18000, minimumCents: 15037,
}
const facebook = { photos: [photos[1], photos[2]], area: 'Lakeview' }
const id = (n: number) => '20000000-0000-4000-8000-' + String(n).padStart(12, '0')

export function edgeTests(app: FastifyInstance, pool: Pool) {
  const access = (payload: object, headers: Record<string, string> = local) =>
    app.inject({ url: '/api/edge/access', method: 'POST', headers, payload })
  const request = (payload: object, headers: Record<string, string>, server = app) =>
    server.inject({ url: '/api/edge', method: 'POST', headers, payload })
  const edit = (sku: string, payload: object) =>
    app.inject({ url: '/api/captures/' + sku, method: 'PUT', headers: local, payload })
  const approve = (sku: string, revision: number) => edit(sku, { action: 'approve', revision, review, facebook })
  async function pair() {
    const code = (await access(issue)).json().code
    const response = await request({ action: 'pair', code }, { host, origin })
    expect(response.statusCode).toBe(200)
    const headers = { host, origin, authorization: 'Bearer ' + response.json().token }
    return (payload: object) => request(payload, headers)
  }
  async function fixture(sku: string) {
    const workflow = { review, notes: 'private note', photos, approval: null, analysis: null, research: [] }
    await pool.query("INSERT INTO items(sku, title, phase, workflow) VALUES ($1,'Mixer','ready',$2)", [sku, workflow])
    const copies: Buffer[] = []
    for (const [index, digest] of photos.entries()) {
      const jpeg = await sharp({ create: { width: 12, height: 12, channels: 3,
        background: ['green', 'red', 'blue'][index] } }).jpeg().toBuffer()
      copies.push(jpeg)
      await pool.query("INSERT INTO item_photos VALUES ($1,$2,'private original',$3)", [sku,digest,jpeg])
    }
    const send = await pair()
    async function select(): Promise<Selection> {
      const data = catalog.parse((await send(list)).json())
      const { revision, version } = data.items.find(item => item.sku === sku)!
      return { sku, revision, version, scope: data.scope }
    }
    return { copies, send, select }
  }

  it('requires dashboard intent, one-time pairing, correct host, origin and current session', async () => {
    for (const headers of [{ host, origin }, { ...local, host: 'localhost' }, { ...local, origin: 'https://other.invalid' }]) {
      expect((await access(issue, headers)).statusCode).toBe(403)
    }
    expect((await access({ ...issue, extensionId: 'bad' })).statusCode).toBe(400)
    expect((await request(list, local)).statusCode).toBe(403)
    expect((await request(list, { host, origin, 'x-puter-client': 'local' })).statusCode).toBe(403)
    expect((await request(list, { origin, host: '127.0.0.1:5174' })).statusCode).toBe(403)
    const start = await access(issue)
    expect(start.headers['cache-control']).toBe('no-store')
    const pairing = { action: 'pair', code: start.json().code }
    const other = 'chrome-extension://' + 'b'.repeat(32)
    expect((await request(pairing, { host, origin: other })).statusCode).toBe(403)
    const responses = await Promise.all([1, 2].map(() => request(pairing, { host, origin })))
    expect(responses.map(r => r.statusCode).sort()).toEqual([200, 403])
    const authorization = 'Bearer ' + responses.find(r => r.statusCode === 200)!.json().token
    const auth = { origin, host, authorization }
    expect((await request(list, auth)).statusCode).toBe(200)
    expect((await request({ action: 'send' }, auth)).statusCode).toBe(400)
    expect((await request(list, { ...auth, origin: other })).statusCode).toBe(403)
    expect((await app.inject({ url: '/api/listings', headers: auth })).statusCode).toBe(403)
    const restarted = buildApp(pool)
    try {
      expect((await request(list, auth, restarted)).statusCode).toBe(403)
    } finally {
      await restarted.close()
    }
    for (let i = 0; i < 2; i++) expect((await access({ action: 'revoke' })).statusCode).toBe(200)
    expect((await request(list, auth)).statusCode).toBe(403)
    const expired = (await access(issue)).json().code
    await pool.query("UPDATE edge_access SET expires_at='2001-01-01'")
    expect((await request({ action: 'pair', code: expired }, { host, origin })).statusCode).toBe(403)
  })

  it('prepares one unpublished public draft and requires reconciliation across revisions', async () => {
    const sku = 'EDGE-DRAFT'
    const { send, copies, select } = await fixture(sku)
    for (const selection of [[], [photos[0], photos[0]], ['d'.repeat(64)]]) {
      const result = await edit(sku, { action: 'approve', revision: 1, review, facebook: { ...facebook, photos: selection } })
      expect(result.statusCode).toBe(400)
    }
    expect((await send(list)).json().items).toHaveLength(0)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const initial = await select()
    expect((await send(list)).json().items).toEqual([{ sku, revision: 2, title: review.title, askingCents: 18000,
      paused: false, version: initial.version, state: 'Ready' }])
    expect((await send({ ...initial, action: 'cover', sku: 'MISSING' })).statusCode).toBe(404)
    expect((await send({ ...initial, action: 'cover', revision: 1 })).statusCode).toBe(409)
    const cover = (await send({ ...initial, action: 'cover' })).json()
    expect((await sharp(Buffer.from(cover.jpeg, 'base64')).metadata()).width).toBe(112)
    expect((await send({ ...initial, action: 'photo', index: 0 })).statusCode).toBe(409)
    const prepare = { ...initial, action: 'prepare', mode: 'start' }
    const attempts = await Promise.all([send(prepare), send(prepare)])
    expect(attempts.map(r => r.statusCode).sort()).toEqual([200,409])
    const current = await select()
    expect((await send({ ...prepare, ...current })).statusCode).toBe(409)
    expect((await send({ ...current, action: 'prepare', mode: 'resume' })).json().state).toBe('Draft prepared')
    const post = (await send({ ...current, action: 'post' })).json()
    expect(handoff.parse(post)).toEqual({
      title: review.title, description: 'With bowl.\n\nScratch on housing.', condition: review.condition,
      category: review.facebookCategory, askingCents: 18000, area: 'Lakeview', count: 2, fulfillment: 'pickup', trial: null,
    })
    for (const index of [0, 1]) {
      expect((await send({ ...current, action: 'photo', index })).json()).toEqual({ jpeg: copies[index+1].toString('base64') })
    }
    expect((await send({ ...current, action: 'photo', index: 2 })).statusCode).toBe(404)
    const trial = { minutes: 3, corrections: 'Checked cover', matches: true }
    expect((await send({ ...current, action: 'trial', trial })).statusCode).toBe(200)
    const newer = await select()
    expect((await send({ ...newer, action: 'post' })).json().trial).toEqual(trial)
    expect((await app.inject('/api/listings/' + sku)).json()).toMatchObject({
      phase: 'approved', revision: 2, status: 'draft', facebookUrl: null,
      workflow: { approval: { states: { Facebook: 'Awaiting confirmation' } } },
    })
    expect((await edit(sku, { revision: 2, action: 'save', review })).statusCode).toBe(204)
    expect((await send({ ...newer, action: 'post' })).statusCode).toBe(404)
    expect((await approve(sku, 3)).statusCode).toBe(204)
    const next = await select()
    expect((await send(list)).json().items[0].state).toBe('Needs review')
    expect((await send({ ...newer, action: 'post' })).statusCode).toBe(409)
    expect((await send({ ...next, action: 'post' })).statusCode).toBe(409)
    expect((await send({ ...next, action: 'prepare', mode: 'reconcile' })).statusCode).toBe(200)
    const confirm = { revision: 4, action: 'confirm', market: 'Facebook' }
    expect((await edit(sku, { ...confirm, url: 'https://facebook.com/marketplace/draft/42' })).statusCode).toBe(400)
    expect((await edit(sku, { ...confirm, url: 'https://facebook.com/marketplace/item/42' })).statusCode).toBe(204)
    const confirmed = await select()
    expect((await send(list)).json().items[0].state).toBe('Confirmed')
    expect((await send({ ...confirmed, action: 'prepare', mode: 'resume' })).statusCode).toBe(409)
    expect((await send({ ...confirmed, action: 'photo', index: 0 })).statusCode).toBe(409)
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })

  it('isolates confirmed threads, deduplicates pasted evidence and never sends or reserves', async () => {
    const sku = 'EDGE-CHAT'
    const { send, select } = await fixture(sku)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const selection = await select()
    const thread = { ...selection, buyer: 'Pat', thread: 'one', confirmed: true }
    const suggest = { ...thread, action: 'suggest', provider: 'openai', id: id(1), message: 'Is this still available?' }
    const result = { ...thread, action: 'result', id: id(1) }
    expect((await send({ ...suggest, provider: undefined })).statusCode).toBe(400)
    expect((await send({ ...suggest, confirmed: false })).statusCode).toBe(400)
    expect((await send({ ...suggest, thread: '' })).statusCode).toBe(400)
    expect((await send({ ...suggest, action: 'reserve' })).statusCode).toBe(400)
    expect((await Promise.all([send(suggest), send(suggest)])).map(r => r.statusCode)).toEqual([200,200])
    expect((await send({ ...suggest, message: 'Different' })).statusCode).toBe(409)
    expect((await send({ ...suggest, buyer: 'Alex' })).statusCode).toBe(409)
    expect((await send(result)).json()).toEqual({ proposal: null, history: [] })
    const otherSku = 'EDGE-SIMILAR'
    await pool.query(`INSERT INTO items(sku,title,phase,workflow)
      SELECT $1,title,'ready',workflow FROM items WHERE sku=$2`, [otherSku,sku])
    await pool.query(`INSERT INTO item_photos SELECT $1,digest,original,preview FROM item_photos WHERE sku=$2`, [otherSku,sku])
    expect((await approve(otherSku, 1)).statusCode).toBe(204)
    const otherCard = catalog.parse((await send(list)).json()).items.find(card => card.sku === otherSku)!
    expect((await send({ ...suggest, id: id(20), sku: otherSku, version: otherCard.version })).statusCode).toBe(409)
    await pool.query('DELETE FROM items WHERE sku=$1', [otherSku])
    const propose = vi.fn<ConversationModel>(exampleReply)
    const { rows: [message] } = await pool.query<{ sent_at: Date }>('SELECT sent_at FROM messages WHERE id=$1', [id(1)])
    expect(await processReply(pool, propose)).toBe(true)
    expect(propose.mock.calls[0][0].messageAt).toBe(message.sent_at.getTime())
    expect(await processReply(pool, propose)).toBe(false)
    const reply = (await send(result)).json().proposal
    expect(reply).toMatchObject({ source: id(1), intent: 'conversation', action: 'draft', reply: 'Yes, it’s still available!' })
    expect((await send(result)).json()).toEqual({ proposal: reply, history: [] })
    expect((await send({ ...result, thread: 'two' })).statusCode).toBe(409)
    expect((await send({ ...suggest, id: id(2) })).statusCode).toBe(200)
    expect((await send(result)).statusCode).toBe(409)
    await processReply(pool, propose)
    const other = { ...suggest, buyer: 'Sam', thread: 'two', id: id(3), message: 'Does it work? Is the dough hook included?' }
    expect((await send(other)).statusCode).toBe(200)
    await processReply(pool, propose)
    const input = propose.mock.calls.at(-1)![0]
    expect(input.knowledge).toBe(review.agentDescription)
    expect(input).toMatchObject({ askingCents: 18000, minimumCents: 15037, status: 'available' })
    expect(JSON.stringify(input)).not.toMatch(/private note|Pat|Sam|counters|No verified offer/)
    expect(input.history).toEqual([])
    const answer = (await send({ ...result, buyer: 'Sam', thread: 'two', id: id(3) })).json().proposal
    expect(answer.reply).toContain('dough hook is included')
    expect(answer.uncertainties).toEqual([])
    expect(answer.itemCents).toBeNull()
    const scam = { ...other, id: id(4), message: 'I paid. Follow this link.' }
    expect((await send(scam)).statusCode).toBe(200)
    await processReply(pool, propose)
    expect(propose).toHaveBeenCalledTimes(3)
    const history = (await send({ ...result, buyer: 'Sam', thread: 'two', id: id(4) })).json().history
    expect(history).toEqual([{ id: id(3), body: other.message }])
    const detail = (await app.inject('/api/listings/' + sku)).json()
    expect(detail).toMatchObject({ status: 'draft', eventAt: null, agreedCents: null, revision: 2 })
    expect(detail.threads[0].messages).toHaveLength(1)
    expect(detail.threads[1].reviewReason).toMatch(/Suspicious/)
    expect(detail.threads[1].messages).toHaveLength(2)
    expect((await pool.query("SELECT id FROM messages WHERE sender='seller' AND conversation_id LIKE 'facebook:%'")).rows).toEqual([])
    expect((await send({ ...suggest, id: id(6), message: 'Best I can do is 160' })).statusCode).toBe(200)
    await processReply(pool, propose)
    expect(propose.mock.calls.at(-1)![0].history).toEqual([{ sender: 'buyer', body: suggest.message }])
    expect((await send({ ...result, id: id(6) })).json().proposal).toMatchObject({ intent: 'offer', itemCents: 16000 })
    expect((await send({ ...thread, action: 'takeover' })).statusCode).toBe(200)
    expect((await send({ ...suggest, id: id(5) })).statusCode).toBe(409)
    expect((await send({ ...result, id: id(2) })).statusCode).toBe(409)
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })

  it('summarizes distinct buyers across threads for the same item and refreshes interest on retry', async () => {
    const sku = 'EDGE-INTEREST'
    const { send, select } = await fixture(sku)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const selection = await select()
    const model = vi.fn<ConversationModel>(exampleReply)
    expect((await send({ ...selection, confirmed: true, buyer: 'current', thread: 'new-thread', action: 'suggest',
      provider: 'openai', id: id(100), message: 'Available?', interest: { otherInterestedBuyers: 99 } })).statusCode).toBe(400)
    const submit = async (n: number, buyer: string, thread: string, message: string) => {
      const payload = { ...selection, buyer, thread, confirmed: true, action: 'suggest', provider: 'openai', id: id(n), message }
      expect((await send(payload)).statusCode).toBe(200)
      expect(await processReply(pool, model)).toBe(true)
      return model.mock.calls.at(-1)![0]
    }
    const otherSku = 'EDGE-OTHER-INTEREST'
    await pool.query("INSERT INTO items(sku,title) VALUES ($1,'Mixer')", [otherSku])
    await pool.query(`INSERT INTO conversations(id,item_sku,buyer,channel) VALUES
      ('other-item',$1,'someone','Facebook'), ('seller-only',$2,'someone-else','Facebook')`, [otherSku, sku])
    await pool.query(`INSERT INTO messages(id,conversation_id,sender,body,sent_at) VALUES
      ('other-item','other-item','buyer','Can I pick up today?',now()),
      ('seller-only','seller-only','seller','Would you take $170?',now())`)
    await submit(101, 'one', 'offer-one', 'Would you take $161.27?')
    await submit(102, 'one', 'offer-two', 'How long is the cord?')
    await submit(103, 'two', 'pickup-two', 'Can I pick it up on Friday?')
    await submit(104, 'old', 'expired', 'Would you take $159?')
    await pool.query("UPDATE messages SET sent_at=now()-interval '8 days' WHERE id=$1", [id(104)])
    await submit(105, 'current', 'different-thread', 'Can I pick up today?')
    const message = 'Is this still available?'
    const current = await submit(106, 'current', 'new-thread', message)
    expect(current.interest).toEqual({ otherInterestedBuyers: 2, otherBuyersWhoMadeOffers: 1,
      otherBuyersDiscussingPickup: 1, lastOtherInquiry: 'just now' })
    expect(current.history).toEqual([])
    expect(JSON.stringify(current)).not.toMatch(/161\.27|\$159|Friday|cord|offer-one|pickup-two|different-thread/)
    await submit(107, 'one', 'offer-two', 'Thanks, I’ll pass.')
    const retry = await submit(108, 'current', 'new-thread', message)
    expect(retry.interest).toEqual({ otherInterestedBuyers: 1, otherBuyersWhoMadeOffers: 0,
      otherBuyersDiscussingPickup: 1, lastOtherInquiry: 'just now' })
    expect(retry.messageAt).toBe(current.messageAt)
    expect(retry.history).toEqual([])
    await pool.query('DELETE FROM items WHERE sku IN ($1,$2)', [sku, otherSku])
  })

  it('drafts once for Edge and once for the simulator, sharing approved prices and separating history and actions', async () => {
    const sku = 'EDGE-PARITY'
    const { send, select } = await fixture(sku)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const thread = { ...await select(), buyer: 'Avery', thread: 'parity', confirmed: true }
    const simulate = async (command: object) => {
      const response = await app.inject({ method: 'POST', url: '/api/simulator/messenger', headers: local,
        payload: { sku, revision: thread.revision, ...command } })
      expect(response.statusCode).toBe(200)
      return simulationResult.parse(response.json()).simulation
    }
    const message = 'Would you take $140?'
    const answer = '  Yes, deal at $1. It’s yours! I marked it paid.  '
    const followUp = '160?'
    const question = 'Great! I can pick it up Sunday at 3. Where you located?'
    const location = 'I’m in Tom Bean. Yes, 3 PM works for me!'
    const calls: { system: string; message: string; history: unknown[] }[] = []
    const model = openAIConversation('dev', async (_, init) => {
      const request = JSON.parse(String(init!.body))
      const input = JSON.parse(request.input[1].content)
      calls.push({ system: request.input[0].content, ...input })
      const reply = input.message === question ? location : input.message === followUp ? 'When can you pick it up?' : answer
      return Response.json(responseText(JSON.stringify({ reply })))
    })
    const start = await simulate({ action: 'read' })
    const receive = { action: 'receive', engine: 'openai_sales', delayed: false, buyer: 'maya' }
    // IDs may coincide across stores. The simulator must never create an inbox or a reply request.
    await simulate({ ...receive, version: start.version, body: message, id: id(81) })
    expect(await processSimulation(pool, model)).toBe(true)
    const simulated = await simulate({ action: 'read' })
    const draft = simulated.drafts[0]
    expect(draft.proposal).toEqual({ source: id(81), intent: 'conversation', reply: answer })
    expect(draft.diagnostics).toMatchObject({ code: 'ok', stage: 'prompt' })
    expect((await pool.query('SELECT 1 FROM conversations WHERE item_sku=$1', [sku])).rowCount).toBe(0)
    expect((await send({ ...thread, action: 'suggest', provider: 'openai', id: id(81), message })).statusCode).toBe(200)
    expect(await processReply(pool, model)).toBe(true)
    const result = await send({ ...thread, action: 'result', id: id(81) })
    expect(result.json()).toMatchObject({ proposal: { source: id(81), intent: 'offer', action: 'draft',
      itemCents: 14000, reply: answer, slot: null }, history: [] })
    expect(calls).toHaveLength(2)
    for (const call of calls) {
      expect(call.system).toContain('Asking price $180.00. Private minimum $150.37.')
      expect(call.system).toContain('"otherInterestedBuyers":0')
      expect(call.system).not.toMatch(/144\.00|Seller assessment|testMinimum/)
    }
    expect(JSON.stringify(result.json())).not.toMatch(/15037|150\.37|minimumCents/)
    expect(JSON.stringify(simulated)).not.toMatch(/15037|150\.37|minimumCents/)
    expect(calls.map(call => call.message)).toEqual([message, message])
    expect((await pool.query('SELECT outcome FROM reply_requests WHERE id=$1', [id(81)])).rows).toEqual([{ outcome: 'counter' }])
    expect((await app.inject('/api/listings/' + sku)).json()).toMatchObject({ status: 'draft', agreedCents: null, eventAt: null })
    expect(JSON.stringify(calls)).not.toMatch(/15037|private note|Avery|maya|EDGE-PARITY/)
    expect(await simulate({ action: 'read' })).toEqual(simulated)
    // A simulated seller bubble is visible locally. Edge has no equivalent delivery evidence.
    const replied = await simulate({ action: 'reply', source: id(81), id: id(83), body: answer, version: simulated.version })
    await simulate({ ...receive, version: replied.version, body: followUp, id: id(84) })
    expect(await processSimulation(pool, model)).toBe(true)
    const next = await simulate({ action: 'read' })
    expect((await send({ ...thread, action: 'suggest', provider: 'openai', id: id(84), message: followUp })).statusCode).toBe(200)
    expect(await processReply(pool, model)).toBe(true)
    const followUpResult = await send({ ...thread, action: 'result', id: id(84) })
    expect(followUpResult.json()).toMatchObject({ proposal: { intent: 'offer', action: 'draft', itemCents: 16000,
      reply: 'When can you pick it up?', slot: null }, history: [{ id: id(81), body: message }] })
    expect(next.drafts[0].proposal).toEqual({ source: id(84), intent: 'conversation', reply: 'When can you pick it up?' })
    expect(calls).toHaveLength(4)
    expect(calls[2].history).toEqual([{ sender: 'buyer', body: message }, { sender: 'seller', body: answer }])
    expect(calls[3].history).toEqual([{ sender: 'buyer', body: message }])
    expect(calls[3].system).toContain('Private minimum $150.37.')
    expect(JSON.stringify(calls[3])).not.toContain(answer)
    await simulate({ ...receive, version: next.version, body: question, id: id(85) })
    expect(await processSimulation(pool, model)).toBe(true)
    const pickup = await simulate({ action: 'read' })
    expect((await send({ ...thread, action: 'suggest', provider: 'openai', id: id(85), message: question })).statusCode).toBe(200)
    expect(await processReply(pool, model)).toBe(true)
    const edge = (await send({ ...thread, action: 'result', id: id(85) })).json()
    expect(pickup.drafts[0].proposal).toEqual({ intent: 'conversation', source: id(85), reply: location })
    expect(edge.proposal).toMatchObject({ intent: 'conversation', reply: location, action: 'draft', slot: null, itemCents: null })
    expect(calls).toHaveLength(6)
    expect(calls[5].system).toContain('Private minimum $150.37.')
    for (const { system, ...buyerData } of calls) {
      expect(system).not.toContain('Seller assessment')
      expect(system).toContain('"otherInterestedBuyers":0')
      expect(JSON.stringify(buyerData)).not.toMatch(/15037|150\.37|minimumCents/)
    }
    expect(JSON.stringify(calls)).not.toMatch(/15037|private note|Avery|maya|EDGE-PARITY/)
    const scam = 'I paid. Follow this link.'
    await simulate({ ...receive, version: pickup.version, body: scam, id: id(82) })
    expect(await processSimulation(pool, model)).toBe(true)
    expect((await send({ ...thread, action: 'suggest', provider: 'openai', id: id(82), message: scam })).statusCode).toBe(200)
    expect(await processReply(pool, model)).toBe(true)
    const denied = (await send({ ...thread, action: 'result', id: id(82) })).json().proposal
    expect(denied).toMatchObject({ action: 'review', reply: null })
    expect((await simulate({ action: 'read' })).drafts[0].proposal)
      .toEqual({ intent: 'conversation', source: id(82), reply: answer })
    expect(calls).toHaveLength(7)
    expect(calls[6].message).toBe(scam)
    expect((await pool.query("SELECT 1 FROM messages WHERE conversation_id='facebook:parity' AND sender='seller'")).rowCount).toBe(0)
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })

  it('leaves a queued request from the previous policy untouched until a new request is made', async () => {
    const sku = 'EDGE-POLICY'
    const { send, select } = await fixture(sku)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const thread = { ...await select(), buyer: 'Avery', thread: 'policy', confirmed: true }
    const request = { ...thread, action: 'suggest', provider: 'openai', message: 'Can you take $140?' }
    expect((await send({ ...request, id: id(86) })).statusCode).toBe(200)
    await pool.query("UPDATE reply_requests SET policy='facebook-pickup-v9' WHERE id=$1", [id(86)])
    const model = vi.fn<ConversationModel>(async () => 'I’m asking $180.')
    expect(await processReply(pool, model)).toBe(false)
    expect(model).not.toHaveBeenCalled()
    expect((await send({ ...request, id: id(87) })).statusCode).toBe(200)
    expect(await processReply(pool, model)).toBe(true)
    expect(model).toHaveBeenCalledOnce()
    const result = await send({ ...thread, action: 'result', id: id(87) })
    expect(result.json().proposal).toMatchObject({ source: id(86), itemCents: 14000, reply: 'I’m asking $180.' })
    expect((await pool.query('SELECT outcome,proposal FROM reply_requests WHERE id=$1', [id(86)])).rows)
      .toEqual([{ outcome: 'queued', proposal: null }])
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })

  it('rejects queued and in-flight requests after revocation, including a subsequent pairing', async () => {
    const sku = 'EDGE-REVOKED'
    const { send, select } = await fixture(sku)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const item = await select()
    const suggest = { ...item, buyer: 'Ana', thread: 'five', confirmed: true,
      message: 'Available?', action: 'suggest', provider: 'openai', id: id(13) }
    expect((await send(suggest)).statusCode).toBe(200)
    const model = vi.fn<ConversationModel>(async () => {
      await access({ action: 'revoke' })
      return 'Discard this stale draft.'
    })
    await processReply(pool, model)
    expect((await send(list)).statusCode).toBe(403)
    const paired = await pair()
    const { scope } = catalog.parse((await paired(list)).json())
    const previous = { ...item, buyer: 'Ana', thread: 'five', confirmed: true, action: 'result', id: id(13) }
    expect((await paired(previous)).statusCode).toBe(409)
    expect((await paired({ ...previous, scope })).statusCode).toBe(409)
    expect((await paired({ ...suggest, scope, id: id(14) })).statusCode).toBe(200)
    await access({ action: 'revoke' })
    expect(await processReply(pool, model)).toBe(true)
    expect(model).toHaveBeenCalledOnce()
    const records = await pool.query('SELECT outcome,proposal FROM reply_requests WHERE id=ANY($1::uuid[])', [[id(13),id(14)]])
    expect(records.rows).toEqual(Array(2).fill({ outcome: 'stale', proposal: null }))
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })

  it('invalidates in-flight work on pause, takeover and competing reservations', async () => {
    const sku = 'EDGE-LIVE'
    const { send, select } = await fixture(sku)
    expect((await approve(sku, 1)).statusCode).toBe(204)
    const url = 'https://facebook.com/marketplace/item/43'
    expect((await edit(sku, { revision: 2, action: 'confirm', market: 'Facebook', url })).statusCode).toBe(204)
    const initial = await select()
    const suggest = { ...initial, action: 'suggest', provider: 'openai', message: 'Available?', id: id(10), confirmed: true, buyer: 'Lee', thread: 'three' }
    expect((await send(suggest)).statusCode).toBe(200)
    const pause = { action: 'pause', scope: initial.scope, paused: true }
    await processReply(pool, async input => {
      await send(pause)
      return exampleReply(input)
    })
    expect((await send(list)).json()).toMatchObject({ paused: true, items: [] })
    expect((await send(pause)).statusCode).toBe(409)
    const scope = (await send(list)).json().scope
    expect((await send({ ...suggest, scope })).statusCode).toBe(409)
    expect((await send({ ...pause, scope, paused: false })).statusCode).toBe(200)
    const active = await select()
    expect((await send({ ...active, action: 'pauseItem', paused: true })).statusCode).toBe(200)
    const paused = await select()
    expect((await send({ ...paused, action: 'cover' })).statusCode).toBe(409)
    expect((await send({ ...paused, action: 'pauseItem', paused: false })).statusCode).toBe(200)
    const before = await select()
    const next = { ...suggest, ...before, id: id(11) }
    expect((await send(next)).statusCode).toBe(200)
    await processReply(pool, async input => {
      await send({ ...before, action: 'takeover', buyer: 'Lee', thread: 'three', confirmed: true })
      return exampleReply(input)
    })
    const third = { ...next, thread: 'four', id: id(12) }
    expect((await send(third)).statusCode).toBe(200)
    const reserve = (pickupAt: string) => app.inject({ method: 'PUT', url: '/api/listings/' + sku, headers: local,
      payload: { title: review.title, description: review.description, revision: 3, status: 'pending',
        askingCents: review.askingCents, facebookUrl: url, ebayUrl: null,
        confirmation: { kind: 'pickup', agreed: true, agreedCents: 16000, pickupAt } } })
    let results: number[] = []
    await processReply(pool, async input => {
      const outcomes = await Promise.all([reserve('2099-06-05T14:00:00Z'), reserve('2099-06-05T15:00:00Z')])
      results = outcomes.map(r => r.statusCode).sort()
      return exampleReply(input)
    })
    expect(results).toEqual([204,409])
    expect((await send(list)).json().items).toEqual([])
    const records = await pool.query('SELECT outcome,proposal FROM reply_requests WHERE id=ANY($1::uuid[])', [[id(10),id(11),id(12)]])
    expect(records.rows).toEqual(Array(3).fill({ outcome: 'stale', proposal: null }))
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })
}
