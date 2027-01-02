import { AsyncLocalStorage } from 'node:async_hooks'
import { channel } from 'node:diagnostics_channel'
import { z } from 'zod'
import { networkCode, simulatorDiagnostics, simulatorRuntime, type SimDraft, type SimulatorDiagnostics } from '../../shared/simulator.ts'

type Outcome = SimulatorDiagnostics['code']
type Event = 'queued' | 'claimed' | 'request' | 'sent' | 'headers' | 'result' | 'saved' | 'stale' | 'expired' | 'unavailable'
// The specific rule belongs in the local log only, never in a transcript or browser report.
const previewReason = z.enum([
  'private_terms', 'private_amount', 'invalid_precision', 'multiple_prices', 'below_floor',
  'below_offer', 'above_ask', 'offer_above_ask', 'missing_counter',
  'unapproved_price', 'unsafe_wording', 'missing_detail',
])
export type PreviewReason = z.infer<typeof previewReason>
const fields = simulatorDiagnostics.partial().extend({
  reason: previewReason.optional(),
  priorCounters: z.int().nonnegative().optional(),
  counterLimit: z.literal([1, 2]).optional(),
})
type LogFields = z.infer<typeof fields>
type ResultDetails = Pick<LogFields, 'replyChars' | 'networkCode' | 'reason' | 'priorCounters' | 'counterLimit'>

/** Only the random job ID, fixed labels and validated measurements can enter the worker log.
 * Never serialize a draft, fetch options, raw error, response or listing. */
export function logSimulation(job: string, event: Event, measurements: LogFields = {}) {
  const safe = fields.safeParse(measurements)
  if (!safe.success || !z.uuid().safeParse(job).success) return
  console.info(JSON.stringify({ component: 'simulator.chat', event, job, at: Date.now(), ...simulatorRuntime, ...safe.data }))
}

export class ChatError extends Error {
  code: Outcome
  networkCode?: SimulatorDiagnostics['networkCode']

  constructor(code: Outcome, error?: unknown) {
    super(code)
    this.code = code
    // Fetch wraps transport errors in a TypeError. Messages may contain arbitrary content.
    const details = z.object({ code: z.unknown(), cause: z.unknown() }).partial().safeParse(error).data
    const cause = z.object({ code: networkCode }).safeParse(details?.cause)
    this.networkCode = cause.success ? cause.data.code : networkCode.safeParse(details?.code).data
  }
}

const scope = new AsyncLocalStorage<ChatObserver>()
const created = channel('undici:request:create')
const sentBody = channel('undici:request:bodySent')

// Correlate by object identity only. A reused socket may emit bodySent outside
// the original async context. Never read headers, body or socket properties.
export async function observeUpload(observer: ChatObserver | undefined, send: () => Promise<Response>) {
  if (!observer) return send()
  let request: unknown
  function onCreate(event: unknown) {
    if (scope.getStore() === observer && event && typeof event === 'object' && 'request' in event) {
      request = event.request
    }
  }
  function onSent(event: unknown) {
    if (request && event && typeof event === 'object' && 'request' in event && event.request === request) {
      observer?.sent()
    }
  }
  created.subscribe(onCreate)
  sentBody.subscribe(onSent)
  try {
    return await scope.run(observer, send)
  } finally {
    sentBody.unsubscribe(onSent)
    created.unsubscribe(onCreate)
  }
}

const elapsed = (start: number) => Math.max(0, Date.now() - start)
const count = z.int().nonnegative().optional().catch(undefined)
const timing = count.transform(value => value === undefined ? undefined : Math.round(value / 1_000_000))
// Ollama reports nanoseconds. Missing or malformed optional metrics must not spoil a valid reply.
const usage = z.object({
  load_duration: timing, prompt_eval_duration: timing, eval_duration: timing,
  prompt_eval_count: count, eval_count: count,
})

/** One observer per attempt. The adapter gets no reference to the conversation or job state. */
export function observeChat({ job, requested }: SimDraft) {
  const queueMs = elapsed(requested)
  let stats: Partial<SimulatorDiagnostics> = { queueMs }
  let started: number | undefined
  return {
    request(stage: NonNullable<SimulatorDiagnostics['stage']>, turns: number, requestBytes: number) {
      started = Date.now()
      // Do not attribute the first call's status, timings or token counts to a failed second call.
      stats = { stage, queueMs, turns, requestBytes }
      logSimulation(job, 'request', stats)
    },
    sent() {
      if (started !== undefined) stats.sentMs = elapsed(started)
      logSimulation(job, 'sent', stats)
    },
    headers(status: number) {
      if (started !== undefined) stats.headersMs = elapsed(started)
      if (status >= 100 && status <= 599) stats.status = status
      logSimulation(job, 'headers', stats)
    },
    usage(value: unknown) {
      const metrics = usage.safeParse(value)
      if (!metrics.success) return
      stats.loadMs = metrics.data.load_duration
      stats.promptMs = metrics.data.prompt_eval_duration
      stats.generationMs = metrics.data.eval_duration
      stats.promptTokens = metrics.data.prompt_eval_count
      stats.generatedTokens = metrics.data.eval_count
    },
    finish(code: Outcome, details: ResultDetails = {}): SimulatorDiagnostics {
      const { replyChars, networkCode, ...logOnly } = details
      const result = { ...stats, code, elapsedMs: elapsed(requested), replyChars, networkCode,
        requestMs: started === undefined ? undefined : elapsed(started) }
      logSimulation(job, 'result', { ...result, ...logOnly })
      return result
    },
  }
}

export type ChatObserver = Pick<ReturnType<typeof observeChat>, 'request' | 'sent' | 'headers' | 'usage'>
