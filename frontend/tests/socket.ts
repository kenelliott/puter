import { vi } from 'vitest'

/** Keep jsdom disconnected. Tests can deliver server frames or drop the transport. */
export function mockUpdates(ready = true) {
  const connections: Socket[] = []
  class Socket {
    url: string
    onmessage?: (event: { data: string }) => void
    onclose?: () => void
    close = vi.fn()
    constructor(url: string) {
      this.url = String(url)
      connections.push(this)
      if (ready) queueMicrotask(() => this.receive({ type: 'ready' }))
    }
    receive(frame: unknown) {
      this.onmessage?.({ data: JSON.stringify(frame) })
    }
  }
  vi.stubGlobal('WebSocket', Socket)
  return connections
}
