import { useLayoutEffect, useRef, useState } from 'react'

/** Ignore late reads and clipboard/download continuations after tab, item or thread changes. */
export function useTask(fail: (error: unknown) => void) {
  const generation = useRef(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [clipboardBlocked, setClipboardBlocked] = useState(false)
  useLayoutEffect(() => () => { ++generation.current }, [])
  function cancel() {
    ++generation.current
    setBusy(false)
    setNotice('')
  }
  async function run(work: (active: () => boolean) => Promise<void>) {
    const ticket = ++generation.current
    const active = () => ticket === generation.current
    setBusy(true)
    setNotice('')
    try {
      await work(active)
    } catch (error) {
      if (active()) fail(error)
    } finally {
      if (active()) setBusy(false)
    }
  }
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setClipboardBlocked(false)
      setNotice('Copied. Nothing was sent or published.')
    } catch {
      setClipboardBlocked(true)
      setNotice('Clipboard unavailable. Select the text to copy it manually.')
    }
  }
  return { run, cancel, copy, busy, notice, clipboardBlocked }
}
