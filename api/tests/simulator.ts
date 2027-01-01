import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { expect, it, vi } from 'vitest'
import { simulationResult, type Product, type Simulation } from '../../shared/simulator.ts'
import { processSimulation } from '../src/simulator.ts'
import { rulesOnly, type Propose } from '../src/sales.ts'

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

  it('limits the sandbox to local synthetic products and rejects forged commands without touching inventory', async () => {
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

  it('delivers a delayed message once, rejects stale answers and allows manual recovery after a worker timeout', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000)
    try {
      const queued = await action(await read('camera'), incoming(5, { delayed: true }))
      const repeated = await send({ ...incoming(5, { delayed: true }), version: queued.version, sku: 'camera' })
      expect(repeated.json().duplicate).toBe(true)
      expect(queued.messages).toHaveLength(0)
      const newer = await action(queued, incoming(6, { engine: 'ollama' }))
      expect(newer.pending).toHaveLength(1)
      const generated = vi.fn<Propose>(async input => {
        clock.mockReturnValue(1800000005000)
        expect((await read('camera')).messages.map(m => m.id)).toEqual([id(6), id(5)])
        return rulesOnly(input)
      })
      expect(await processSimulation(pool, generated)).toBe(true)
      expect(generated).toHaveBeenCalledOnce()
      const delivered = await read('camera')
      expect(delivered.drafts.map(d => d.source)).toEqual([id(5)])
      expect(delivered.messages).toHaveLength(2)
      const retry = { action: 'retry', source: id(5), engine: 'ollama' }
      await action(delivered, retry)
      expect(await processSimulation(pool, rulesOnly)).toBe(true)
      const done = await read('camera')
      expect(done.drafts[0].proposal?.intent).toBe('availability')
      expect(await processSimulation(pool, rulesOnly)).toBe(false)
      await action(done, retry)
      clock.mockReturnValue(1800000050000)
      expect(await processSimulation(pool, generated)).toBe(true)
      expect(generated).toHaveBeenCalledOnce()
      const timeout = await read('camera')
      expect(timeout.drafts[0].proposal?.uncertainties[0]).toMatch(/timed out/)
      const recovered = await action(timeout, { ...retry, engine: 'rules' })
      expect(recovered.drafts[0].proposal?.reply).toContain('available')
      await action(recovered, { action: 'reset' })
    } finally {
      clock.mockRestore()
    }
  })

  it('interprets Maya’s updated offer with only her actual turns and never sends an inferred reply', async () => {
    const offer = await action(await read(), incoming(30, { body: 'Would you take $250?' }))
    const body = 'I’m asking $400.00. What specific date and time could you pick it up?'
    const answered = await action(offer, { action: 'reply', id: id(31), source: id(30), body })
    const other = await action(answered, incoming(32, { buyer: 'leo', body: 'Is the dough hook included?' }))
    const last = await action(other, incoming(33, { body: 'Best I can do is 300', engine: 'ollama' }))
    const interpret = vi.fn<Propose>(async input => ({ source: input.source, intent: 'offer', amount: '300', greet: false }))
    expect(await processSimulation(pool, interpret)).toBe(true)
    const input = interpret.mock.calls[0][0]
    expect(input.history).toEqual([{ sender: 'buyer', body: 'Would you take $250?' }, { sender: 'seller', body }])
    expect(JSON.stringify(input)).not.toMatch(/30000|minimum|leo|maya|counters/i)
    const result = await read()
    expect(result.messages).toEqual(last.messages)
    expect(result.drafts.find(d => d.source === id(33))?.proposal).toMatchObject({
      intent: 'offer', itemCents: 30000, currency: 'USD', action: 'draft', slot: null,
      reply: expect.stringContaining('specific date and time'),
    })
    await action(result, { action: 'reset' })
  })

  it('isolates competing offers and applies the counter limit per buyer even after a retry', async () => {
    const offer = { body: 'Would you take $250?' }
    const first = await action(await read(), incoming(10, offer))
    const retried = await action(first, { action: 'retry', engine: 'rules', source: id(10) })
    const second = await action(retried, incoming(11, offer))
    expect(second.drafts[0].proposal?.action).toBe('draft')
    const third = await action(second, incoming(12, offer))
    expect(third.drafts[0].proposal?.uncertainties).toEqual(['Review repeated offers'])
    const other = await action(third, incoming(13, { ...offer, buyer: 'leo' }))
    expect(other.drafts[1].proposal?.action).toBe('draft')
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
    const active = await action(await read(sku), incoming(7, { engine: 'ollama' }))
    await processSimulation(pool, async input => {
      await action(active, { action: 'reset' })
      return rulesOnly(input)
    })
    expect((await read(sku)).messages).toEqual([])
    const removed = await pool.query('DELETE FROM messenger_simulations WHERE sku=$1 RETURNING sku', [sku])
    try {
      expect((await send({ action: 'read', sku })).statusCode).toBe(404)
    } finally {
      await pool.query('INSERT INTO messenger_simulations(sku) VALUES ($1)', [removed.rows[0].sku])
    }
  })
}
