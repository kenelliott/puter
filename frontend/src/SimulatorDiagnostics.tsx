import { useState } from 'react'
import { simulatorRuntime, type SimulatorDiagnostics } from '../../shared/simulator'

export function DiagnosticReport({ job, report }: { job: string; report: SimulatorDiagnostics }) {
  const [copy, setCopy] = useState<'ready' | 'copied' | 'manual'>('ready')
  // Copy only the validated diagnostic fields, never the surrounding draft or listing.
  const output = JSON.stringify({ job, ...simulatorRuntime, ...report }, null, 2)
  async function copyReport() {
    try {
      await navigator.clipboard.writeText(output)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }
  return <details className="sim-diagnostics">
    <summary>AI diagnostics</summary>
    <pre aria-label="AI diagnostic report" tabIndex={0}>{output}</pre>
    <button className="sim-link" onClick={() => void copyReport()}>Copy diagnostics</button>
    <span role="status">{copy === 'copied' ? 'Copied' : copy === 'manual' ? 'Select the report to copy it manually.' : ''}</span>
  </details>
}
