import { afterEach, expect, it, vi } from 'vitest'
import manifest from '../public/manifest.json'
import config from '../vite.config'

afterEach(() => vi.unstubAllGlobals())

it('limits required access to the sidebar, clipboard and loopback with optional Facebook access only', () => {
  expect(config.envDir).toBe(false)
  expect(manifest.manifest_version).toBe(3)
  expect(manifest.host_permissions).toEqual(['http://127.0.0.1/*'])
  expect(manifest.permissions).toEqual(['sidePanel', 'storage', 'clipboardWrite'])
  expect(manifest.optional_permissions).toEqual(['downloads', 'scripting'])
  expect(manifest.optional_host_permissions).toEqual(['https://www.facebook.com/*'])
  expect(manifest).not.toHaveProperty('content_scripts')
  expect(manifest.side_panel.default_path).toBe('index.html')
  expect(manifest.background.service_worker).toBe('background.js')
})

it('accepts only the panel, pins transport and drops revoked or replaced credentials', async () => {
  const id = 'a'.repeat(32)
  const url = 'chrome-extension://' + id + '/index.html'
  let token: string | undefined
  const session = {
    get: async () => ({ token }), set: async (v: { token: string }) => { token = v.token },
    remove: async () => { token = undefined },
  }
  let receive!: (m: unknown, sender: { id: string; url: string }, cb: (v: unknown) => void) => boolean
  const panel = vi.fn()
  vi.stubGlobal('chrome', { runtime: { id, getURL: () => url, onMessage: { addListener: (fn: typeof receive) => { receive = fn } } },
    storage: { session }, sidePanel: { setPanelBehavior: panel } })
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  await import('../background/worker')
  const request = (value: unknown) => new Promise(resolve => receive(value, { id, url }, resolve))
  const list = { action: 'catalog' }
  expect(panel).toHaveBeenCalledWith({ openPanelOnActionClick: true })
  expect(receive(list, { id, url: 'https://example.invalid/' }, vi.fn())).toBe(false)
  expect(receive(list, { id: 'other', url }, vi.fn())).toBe(false)
  expect(await request(list)).toEqual({ status: 403 })
  expect(await request({ ...list, url: 'https://example.invalid/' })).toEqual({ status: 503 })
  expect(send).not.toHaveBeenCalled()
  const pair = { action: 'pair', code: id }
  send.mockResolvedValueOnce(Response.json({ token: id + id }))
  expect(await request(pair)).toEqual({ status: 200, data: { ok: true } })
  expect(send).toHaveBeenCalledWith('http://127.0.0.1:5173/api/edge', expect.objectContaining({
    credentials: 'omit', cache: 'no-store', redirect: 'error', method: 'POST', body: JSON.stringify(pair),
  }))
  send.mockResolvedValueOnce(Response.json({ items: [] }))
  expect(await request(list)).toEqual({ status: 200, data: { items: [] } })
  expect(send.mock.calls[1][1].headers.Authorization).toBe('Bearer ' + id + id)
  send.mockImplementationOnce(async () => { token = 'b'.repeat(64); return Response.json({ items: [] }) })
  expect(await request(list)).toEqual({ status: 409 })
  send.mockResolvedValueOnce(new Response(null, { status: 403 }))
  expect(await request(list)).toEqual({ status: 403 })
  expect(token).toBeUndefined()
  send.mockRejectedValueOnce(new Error('offline'))
  expect(await request(pair)).toEqual({ status: 503 })
})
