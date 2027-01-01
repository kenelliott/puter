// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { EdgeAccess } from './EdgeAccess'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('issues an ID-bound pairing code, reports failure and clears it on revocation', async () => {
  const code = 'a'.repeat(32)
  const api = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ code })).mockResolvedValueOnce(Response.json({ ok: true }))
  vi.stubGlobal('fetch', api)
  render(<EdgeAccess />)
  fireEvent.click(screen.getByLabelText('Edge sidebar'))
  const issue = screen.getByText('Create pairing code') as HTMLButtonElement
  expect(issue.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Extension ID'), { target: { value: code } })
  fireEvent.click(issue)
  await screen.findByText(/Open Puter at/)
  fireEvent.click(issue)
  const result = await screen.findByLabelText('One-time code') as HTMLInputElement
  fireEvent.focus(result)
  expect(result.selectionEnd).toBe(32)
  expect(JSON.parse(api.mock.calls[1][1].body)).toEqual({ action: 'issue', extensionId: code })
  fireEvent.click(screen.getByText('Revoke access'))
  await screen.findByText('Sidebar access revoked.')
  expect(screen.queryByLabelText('One-time code')).toBeNull()
  fireEvent.click(screen.getByText('Close'))
})
