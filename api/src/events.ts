import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { WebSocket, WebSocketServer } from 'ws'

/** One read-only change feed per API process, including writes from the worker. */
export function registerEvents(app: FastifyInstance, pool: Pool) {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  let listening: Promise<() => void> | undefined

  function disconnect() {
    for (const socket of sockets.clients) socket.terminate()
  }

  async function listen() {
    const client = await pool.connect()
    // A dropped connection can both emit an error and reject a pending LISTEN.
    let released = false
    function release() {
      if (released) return
      released = true
      client.release(true)
    }
    // After a database disconnect every subscriber needs a new snapshot.
    client.once('error', () => {
      listening = undefined
      release()
      disconnect()
    })
    client.on('notification', ({ channel, payload }) => {
      if (channel !== 'puter_listings' || !payload) return
      const event = JSON.stringify({ type: 'listing', sku: payload })
      for (const socket of sockets.clients) {
        if (socket.readyState === WebSocket.OPEN) socket.send(event)
      }
    })
    try {
      await client.query('LISTEN puter_listings')
      return release
    } catch (error) {
      release()
      throw error
    }
  }

  const waiting = new WeakSet<WebSocket>()
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (waiting.has(socket)) socket.terminate()
      else {
        waiting.add(socket)
        socket.ping()
      }
    }
  }, 25000)
  heartbeat.unref()

  app.server.on('upgrade', (request, stream, head) => {
    const { host, origin } = request.headers
    if (request.url !== '/api/events' || !host ||
        (origin !== 'http://' + host && origin !== 'https://' + host)) {
      stream.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, stream, head, (socket) => {
      socket.on('error', () => socket.terminate())
      socket.on('pong', () => waiting.delete(socket))
      socket.on('message', () => socket.close(1008, 'Read only'))
      // Establish LISTEN before asking the browser to fetch its snapshot.
      listening ??= listen()
      void listening.then(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send('{"type":"ready"}')
      }, () => {
        listening = undefined
        socket.terminate()
      })
    })
  })

  app.addHook('preClose', async () => {
    clearInterval(heartbeat)
    disconnect()
    sockets.close()
    const release = await listening?.catch(() => undefined)
    release?.()
  })
}
