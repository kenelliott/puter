import { useCallback, useEffect, useRef, useState } from 'react'
import { simulationResult, type Product, type Simulation, type SimulatorCommand } from '../../shared/simulator'

type Change = Exclude<SimulatorCommand, { action: 'read' }>
type WithoutVersion<T> = T extends Change ? Omit<T, 'sku' | 'version'> : never

/** One mounted listing owns its requests. Never retry a write automatically after an uncertain response. */
export function useSimulator(sku: Product) {
  const [state, setState] = useState<Simulation>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const active = useRef<AbortController | null>(null)

  const request = useCallback(async (command: SimulatorCommand) => {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    const writing = command.action !== 'read'
    try {
      const response = await fetch('/api/simulator/messenger', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
        body: JSON.stringify(command),
      })
      if (!response.ok) {
        if (controller.signal.aborted) return false
        setError(response.status === 409 ? 'This conversation changed. Refresh before trying again.' :
          response.status === 422 ? 'Test history is full. Reset this product to continue.' :
          'Simulator unavailable. Check the development stack and refresh.')
        return false
      }
      const { simulation, duplicate } = simulationResult.parse(await response.json())
      if (controller.signal.aborted) return false
      if (simulation.sku !== sku) throw new Error('Unexpected product')
      setError('')
      setState(simulation)
      if (duplicate) setNotice('Duplicate ignored. The message is already in this test.')
      else if (command.action === 'reset') setNotice('Test conversations cleared for this product.')
      return true
    } catch {
      if (!controller.signal.aborted) setError('Could not verify the result. Refresh to check the conversation.')
      return false
    } finally {
      if (writing && !controller.signal.aborted) setBusy(false)
    }
  }, [sku])

  const refresh = useCallback(() => request({ action: 'read', sku }), [request, sku])
  useEffect(() => {
    // Only the committed selection should issue a read, including during Strict Mode remounts.
    let mounted = true
    queueMicrotask(() => { if (mounted) void refresh() })
    return () => {
      mounted = false
      active.current?.abort()
    }
  }, [refresh])

  // Poll only while there is a delayed delivery or a local assistant job.
  useEffect(() => {
    if (!state || busy || error || !(state.pending.length || state.drafts.some(d => !d.proposal))) return
    const timer = window.setTimeout(() => void refresh(), 1000)
    return () => window.clearTimeout(timer)
  }, [state, busy, error, refresh])

  async function change(command: WithoutVersion<Change>) {
    setBusy(true)
    setNotice('')
    return request({ ...command, sku, version: state!.version })
  }

  return { state, change, busy, error, notice, refresh }
}
