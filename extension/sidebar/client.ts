import { z } from 'zod'
import type { EdgeCommand } from '../../shared/edge'

export const ok = z.strictObject({ ok: z.literal(true) })
export type Failure = 'Pair required' | 'Unavailable' | 'Selection changed'
export function reason(error: unknown): Failure {
  return error === 403 ? 'Pair required' : error === 409 || error === 404 ? 'Selection changed' : 'Unavailable'
}

/** Parse responses again at the display boundary, including after an API upgrade. */
export async function call<T>(command: EdgeCommand, schema: z.ZodType<T>): Promise<T> {
  const { status, data } = await chrome.runtime.sendMessage(command)
  if (status !== 200) throw status
  return schema.parse(data)
}
