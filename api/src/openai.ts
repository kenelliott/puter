import { createHash } from 'node:crypto'
import { z } from 'zod'
import type { Analysis, VisionRun } from '../../shared/listing.ts'
import { readAnalysis, type visionRequest } from './vision.ts'

// Standard USD cents per million tokens. Price all inputs at the uncached rate.
const rates = {
  'gpt-4.1-mini-2025-04-14': { input: 40, output: 160 },
  'gpt-4.1-2025-04-14': { input: 200, output: 800 },
}
export const visionSettings = z.strictObject({
  model: z.enum(['gpt-4.1-mini-2025-04-14', 'gpt-4.1-2025-04-14']),
  limitCents: z.int().min(1).max(1000),
  maxOutputTokens: z.int().min(256).max(8192).default(2048),
  timeoutMs: z.int().min(1000).max(90000).default(45000),
})
type Settings = z.infer<typeof visionSettings>
type Request = ReturnType<typeof visionRequest>
export type Transport = (url: string, init: RequestInit) => Promise<Response>
export type Provider = { settings: Settings; send: Transport }

const inputCount = z.object({ input_tokens: z.int().positive().max(1_100_000) })
const usage = inputCount.extend({ output_tokens: z.int().min(0).max(32768) })

function estimate(model: Settings['model'], input: number, output: number) {
  const rate = rates[model]
  return Math.ceil((input * rate.input + output * rate.output) / 1_000_000)
}

export function committedCents(runs: VisionRun[]) {
  return runs.reduce((sum, run) => sum + run.costCents + run.heldCents, 0)
}

async function post(send: Transport, path: '' | '/input_tokens', body: object, signal: AbortSignal) {
  signal.throwIfAborted()
  const response = await send('https://api.openai.com/v1/responses' + path, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error('Provider unavailable')
  const parsed: unknown = await response.json()
  signal.throwIfAborted()
  return parsed
}

/**
 * Count first, then persist a worst-case reservation before a single inference.
 * A lost response could still be billable. Keep its reservation across retries.
 * Only validated usage replaces a hold, even on a refused or malformed draft.
 */
export async function analyze(
  provider: Provider, request: Request, spentCents: number,
  reserve: (run: VisionRun) => Promise<boolean>,
): Promise<{ run: VisionRun; analysis: Analysis | null }> {
  const settings = visionSettings.parse(provider.settings)
  const { model, limitCents, maxOutputTokens, timeoutMs } = settings
  const { input, instructions, text } = request
  const payload = { model, input, instructions, text }
  const run: VisionRun = {
    model, promptVersion: createHash('sha256').update(JSON.stringify({ instructions, text })).digest('hex').slice(0, 16),
    inputTokens: 0, outputTokens: 0, costCents: 0, heldCents: 0, outcome: 'budget',
  }
  const failed = { run, analysis: null }
  if (spentCents >= limitCents) return failed
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const count = inputCount.parse(await post(provider.send, '/input_tokens', payload, signal))
    const ceiling = estimate(model, count.input_tokens, maxOutputTokens)
    if (ceiling + spentCents > limitCents) return failed
    run.outcome = 'pending'
    run.heldCents = ceiling
    if (!await reserve({ ...run })) {
      run.outcome = 'expired'
      run.heldCents = 0
      return failed
    }
    const result = await post(provider.send, '', { ...payload, store: false, max_output_tokens: maxOutputTokens }, signal)
    run.outcome = 'invalid'
    const measured = z.object({ usage }).parse(result).usage
    run.inputTokens = measured.input_tokens
    run.outputTokens = measured.output_tokens
    run.costCents = estimate(model, run.inputTokens, run.outputTokens)
    run.heldCents = 0
    if (run.costCents > ceiling || run.outputTokens > maxOutputTokens) return failed
    const analysis = readAnalysis(result, input[0].content.length - 1)
    run.outcome = 'completed'
    return { run, analysis }
  } catch {
    // Suppress provider error bodies, which may echo sensitive input.
    if (run.outcome !== 'invalid') run.outcome = signal.aborted ? 'timeout' : 'provider'
    return failed
  }
}
