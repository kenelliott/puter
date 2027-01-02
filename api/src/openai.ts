import { createHash } from 'node:crypto'
import { z } from 'zod'
import { openAI } from '../../shared/openai.ts'
import { draftAiLimitCents, type Analysis, type VisionRun } from '../../shared/listing.ts'
import { specificationSearch, type ModelLookup } from './specifications.ts'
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
type ProposalRequest = Pick<Request, 'instructions' | 'input'> & {
  text: { format: { type: string; name: string; strict: boolean; schema: object } }
}
export type Transport = (url: string, init: RequestInit) => Promise<Response>
export type Provider = { settings: Settings; send: Transport }

export function devAnalysisEnabled(target: unknown, value: unknown) {
  const enabled = z.enum(['true', 'false']).default('false').parse(value) === 'true'
  if (enabled && target !== 'dev') throw new Error('Image analysis requires the development target')
  return enabled
}

/** Attach authorization only to the two fixed provider operations, never redirects. */
export function authenticatedTransport(token: string | undefined, send: Transport): Transport {
  if (!token || /\s/.test(token)) throw new Error('Missing OpenAI authorization')
  return (url, init) => {
    if (![openAI.endpoint, openAI.endpoint + '/input_tokens'].includes(url)) {
      throw new Error('Unexpected destination')
    }
    const headers = new Headers(init.headers)
    headers.set('Authorization', 'Bearer ' + token)
    return send(url, { ...init, method: 'POST', headers, redirect: 'error' })
  }
}

/** The disabled worker never opens the secret. Tests supply an in-memory transport. */
export function devProvider(target: unknown, toggle: unknown, secret: () => string, send: Transport): Provider | undefined {
  if (!devAnalysisEnabled(target, toggle)) return undefined
  return {
    // Leave 30 seconds of the two-minute worker claim for local processing and the result commit.
    settings: visionSettings.parse({ model: openAI.model, limitCents: draftAiLimitCents, timeoutMs: 90000 }),
    send: authenticatedTransport(secret(), send),
  }
}

const inputCount = z.object({ input_tokens: z.int().positive().max(1_100_000) })
const usage = inputCount.extend({ output_tokens: z.int().min(0).max(32768) })

function estimate(model: Settings['model'], input: number, output: number) {
  const rate = rates[model]
  return Math.ceil((input * rate.input + output * rate.output) / 1_000_000)
}

export function committedCents(runs: VisionRun[]) {
  return runs.reduce((sum, run) => sum + run.costCents + run.heldCents, 0)
}

const providerLimits = new Map<string, VisionRun['limit']>([
  ['credit_balance_exhausted', 'credits'],
  ['organization_spend_limit_exceeded', 'organization'],
  ['project_spend_limit_exceeded', 'project'],
  ['api_key_spend_limit_exceeded', 'key'],
  ['organization_usage_limit_exceeded', 'usage'],
  ['insufficient_quota', 'quota'],
  ['rate_limit_exceeded', 'rate'],
  ['rate_limit_error', 'rate'],
  ['slow_down', 'rate'],
])
const providerFailure = z.object({ error: z.object({ code: z.string().nullish(), type: z.string().nullish() }) })

