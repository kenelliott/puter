// @vitest-environment jsdom
import { act } from 'react'
import { assert, expect, it, vi } from 'vitest'

it('mounts the application and responds to user input', async () => {
  document.body.innerHTML = '<div id="root"></div>'
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  try {
    // Import the actual entry point so a broken mount fails this smoke test.
    await act(async () => {
      await import('./main')
    })
    const button = document.querySelector('button')
    assert.isNotNull(button)
    expect(button.textContent).toBe('Count is 0')
    await act(async () => button.click())
    expect(button.textContent).toBe('Count is 1')
  } finally {
    vi.unstubAllGlobals()
    document.body.replaceChildren()
  }
})
