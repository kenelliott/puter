import { useCallback, useEffect, useRef, useState } from 'react'
import { replyLimit } from '../../shared/conversation'
import {
  simulationResult, simulatorCatalog, simulatorRuntime, type Simulation, type SimulatorCommand,
  type SimulatorDiagnostics, type SimulatorFacts, type SimulatorItem,
} from '../../shared/simulator'

type Change = Exclude<SimulatorCommand, { action: 'read' }>
type WithoutVersion<T> = T extends Change ? Omit<T, 'sku' | 'version' | 'revision'> : never

/** Leave the original review message in place for policy decisions and older drafts. */
export function failureSummary(report?: SimulatorDiagnostics) {
  if (!report) return
  switch (report.code) {
    case 'provider_disabled': return 'OpenAI is disabled. Choose Rules only or write a reply.'
    case 'headers_timeout': return 'The OpenAI request timed out before response headers arrived.'
    case 'body_timeout': return 'OpenAI started responding but timed out before the reply finished.'
    case 'queue_timeout': return `The assistant did not pick up this request within ${simulatorRuntime.jobTimeoutMs / 1000} seconds.`
    case 'worker_timeout': return `The assistant picked up this request but missed the ${simulatorRuntime.jobTimeoutMs / 1000}-second deadline.`
    case 'network_error': return 'Could not reach OpenAI from the worker' +
      (report.networkCode ? ' (' + report.networkCode + ').' : '.')
    case 'http_error':
      if (!report.status) return 'OpenAI returned no HTTP status.'
      return 'OpenAI returned HTTP ' + report.status +
        (report.status === 404 ? '. Check the endpoint and model name.' : '. Check AI diagnostics.')
    case 'body_error': return 'The connection failed while reading the OpenAI reply.'
    case 'invalid_json': return 'The OpenAI endpoint returned invalid JSON.'
    case 'invalid_response': return 'Puter could not verify the OpenAI response format. Retry or write a reply.'
    case 'invalid_model_json': return 'OpenAI returned invalid JSON. Retry or write a reply.'
    case 'invalid_interpretation': return 'OpenAI’s interpretation was missing required fields or included unexpected data.'
    case 'source_mismatch': return 'OpenAI’s interpretation referred to a different buyer message. Retry the latest message.'
    case 'invalid_wording': return 'OpenAI did not return a single reply field. Retry or write a reply.'
    case 'reasoning_tags': return 'Puter withheld an OpenAI response containing reasoning tags. Retry or write a reply.'
    case 'incomplete': return 'OpenAI marked the reply as incomplete.'
    case 'empty_reply': return 'OpenAI returned an empty reply.'
    case 'invalid_reply': return 'The reply contains unsupported characters.'
    case 'oversized_reply': return `The OpenAI reply exceeded the ${replyLimit}-character length limit.`
    case 'unexpected_error': return 'The assistant encountered an unexpected error while preparing the reply.'
  }
}

function post(command: SimulatorCommand | { action: 'catalog' }, signal: AbortSignal) {
  return fetch('/api/simulator/messenger', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', 'X-Puter-Client': 'local' },
    body: JSON.stringify(command),
  })
}

export function useSimulatorCatalog() {
  const [items, setItems] = useState<SimulatorItem[] | 'error'>()
  const [request, setRequest] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      if (signal.aborted) return
      try {
        const response = await post({ action: 'catalog' }, signal)
        if (!response.ok) throw new Error('Catalog unavailable')
        const catalog = simulatorCatalog.parse(await response.json())
        if (!signal.aborted) setItems(catalog.items)
      } catch {
        if (!signal.aborted) setItems('error')
      }
    }
    queueMicrotask(() => void load())
    return () => controller.abort()
  }, [request])
  return { items, refresh: () => { setItems(undefined); setRequest(n => n + 1) } }
}

/** One mounted listing owns its requests. Never retry a write automatically after an uncertain response. */
export function useSimulator(sku: string, revision?: number) {
  const [state, setState] = useState<Simulation>()
  const [facts, setFacts] = useState<SimulatorFacts>()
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
      const response = await post(command, controller.signal)
      if (!response.ok) {
        if (controller.signal.aborted) return false
        if (response.status === 404 && revision !== undefined) {
          setState(undefined)
          setFacts(undefined)
          setError('This listing’s approval changed or the listing is unavailable.')
          return false
        }
        setError(response.status === 409 ? 'This conversation changed. Refresh before trying again.' :
          response.status === 422 ? 'Test history is full. Reset this product to continue.' :
          'Simulator unavailable. Check the development stack and refresh.')
        return false
      }
      const { simulation, duplicate, facts } = simulationResult.parse(await response.json())
      if (controller.signal.aborted) return false
      if (simulation.sku !== sku || !!facts !== (revision !== undefined)) throw new Error('Unexpected product')
      setError('')
      setFacts(facts)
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
  }, [sku, revision])

  const refresh = useCallback(() => request({ action: 'read', sku, revision }), [request, sku, revision])
  useEffect(() => {
    // Only the committed selection should issue a read, including during Strict Mode remounts.
    let mounted = true
    queueMicrotask(() => { if (mounted) void refresh() })
    return () => {
      mounted = false
      active.current?.abort()
    }
  }, [refresh])

  // Saved local jobs cannot resume on OpenAI. Only poll for active work.
  useEffect(() => {
    if (!state || busy || error) return
    const waiting = state.drafts.some(d => !d.proposal && (d.engine === 'openai' || d.engine === 'openai_prompt'))
    if (!state.pending.length && !waiting) return
    const timer = window.setTimeout(() => void refresh(), 1000)
    return () => window.clearTimeout(timer)
  }, [state, busy, error, refresh])

  async function change(command: WithoutVersion<Change>) {
    setBusy(true)
    setNotice('')
    return request({ ...command, sku, revision, version: state!.version })
  }

  return { state, facts, change, busy, error, notice, refresh }
}