async function post(send: Transport, path: '' | '/input_tokens', body: object, signal: AbortSignal, run: VisionRun) {
  signal.throwIfAborted()
  const response = await send(openAI.endpoint + path, {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!response.ok) {
    run.providerStatus = response.status
    if (response.status === 429) {
      // Only retain a known category. Error messages may include private project or input details.
      const error = providerFailure.safeParse(await response.json().catch(() => null)).data?.error
      run.limit = providerLimits.get(error?.code ?? '') ?? providerLimits.get(error?.type ?? '')
    } else await response.body?.cancel()
    throw new Error('Provider unavailable')
  }
  const parsed: unknown = await response.json()
  signal.throwIfAborted()
  return parsed
}

/**
 * Count first, then persist a worst-case reservation before a single inference.
 * A lost response could still be billable. Keep its reservation across retries.
 * Only validated usage replaces a hold, even on a refused or malformed draft.
 */
export async function generateProposal<T>(
  provider: Provider, request: ProposalRequest | ModelLookup, spentCents: number,
  reserve: (run: VisionRun) => Promise<boolean>, parse: (result: unknown) => T, deadline?: AbortSignal,
): Promise<{ run: VisionRun; proposal: T | null }> {
  const settings = visionSettings.parse(provider.settings)
  const { model, limitCents, maxOutputTokens, timeoutMs } = settings
  // Search has a separate text-only input contract. Neither drafting prompt gets tools.
  const search = 'domain' in request
  const { input, instructions, text } = search ? specificationSearch(request) : request
  const payload = { model, input, instructions, text, ...(search && {
    tools: [{ type: 'web_search', search_context_size: 'low', filters: { allowed_domains: [request.domain] } }],
  }) }
  const searchOptions = search ? {
    tool_choice: 'required', max_tool_calls: 1, include: ['web_search_call.action.sources'],
  } : {}
  // The configured mini model is billed for one fixed 8k search block plus a one-cent call.
  const cost = (tokens: number, output: number) => search
    ? 1 + estimate(model, tokens + 8000, output) : estimate(model, tokens, output)
  const run: VisionRun = {
    ...(search && { purpose: 'specifications' as const }),
    ...('name' in text.format && text.format.name === 'sale_relevance' && { purpose: 'scoring' as const }),
    ...('name' in text.format && text.format.name === 'product_label' && { purpose: 'label' as const }),
    model, promptVersion: createHash('sha256').update(JSON.stringify({ instructions, text })).digest('hex').slice(0, 16),
    inputTokens: 0, outputTokens: 0, costCents: 0, heldCents: 0, outcome: 'budget',
  }
  const failed = { run, proposal: null }
  if (search && model !== 'gpt-4.1-mini-2025-04-14') return failed
  if (spentCents >= limitCents) return failed
  const timer = AbortSignal.timeout(timeoutMs)
  const signal = deadline ? AbortSignal.any([deadline, timer]) : timer
  try {
    const count = inputCount.parse(await post(provider.send, '/input_tokens', payload, signal, run))
    const ceiling = cost(count.input_tokens, maxOutputTokens)
    if (ceiling + spentCents > limitCents) return failed
    run.outcome = 'pending'
    run.heldCents = ceiling
    if (!await reserve({ ...run })) {
      run.outcome = 'expired'
      run.heldCents = 0
      return failed
    }
    const result = await post(provider.send, '', { ...payload, ...searchOptions, store: false, max_output_tokens: maxOutputTokens }, signal, run)
    run.outcome = 'invalid'
    const measured = z.object({ usage }).parse(result).usage
    run.inputTokens = measured.input_tokens
    run.outputTokens = measured.output_tokens
    run.costCents = cost(run.inputTokens, run.outputTokens)
    run.heldCents = 0
    if (run.costCents > ceiling || run.outputTokens > maxOutputTokens) return failed
    const proposal = parse(result)
    run.outcome = 'completed'
    return { run, proposal }
  } catch {
    // Suppress provider error bodies, which may echo sensitive input.
    if (run.outcome !== 'invalid') {
      run.failedRequest = run.outcome === 'pending' ? 'generation' : 'count'
      run.outcome = signal.aborted ? 'timeout' : 'provider'
    }
    return failed
  }
}

export async function analyze(
  provider: Provider, request: Request, spentCents: number, reserve: (run: VisionRun) => Promise<boolean>,
): Promise<{ run: VisionRun; analysis: Analysis | null }> {
  const { run, proposal } = await generateProposal(provider, request, spentCents, reserve,
    (result) => readAnalysis(result, request.input[0].content.length - 1))
  return { run, analysis: proposal }
}
