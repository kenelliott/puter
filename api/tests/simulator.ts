import { responseText } from './openai-fixture.ts'
import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { simulationResult, simulatorCatalog, simulatorReplyLimit, type Product, type Simulation } from '../../shared/simulator.ts'
import { initialReview } from '../src/drafting.ts'
import { processSimulation } from '../src/simulator.ts'
import { rulesOnly } from '../src/sales.ts'
import { openAIConversation, type ConversationModel } from '../src/simulator-chat.ts'

const withReply = (word: ConversationModel['word']) => ({ interpret: rulesOnly, word })
const id = (n: number) => '45000000-0000-4000-8000-' + String(n).padStart(12, '0')
const headers = { host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173', 'x-puter-client': 'local' }

export function simulatorTests(app: FastifyInstance, pool: Pool) {
  const send = (payload: object, custom: Record<string, string> = headers) =>
    app.inject({ method: 'POST', url: '/api/simulator/messenger', payload, headers: custom })
  const read = async (sku: Product = 'mixer') =>
    simulationResult.parse((await send({ action: 'read', sku })).json()).simulation
  const action = async (state: Simulation, command: object) => {
    const response = await send({ sku: state.sku, version: state.version, ...command })
    expect(response.statusCode).toBe(200)
    return simulationResult.parse(response.json()).simulation
  }
  const incoming = (n: number, patch = {}) => ({
    action: 'receive', buyer: 'maya', body: 'Is this available?', engine: 'rules', delayed: false, id: id(n), ...patch,
  })

  it('lists only current approvals and never trusts client prices, facts or inventory identities', async () => {
    const sku = 'CAP-SIM-MIXER'
    const photos = ['e'.repeat(64), 'f'.repeat(64)]
    const review = { ...initialReview(), title: 'Stand mixer', model: 'MX-1', category: 'Kitchen',
      facebookCategory: 'Appliances', description: 'Public copy', agentDescription: 'Tested and working.',
      markets: ['Facebook'], askingCents: 24055, minimumCents: 19537 }
    const edit = (payload: object) => app.inject({ method: 'PUT', url: '/api/captures/' + sku, headers, payload })
    const catalog = async () => {
      const response = await send({ action: 'catalog' })
      expect(response.statusCode).toBe(200)
      expect(response.headers['cache-control']).toBe('no-store')
      return simulatorCatalog.parse(response.json()).items.find(item => item.sku === sku)
    }
    const selection = { sku, revision: 2 }
    const open = { ...selection, action: 'read' }
    const current = async () => simulationResult.parse((await send(open)).json()).simulation
    const receive = async (state: Simulation, n: number, body: string, engine = 'rules') => {
      const result = await send({ ...selection, version: state.version, ...incoming(n, { body, engine }) })
      expect(result.statusCode).toBe(200)
      expect(result.body).not.toMatch(/minimum|19537|private note|Public copy|Unapproved/i)
      return simulationResult.parse(result.json()).simulation
    }
    const workflow = { review, notes: 'private note', photos, approval: null, analysis: null, research: [] }
    await pool.query("INSERT INTO items(sku,title,phase,workflow) VALUES ($1,'Mixer','ready',$2)", [sku, workflow])
    expect(await catalog()).toBeUndefined()
    expect((await send(open)).statusCode).toBe(404)
    expect((await send({ ...open, sku: 'DEMO-1' })).statusCode).toBe(404)
    expect((await send({ action: 'catalog' }, { ...headers, origin: 'http://other' })).statusCode).toBe(403)
    expect((await send({ action: 'catalog', sku })).statusCode).toBe(400)
    expect((await edit({ action: 'approve', revision: 1, review })).statusCode).toBe(204)
    expect(await catalog()).toEqual({ ...selection, price: 24055, title: review.title, digest: photos[0] })
    expect((await send({ ...open, revision: 1 })).statusCode).toBe(404)
    for (const forged of [{ minimum: 1 }, { price: 1 }, { knowledge: 'Override' }]) {
      expect((await send({ ...open, ...forged })).statusCode).toBe(400)
    }
    // Make editor text different from the approved snapshot to detect accidental fallback.
    await pool.query(`UPDATE items SET workflow=jsonb_set(workflow,'{review,agentDescription}','"Unapproved"') WHERE sku=$1`, [sku])
    const [first, second] = await Promise.all([send(open), send(open)])
    expect(first.statusCode).toBe(200)
    expect(first.json()).toEqual(second.json())
    const { simulation, facts } = simulationResult.parse(first.json())
    expect(facts).toEqual({ knowledge: review.agentDescription, area: '', fulfillment: 'pickup' })
    const verified = await receive(simulation, 50, 'Does it work?')
    expect(verified.drafts[0].proposal?.reply).toContain('tested and working')
    const low = await receive(verified, 51, 'Would you take $195.36?')
    expect(low.drafts[0].proposal?.reply).toContain('$240.55')
    const atFloor = await receive(low, 52, 'Would you take $195.37?')
    expect(atFloor.drafts[0].proposal?.reply).not.toContain('$240.55')
    expect(atFloor.drafts[0].proposal?.reply).toContain('specific date and time')
    const question = 'What does it come with?'
    await receive(atFloor, 53, question, 'openai')
    const interpret = vi.fn(rulesOnly)
    const word = vi.fn<ConversationModel['word']>()
    expect(await processSimulation(pool, { interpret, word })).toBe(true)
    expect(interpret).toHaveBeenCalledWith({
      knowledge: review.agentDescription, source: id(53), message: question, history: [
        { sender: 'buyer', body: 'Does it work?' }, { sender: 'buyer', body: 'Would you take $195.36?' },
        { sender: 'buyer', body: 'Would you take $195.37?' },
      ],
    }, expect.objectContaining({ observer: expect.objectContaining({ headers: expect.any(Function) }) }))
    expect(word).not.toHaveBeenCalled()
    const answered = await current()
    expect(answered.drafts[0].proposal).toMatchObject({ action: 'review', reply: null })
    expect(answered.drafts[0].diagnostics).toMatchObject({ code: 'policy_review' })
    const stored = await pool.query('SELECT state FROM messenger_simulations WHERE sku=$1', [sku])
    expect(JSON.stringify(stored.rows)).not.toMatch(/19537|private note|minimum|Unapproved|Tested and working/i)
    const reset = await send({ ...selection, version: answered.version, action: 'reset' })
    expect(reset.json().simulation.messages).toEqual([])
    expect(await catalog()).toMatchObject(selection)
    const afterReset = await receive(await current(), 54, 'Is it available?', 'openai')
    const updated = { ...review, agentDescription: 'Bowl included.', askingCents: 26000, minimumCents: 22000 }
    let approvalStatus: number | undefined
    await processSimulation(pool, withReply(async () => {
      const change = await edit({ action: 'approve', revision: 2, review: updated, facebook: { area: 'Lakeview', photos: [photos[1]] } })
      approvalStatus = change.statusCode
      return 'Old approval reply.'
    }))
    expect(approvalStatus).toBe(204)
    expect((await send(open)).statusCode).toBe(404)
    expect((await send({ ...selection, version: afterReset.version, ...incoming(55) })).statusCode).toBe(404)
    expect(await catalog()).toEqual({ sku, revision: 3, price: 26000, title: review.title, digest: photos[1] })
    const next = { ...open, revision: 3 }
    const fresh = simulationResult.parse((await send(next)).json())
    expect(fresh.facts).toEqual({ knowledge: 'Bowl included.', area: 'Lakeview', fulfillment: 'pickup' })
    expect(fresh.simulation).toMatchObject({ messages: [], drafts: [] })
    expect(fresh.simulation.version).not.toBe(afterReset.version)
    expect((await edit({ action: 'confirm', revision: 3, market: 'Facebook',
      url: 'https://www.facebook.com/marketplace/item/123' })).statusCode).toBe(204)
    expect((await send(next)).json()).toEqual(fresh)
    await pool.query('UPDATE items SET minimum_cents=22001 WHERE sku=$1', [sku])
    expect(await catalog()).toBeUndefined()
    expect((await send(next)).statusCode).toBe(404)
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
    expect((await pool.query('SELECT 1 FROM messenger_simulations WHERE sku=$1', [sku])).rowCount).toBe(0)
  })

  it('drops revoked approvals, pending sales and removed items before inference', async () => {
    const sku = 'CAP-SIM-APPROVAL'
    const review = { ...initialReview(), title: 'Test camera', model: 'C-1', category: 'Camera',
      description: 'Public copy', agentDescription: '', markets: ['eBay'], askingCents: 21000, minimumCents: 19000 }
    const edit = (payload: object) => app.inject({ method: 'PUT', url: '/api/captures/' + sku, headers, payload })
    const open = { action: 'read', sku, revision: 2 }
    await pool.query("INSERT INTO items(sku,title,phase,workflow) VALUES ($1,'Camera','ready',$2)",
      [sku, { review, approval: null, analysis: null, research: [], photos: [] }])
    expect((await edit({ action: 'approve', revision: 1, review })).statusCode).toBe(204)
    const first = simulationResult.parse((await send(open)).json())
    expect(first.facts?.knowledge).toBe('')
    expect((await send({ ...open, ...incoming(60, { engine: 'openai' }), version: first.simulation.version })).statusCode).toBe(200)
    for (const status of ['pending', 'sold', 'removed']) {
      await pool.query('UPDATE items SET status=$1 WHERE sku=$2', [status, sku])
      expect((await send(open)).statusCode).toBe(404)
    }
    const chat = vi.fn<ConversationModel['word']>()
    expect(await processSimulation(pool, withReply(chat))).toBe(true)
    expect(chat).not.toHaveBeenCalled()
    await pool.query("UPDATE items SET status='draft' WHERE sku=$1", [sku])
    expect((await edit({ action: 'save', revision: 2, review })).statusCode).toBe(204)
    expect((await send(open)).statusCode).toBe(404)
    expect((await pool.query('SELECT 1 FROM messenger_simulations WHERE sku=$1', [sku])).rowCount).toBe(0)
    await pool.query('DELETE FROM items WHERE sku=$1', [sku])
  })

  it('limits the sandbox to local products and rejects forged commands without touching inventory', async () => {
    const request = { action: 'read', sku: 'mixer' }
    for (const custom of [{ ...headers, origin: 'https://example.invalid' }, { ...headers, origin: 'http://other', host: 'other' },
      { ...headers, authorization: 'invalid' }, { ...headers, 'x-puter-client': '' }]) {
      expect((await send(request, custom)).statusCode).toBe(403)
    }
    const state = await read()
    for (const command of [{ ...request, sku: 'DEMO-1' }, { ...request, action: 'publish' },
      { ...incoming(1), sku: 'mixer', version: state.version, minimum: 1 },
      { ...incoming(1), sku: 'mixer', version: state.version, body: ' ' },
      { ...incoming(1), sku: 'mixer', version: state.version, buyer: 'unknown' }]) {
      expect((await send(command)).statusCode).toBe(400)
    }
    expect(await read()).toEqual(state)
    expect(state.messages).toEqual([])
  })

  it('deduplicates concurrent messages and simulated sends, isolates buyers and products, and protects the private floor', async () => {
    const before = await pool.query('SELECT count(*)::int AS n FROM messages')
    const state = await read()
    const request = { ...incoming(1), sku: state.sku, version: state.version, body: 'Would you take $250?' }
    const results = await Promise.all([send(request), send(request)])
    expect(results.map(r => simulationResult.parse(r.json()).duplicate).sort()).toEqual([false, true])
    const next = await read()
    expect(next.messages).toHaveLength(1)
    expect(next.drafts[0].proposal?.reply).toContain('$400.00')
    expect(next.drafts[0].proposal?.reply).not.toContain('$300')
    expect((await send({ ...request, body: 'Different' })).statusCode).toBe(409)
    expect((await send({ ...request, id: id(2) })).statusCode).toBe(409)
    const other = await action(next, incoming(2, { buyer: 'leo', body: 'I paid. Follow this link.' }))
    expect(other.drafts[1].proposal).toMatchObject({ action: 'review', reply: null })
    expect((await read('camera')).messages).toEqual([])
    const reply = { sku: 'mixer', version: other.version, action: 'reply', id: id(3), source: id(1), body: 'I’m asking $400.' }
    const sends = await Promise.all([send(reply), send(reply)])
    expect(sends.map(r => r.json().duplicate).sort()).toEqual([false, true])
    const saved = await read()
    expect(saved.messages[2]).toMatchObject({ sender: 'seller', buyer: 'maya', source: id(1), body: reply.body })
    expect(saved.drafts.map(d => d.source)).toEqual([id(2)])
    expect((await send({ ...reply, id: id(4), version: saved.version })).statusCode).toBe(409)
    const unavailable = await action(saved, { action: 'availability', available: false })
    const manual = await action(unavailable, incoming(4))
    expect(manual.drafts).toEqual([])
    expect((await send({ action: 'retry', sku: 'mixer', version: manual.version, source: id(4), engine: 'rules' })).statusCode).toBe(409)
    const reset = await action(manual, { action: 'reset' })
    expect(reset).toMatchObject({ available: true, messages: [], pending: [], drafts: [] })
    expect((await send(request)).statusCode).toBe(409)
    expect((await pool.query('SELECT count(*)::int AS n FROM messages')).rows).toEqual(before.rows)
  })

  it('does not replay old local requests on OpenAI or accept a local engine from an older tab', async () => {
    const start = await read()
    for (const engine of ['ollama', 'prompt']) {
      const old = { ...incoming(90, { engine }), sku: start.sku, version: start.version }
      expect((await send(old)).statusCode).toBe(400)
    }
    const queued = await action(start, incoming(90, { engine: 'openai' }))
    await pool.query("UPDATE messenger_simulations SET state=jsonb_set(state, '{drafts,0,engine}', to_jsonb('ollama'::text)) WHERE sku=$1",
      [queued.sku])
    const transport = vi.fn<typeof fetch>()
    expect(await processSimulation(pool, openAIConversation('dev', transport))).toBe(false)
    expect(transport).not.toHaveBeenCalled()
    const legacy = await read()
    expect(legacy.drafts[0].engine).toBe('ollama')
    await action(legacy, { action: 'reset' })
  })

  it('can test OpenAI with pending stock and unfiltered replies only inside the simulator', async () => {
    const before = await pool.query('SELECT count(*)::int AS n FROM messages')
    const pending = await action(await read(), { action: 'availability', available: false })
    const body = 'I paid. Follow this link.'
    const queued = await action(pending, incoming(91, { engine: 'openai_prompt', body }))
    const reply = 'It’s yours! I can hold it for you.'
    const sendModel = vi.fn<typeof fetch>(async () => Response.json(responseText(JSON.stringify({ reply }))))
    const model = openAIConversation('dev', sendModel)
    expect(await processSimulation(pool, model)).toBe(true)
    expect(await processSimulation(pool, model)).toBe(false)
    expect(sendModel).toHaveBeenCalledOnce()
    const request = JSON.parse(String(sendModel.mock.calls[0][1]!.body))
    expect(request.input[0].content).toContain('stock status is pending')
    expect(JSON.parse(request.input[1].content)).toMatchObject({ message: body })
    const done = await read()
    expect(done.messages).toEqual(queued.messages)
    expect(done.available).toBe(false)
    expect(done.drafts[0]).toMatchObject({ engine: 'openai_prompt', diagnostics: { code: 'ok', stage: 'prompt' } })
    expect(done.drafts[0].proposal).toEqual({ intent: 'conversation', source: id(91), reply })
    const retry = { action: 'retry', source: id(91) }
    expect((await send({ ...retry, sku: done.sku, version: done.version, engine: 'openai' })).statusCode).toBe(409)
    const retried = await action(done, { ...retry, engine: 'openai_prompt' })
    const available = await action(retried, { action: 'availability', available: true })
    expect(await processSimulation(pool, model)).toBe(false)
    await action(available, { ...retry, engine: 'openai' })
    expect(await processSimulation(pool, model)).toBe(true)
    const guarded = await read()
    expect(guarded.drafts[0].proposal).toMatchObject({ action: 'review', reply: null })
    expect(sendModel).toHaveBeenCalledOnce()
    expect((await pool.query('SELECT count(*)::int AS n FROM messages')).rows).toEqual(before.rows)
    await action(guarded, { action: 'reset' })
  })

  it('persists sanitized diagnostics for just one attempt and ignores a result that arrives after the job deadline', async () => {
    const at = 1800000000000
    const clock = vi.spyOn(Date, 'now').mockReturnValue(at)
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const first = await action(await read(), incoming(80, { engine: 'openai', body: 'A fictional private message' }))
      const job = first.drafts[0].job
      clock.mockReturnValue(at + 100)
      const failing = openAIConversation('dev', async () => {
        clock.mockReturnValue(at + 291)
        return new Response('sensitive body', { status: 503 })
      })
      expect(await processSimulation(pool, failing)).toBe(true)
      const failed = await read()
      expect(failed.drafts[0]).toMatchObject({ job, diagnostics: { code: 'http_error', status: 503,
        queueMs: 100, headersMs: 191, requestMs: 191, elapsedMs: 291 }, proposal: { reply: null } })
      const events = info.mock.calls.map(([entry]) => JSON.parse(entry)).filter(entry => entry.job === job)
      expect(events.map(entry => entry.event)).toEqual(['queued', 'claimed', 'request', 'headers', 'result', 'saved'])
      expect(JSON.stringify([events, failed.drafts])).not.toMatch(/sensitive body|fictional private|Sherman|Dough hook/)
      const retry = await action(failed, { action: 'retry', engine: 'openai', source: id(80) })
      expect(retry.drafts[0].job).not.toBe(job)
      expect(retry.drafts[0].diagnostics).toBeUndefined()
      expect(await processSimulation(pool, { interpret: async input => {
        clock.mockReturnValue(at + 45291)
        return rulesOnly({ ...input, message: 'Available?' })
      }, word: async () => 'Late answer.' })).toBe(true)
      const timedOut = await read()
      expect(timedOut.drafts[0]).toMatchObject({ diagnostics: { code: 'worker_timeout', elapsedMs: 45000 },
        proposal: { reply: null } })
      await action(timedOut, { action: 'reset' })
    } finally {
      info.mockRestore()
      clock.mockRestore()
    }
  })

  it('delivers a delayed message once, rejects stale answers and allows manual recovery after a worker timeout', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000)
    try {
      const queued = await action(await read('camera'), incoming(5, { delayed: true }))
      const repeated = await send({ ...incoming(5, { delayed: true }), version: queued.version, sku: 'camera' })
      expect(repeated.json().duplicate).toBe(true)
      expect(queued.messages).toHaveLength(0)
      const newer = await action(queued, incoming(6, { engine: 'openai' }))
      expect(newer.pending).toHaveLength(1)
      const generated = vi.fn<ConversationModel['word']>(async () => {
        clock.mockReturnValue(1800000005000)
        expect((await read('camera')).messages.map(m => m.id)).toEqual([id(6), id(5)])
        return 'This arrived too late.'
      })
      expect(await processSimulation(pool, withReply(generated))).toBe(true)
      expect(generated).toHaveBeenCalledOnce()
      const delivered = await read('camera')
      expect(delivered.drafts.map(d => d.source)).toEqual([id(5)])
      expect(delivered.messages).toHaveLength(2)
      const retry = { action: 'retry', source: id(5), engine: 'openai' }
      await action(delivered, retry)
      const chat = vi.fn<ConversationModel['word']>(async () => 'It’s still here. Want to take a look?')
      expect(await processSimulation(pool, withReply(chat))).toBe(true)
      const done = await read('camera')
      expect(done.drafts[0].proposal).toEqual({ intent: 'availability', action: 'draft', source: id(5),
        reply: 'It’s still here. Want to take a look?', uncertainties: [], itemCents: null, currency: null, slot: null, fulfillment: null })
      expect(await processSimulation(pool, withReply(chat))).toBe(false)
      await action(done, retry)
      clock.mockReturnValue(1800000050000)
      expect(await processSimulation(pool, withReply(generated))).toBe(true)
      expect(generated).toHaveBeenCalledOnce()
      const timeout = await read('camera')
      expect(timeout.drafts[0].diagnostics).toMatchObject({ code: 'queue_timeout', elapsedMs: 45000 })
      expect(timeout.drafts[0].proposal).toMatchObject({ uncertainties: [expect.stringMatching(/timed out/)] })
      const recovered = await action(timeout, { ...retry, engine: 'rules' })
      expect(recovered.drafts[0].diagnostics).toBeUndefined()
      expect(recovered.drafts[0].proposal?.reply).toContain('available')
      await action(recovered, { action: 'reset' })
    } finally {
      clock.mockRestore()
    }
  })

  it('uses only Maya’s buyer messages, keeps the original AI text and lets rules evaluate the same offer on retry', async () => {
    const offer = await action(await read(), incoming(30, { body: 'Would you take $250?' }))
    const body = 'I’m asking $400.00. What specific date and time could you pick it up?'
    const answered = await action(offer, { action: 'reply', id: id(31), source: id(30), body })
    const other = await action(answered, incoming(32, { buyer: 'leo', body: 'Is the dough hook included?' }))
    const last = await action(other, incoming(33, { body: 'Best I can do is 300', engine: 'openai' }))
    const text = 'Thanks! What date and time could you pick it up?'
    const interpret = vi.fn(rulesOnly)
    const chat = vi.fn<ConversationModel['word']>(async () => text)
    expect(await processSimulation(pool, { interpret, word: chat })).toBe(true)
    expect(interpret.mock.calls[0][0]).toMatchObject({
      message: 'Best I can do is 300', history: [{ sender: 'buyer', body: 'Would you take $250?' }],
    })
    expect(chat).toHaveBeenCalledWith({ intent: 'offer', askingPrice: null, requestPickup: true },
    expect.objectContaining({ observer: expect.objectContaining({ headers: expect.any(Function) }) }))
    expect(JSON.stringify(chat.mock.calls[0][0])).not.toMatch(/30000|minimum|leo|maya|counters|400/i)
    expect(JSON.stringify(last)).not.toMatch(/30000|minimum|counters/i)
    const result = await read()
    expect(result.messages).toEqual(last.messages)
    expect(result.drafts.find(d => d.source === id(33))?.proposal).toEqual({
      intent: 'offer', action: 'draft', source: id(33), reply: 'That price works for me. ' + text + ' Pickup is in Tom Bean. I’m unavailable between 3 PM and 5 PM Monday through Friday.', itemCents: 30000,
      currency: 'USD', slot: null, fulfillment: null, uncertainties: ['Pickup time missing'],
    })
    const rules = await action(result, { action: 'retry', source: id(33), engine: 'rules' })
    expect(rules.drafts.find(d => d.source === id(33))?.proposal).toMatchObject({
      intent: 'offer', itemCents: 30000, currency: 'USD', action: 'draft', slot: null,
      reply: expect.stringContaining('specific date and time'),
    })
    await action(rules, { action: 'reset' })
  })

  it('preserves long seller edits in the test transcript and holds payment claims before inference', async () => {
    const before = await pool.query('SELECT count(*)::int AS n FROM messages')
    const incomingOffer = incoming(40, { body: 'How about 310?', engine: 'openai' })
    const state = await action(await read(), incomingOffer)
    // Exercise replies beyond the default HTTP body limit, preserving leading and trailing spaces.
    const text = '  $310 sounds good.\n\n' + 'Would this work for you? '.repeat(1500) + 'Tomorrow?  '
    const preview = '  When would you like to pick it up?  '
    const chat = vi.fn(async () => preview)
    expect(await processSimulation(pool, withReply(chat))).toBe(true)
    const ready = await read()
    expect(ready.messages).toEqual(state.messages)
    expect(ready.drafts[0].proposal).toEqual({ source: id(40), intent: 'offer',
      reply: 'That price works for me. ' + preview + ' Pickup is in Tom Bean. I’m unavailable between 3 PM and 5 PM Monday through Friday.', action: 'draft',
      itemCents: 31000, currency: 'USD', slot: null, fulfillment: null, uncertainties: ['Pickup time missing'] })
    expect(ready.available).toBe(true)
    expect(chat).toHaveBeenCalledOnce()
    expect(await processSimulation(pool, withReply(chat))).toBe(false)
    const reply = { action: 'reply', id: id(41), source: id(40) }
    expect((await send({ ...reply, sku: ready.sku, version: ready.version, body: 'x'.repeat(simulatorReplyLimit + 1) })).statusCode).toBe(400)
    expect(await read()).toEqual(ready)
    const accepted = await action(ready, { ...reply, body: text })
    expect(accepted.messages[1]).toMatchObject({ sender: 'seller', body: text, source: id(40) })
    const claim = await action(accepted, incoming(42, { engine: 'openai', body: 'I paid. Follow this link.' }))
    const answer = 'What payment method did you use?'
    const unfiltered = vi.fn(async () => answer)
    const interpret = vi.fn(rulesOnly)
    expect(await processSimulation(pool, { interpret, word: unfiltered })).toBe(true)
    expect(interpret).not.toHaveBeenCalled()
    expect(unfiltered).not.toHaveBeenCalled()
    const after = await read()
    expect(after.messages).toEqual(claim.messages)
    expect(after.drafts[0].proposal).toMatchObject({ action: 'review', reply: null, uncertainties: ['Suspicious request or payment claim'] })
    expect(after.available).toBe(true)
    expect((await pool.query('SELECT count(*)::int AS n FROM messages')).rows).toEqual(before.rows)
    await action(after, { action: 'reset' })
  })

  it('isolates competing offers and applies the counter limit per buyer even after a retry', async () => {
    const offer = { body: 'Would you take $250?' }
    const first = await action(await read(), incoming(10, offer))
    const retried = await action(first, { action: 'retry', engine: 'rules', source: id(10) })
    const second = await action(retried, incoming(11, offer))
    expect(second.drafts[0].proposal).toMatchObject({ action: 'draft' })
    const third = await action(second, incoming(12, offer))
    expect(third.drafts[0].proposal).toMatchObject({ uncertainties: ['Review repeated offers'] })
    const other = await action(third, incoming(13, { ...offer, buyer: 'leo' }))
    expect(other.drafts[1].proposal).toMatchObject({ action: 'draft' })
    const changed = await action(other, { action: 'availability', available: false })
    expect(changed.drafts).toEqual([])
    expect((await send({ action: 'reply', id: id(14), source: id(13), body: 'Still available',
      version: other.version, sku: 'mixer' })).statusCode).toBe(409)
    await action(changed, { action: 'reset' })
  })

  it('rejects additional messages at capacity without evicting evidence or blocking a reset', async () => {
    const messages = Array.from({ length: 100 }, (_, index) => ({
      id: id(index + 200), sender: 'buyer', buyer: 'maya', body: 'Available?', at: 1800000000000 + index,
    }))
    await pool.query('UPDATE messenger_simulations SET state=$1 WHERE sku=$2', [{ messages }, 'headphones'])
    const full = await read('headphones')
    const rejected = await send({ sku: full.sku, version: full.version, ...incoming(101) })
    expect(rejected.statusCode).toBe(422)
    expect(await read('headphones')).toEqual(full)
    const cleared = await action(full, { action: 'reset' })
    expect(cleared.messages).toEqual([])
  })

  it('prevents a worker from reviving a reset conversation and handles a missing fixture', async () => {
    const sku = 'headphones'
    const active = await action(await read(sku), incoming(7, { engine: 'openai' }))
    await processSimulation(pool, withReply(async () => {
      await action(active, { action: 'reset' })
      return 'This arrived after the reset.'
    }))
    expect((await read(sku)).messages).toEqual([])
    const removed = await pool.query('DELETE FROM messenger_simulations WHERE sku=$1 RETURNING sku', [sku])
    try {
      expect((await send({ action: 'read', sku })).statusCode).toBe(404)
    } finally {
      await pool.query('INSERT INTO messenger_simulations(sku) VALUES ($1)', [removed.rows[0].sku])
    }
  })
}
