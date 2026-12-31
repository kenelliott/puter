import { z } from 'zod'

const frame = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready') }),
  z.object({ type: z.literal('listing'), sku: z.string().min(1).max(64) }),
])

type Subscriber = (sku?: string) => void
const subscribers = new Set<Subscriber>()
let socket: WebSocket | undefined
let ready = false
let retry: number | undefined
let delay = 500

function reconnect() {
  ready = false
  socket = undefined
  retry = window.setTimeout(connect, delay)
  delay = Math.min(delay * 2, 15000)
}

function connect() {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  let connection: WebSocket
  try {
    connection = new WebSocket(protocol + '//' + location.host + '/api/events')
  } catch {
    // Browser policy can block a socket before it has a close handler.
    reconnect()
    return
  }
  socket = connection
  connection.onmessage = ({ data }) => {
    if (socket !== connection || typeof data !== 'string') return
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return
    }
    const event = frame.safeParse(parsed)
    if (!event.success) return
    if (event.data.type === 'ready') {
      ready = true
      delay = 500
      for (const refresh of subscribers) refresh()
    } else {
      for (const refresh of subscribers) refresh(event.data.sku)
    }
  }
  connection.onclose = () => {
    if (socket === connection) reconnect()
  }
}

/** Share the listing feed across views. An empty SKU requests a fresh snapshot. */
export function subscribe(refresh: Subscriber) {
  if (!subscribers.size) connect()
  subscribers.add(refresh)
  if (ready) refresh()
  return () => {
    subscribers.delete(refresh)
    if (subscribers.size) return
    window.clearTimeout(retry)
    const previous = socket
    socket = undefined
    ready = false
    delay = 500
    previous?.close()
  }
}
