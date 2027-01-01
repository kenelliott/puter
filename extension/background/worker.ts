import { z } from 'zod'
import { edgeCommand } from '../../shared/edge'

const paired = z.strictObject({ token: z.string().regex(/^[0-9a-f]{64}$/) })

async function request(value: unknown) {
  const command = edgeCommand.parse(value)
  const storage = chrome.storage.session
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const { token } = await storage.get('token')
  if (command.action !== 'pair') {
    if (!token) return { status: 403 }
    headers.Authorization = 'Bearer ' + token
  }
  const response = await fetch('http://127.0.0.1:5173/api/edge', {
    method: 'POST', headers, body: JSON.stringify(command),
    cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) {
    if (response.status === 403 && token === (await storage.get('token')).token) await storage.remove('token')
    return { status: response.status }
  }
  const data: unknown = await response.json()
  if (command.action === 'pair') {
    await storage.set(paired.parse(data))
    return { status: 200, data: { ok: true } }
  }
  // A response from an earlier connection must not populate a newly paired panel.
  if (token !== (await storage.get('token')).token) return { status: 409 }
  return { status: 200, data }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('index.html')) return false
  void request(message).then(respond, () => respond({ status: 503 }))
  return true
})
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
