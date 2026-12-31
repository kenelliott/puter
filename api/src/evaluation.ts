import { json } from 'node:stream/consumers'
import { z } from 'zod'
import { analyze, committedCents, visionSettings, type Provider, type Transport } from './openai.ts'
import { inspectMixer } from './mixer-rubric.ts'
import { prepareCopies } from './photos.ts'
import { visionRequest } from './vision.ts'
import type { VisionRun } from '../../shared/listing.ts'

const evaluation = z.strictObject({
  reviewedForExternalAnalysis: z.literal(true),
  settings: visionSettings,
  images: z.array(z.string().max(16 * 1024 * 1024)).length(4),
  compareViews: z.boolean().default(false),
})

/** Compare the designated mixer views without giving the model any ground truth or access to inventory. */
export async function evaluateMixer(input: unknown, send: Transport) {
  const { settings, images, compareViews } = evaluation.parse(input)
  const copies = await prepareCopies(images)
  return compareMixer(copies, compareViews, { settings, send })
}

/** The offline exercise injects a local replay after normalization. It never assumes consent to transmit. */
export async function compareMixer(copies: Buffer[], compareViews: boolean, provider: Provider) {
  if (copies.length !== 4) throw new Error('Expected four mixer views')
  const cases = [{ name: 'full', order: [1, 2, 3, 4] }]
  if (compareViews) cases.push(
    { name: 'front', order: [2] },
    { name: 'without-markings', order: [1, 2, 4] },
    { name: 'reversed', order: [4, 3, 2, 1] },
  )
  const runs: VisionRun[] = []
  const reports = []
  for (const { name, order } of cases) {
    const request = visionRequest(order.map((photo) => copies[photo - 1]), '')
    const start = performance.now()
    const { run, analysis } = await analyze(provider, request, committedCents(runs), async () => true)
    runs.push(run)
    reports.push({
      name, order, run, latencyMs: Math.round(performance.now() - start),
      ...inspectMixer(analysis, order),
    })
    if (!analysis) break
  }
  const incomplete = reports.some(({ run }) => run.outcome !== 'completed')
  const flagged = reports.some(({ flags }) => flags.length)
  return {
    reports, committedCents: committedCents(runs),
    status: incomplete ? 'incomplete' : flagged ? 'review-flags' : 'no-flags',
  }
}

/** The interactive application and Compose targets never construct this transport. */
export function operatorTransport(target: unknown, secret: () => string | undefined, send: Transport): Transport {
  if (target !== 'operator-evaluation') throw new Error('Operator evaluation only')
  const token = secret()
  if (!token || /\s/.test(token)) throw new Error('Missing operator authorization')
  return (url, init) => {
    if (!['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/responses/input_tokens'].includes(url)) {
      throw new Error('Unexpected destination')
    }
    const headers = new Headers(init.headers)
    headers.set('Authorization', 'Bearer ' + token)
    return send(url, { ...init, method: 'POST', headers, redirect: 'error' })
  }
}

if (import.meta.main) {
  try {
    const send = operatorTransport(process.env.PUTER_TARGET, () => process.env.OPENAI_API_KEY, fetch)
    const report = await evaluateMixer(await json(process.stdin), send)
    console.log(JSON.stringify(report))
    if (report.status === 'incomplete') process.exitCode = 1
    if (report.status === 'review-flags') process.exitCode = 2
  } catch {
    console.error('Evaluation unavailable. Check operator access, the reviewed inputs and settings.')
    process.exitCode = 1
  }
}
