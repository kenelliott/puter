import { json } from 'node:stream/consumers'
import { z } from 'zod'
import { analyze, committedCents, visionSettings, type Transport } from './openai.ts'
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
    const { run, analysis } = await analyze({ settings, send }, request, committedCents(runs), async () => true)
    runs.push(run)
    const copy = [analysis?.draft?.title, analysis?.draft?.description, analysis?.observation,
      ...(analysis?.evidence?.map((entry) => entry.detail) ?? [])].join(' ')
    // Only bounded metrics reach stdout. Never print raw draft text, labels, notes or error bodies.
    reports.push({
      name, order, run, latencyMs: Math.round(performance.now() - start),
      matchesBrand: analysis?.brand.toLowerCase() === 'kitchenaid',
      matchesCategory: /mixer/i.test(analysis?.category ?? ''),
      assertedModel: !!analysis?.model,
      askedForModel: !!analysis && !analysis.model && /model/i.test(analysis.question),
      mentionsCapacity: /\b5[ -]?(?:qt|quart)/i.test(copy),
      mentionsPower: /\b325[ -]?w/i.test(copy),
      reportedWear: !!analysis?.draft?.defects,
      evidencePhotos: analysis?.evidence?.map((entry) => order[entry.photo - 1]) ?? [],
    })
    if (!analysis) break
  }
  return { reports, committedCents: committedCents(runs) }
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
    if (report.reports.some(({ run }) => run.outcome !== 'completed')) process.exitCode = 1
  } catch {
    console.error('Evaluation unavailable. Check operator access, the reviewed inputs and settings.')
    process.exitCode = 1
  }
}
