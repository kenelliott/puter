import { once } from 'node:events'
import type { Pool } from 'pg'
import { expect, vi } from 'vitest'
import { WebSocket } from 'ws'
import { buildApp } from '../src/app.ts'

export async function testListingEvents(pool: Pool) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  try {
    await exerciseFeed(pool)
  } finally {
    vi.useRealTimers()
  }
}

async function exerciseFeed(pool: Pool) {
  const server = buildApp(pool)
  const origin = await server.listen({ host: '127.0.0.1', port: 0 })
  const url = origin.replace('http:', 'ws:') + '/api/events'
  const subscribe = async (autoPong = true) => {
    const socket = new WebSocket(url, { origin, autoPong })
    const [ready] = await once(socket, 'message')
    expect(JSON.parse(ready.toString())).toEqual({ type: 'ready' })
    return socket
  }
  const db = await pool.connect()
  let shutdown: Promise<unknown> | undefined
  try {
    for (const deny of [
      () => new WebSocket(url),
      () => new WebSocket(url, { origin: 'https://other.invalid' }),
      () => new WebSocket(url + '/other', { origin }),
    ]) {
      const [error] = await once(deny(), 'error')
      expect(error.message).toContain('403')
    }
    const listener = once(pool, 'acquire')
    const first = await subscribe()
    const second = await subscribe()
    const events = [first, second].map((socket) => once(socket, 'message'))
    await db.query("BEGIN; INSERT INTO items(sku,title) VALUES ('ABORTED','Invisible'); ROLLBACK")
    await db.query("INSERT INTO items(sku,title) VALUES ('STREAM','Test item')")
    const expected = { type: 'listing', sku: 'STREAM' }
    for (const [message] of await Promise.all(events)) expect(JSON.parse(message.toString())).toEqual(expected)

    const closed = once(first, 'close')
    first.send('invalid')
    expect((await closed)[0]).toBe(1008)
    for (const sql of [
      "UPDATE items SET phase='analyzing', workflow='{}' WHERE sku='STREAM'",
      "INSERT INTO item_photos VALUES ('STREAM','photo','test','test')",
      "INSERT INTO conversations VALUES ('stream','STREAM','Test','eBay')",
      "INSERT INTO messages(id,conversation_id,sender,body,sent_at) VALUES ('stream','stream','buyer','Hello','2026-01-01')",
      "DELETE FROM items WHERE sku='STREAM'",
    ]) {
      const event = once(second, 'message')
      await db.query(sql)
      expect(JSON.parse((await event)[0].toString())).toEqual(expected)
    }
    const stale = await subscribe(false)
    const pinged = once(stale, 'ping')
    vi.advanceTimersByTime(25000)
    await pinged
    const dropped = once(stale, 'close')
    vi.advanceTimersByTime(25000)
    await dropped

    // Interrupt only this feed's dedicated connection on the disposable test DB.
    const [session] = await listener
    const { rows: [{ pid }] } = await session.query('SELECT pg_backend_pid() AS pid')
    const healthy = await subscribe()
    const interrupted = once(healthy, 'close')
    const result = await db.query(`SELECT pg_terminate_backend($1) AS stopped
      WHERE current_database() = 'puter_test' AND current_user = 'puter_test_app'`, [pid])
    expect(result.rows).toEqual([{ stopped: true }])
    await interrupted
    const recovered = await subscribe()
    const next = once(recovered, 'message')
    await db.query("SELECT pg_notify('puter_listings','RECOVERED')")
    expect(JSON.parse((await next)[0].toString())).toEqual({ type: 'listing', sku: 'RECOVERED' })
    shutdown = once(recovered, 'close')
  } finally {
    db.release()
    await server.close()
    await shutdown
  }
}
