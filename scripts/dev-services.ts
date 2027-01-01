import { lstatSync, readFileSync } from 'node:fs'
import { z } from 'zod'

const preference = z.enum(['demo', 'vision', 'live'])
const toggle = z.enum(['true', 'false']).optional()
const switches = z.strictObject({ PUTER_IMAGE_ANALYSIS: toggle, PUTER_COMPS_API: toggle })

// A single local mode name, never a path, endpoint, credential or set of environment assignments.
function readPreference() {
  const file = new URL('../puter-services.local', import.meta.url)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 32) throw new Error('Invalid puter-services.local file')
  return readFileSync(file, 'utf8')
}

/** Resolve only a dev startup. Explicit switches last one launch and cannot enable pricing alone. */
export function developmentServices(
  action: string, flags: Partial<Record<keyof z.infer<typeof switches>, string>>, read = readPreference,
) {
  if (action !== 'up') return { PUTER_IMAGE_ANALYSIS: 'false', PUTER_COMPS_API: 'false' } as const
  const mode = preference.safeParse(read()?.trim() ?? 'demo')
  if (!mode.success) throw new Error('Expected demo, vision or live in puter-services.local')
  const parsed = switches.safeParse(flags)
  if (!parsed.success) throw new Error('Set development service switches to true or false.')
  const vision = parsed.data.PUTER_IMAGE_ANALYSIS ?? (mode.data === 'demo' ? 'false' : 'true')
  const comps = parsed.data.PUTER_COMPS_API ?? (vision === 'true' && mode.data === 'live' ? 'true' : 'false')
  if (comps === 'true' && vision !== 'true') throw new Error('CompsAPI requires development image analysis.')
  return { PUTER_IMAGE_ANALYSIS: vision, PUTER_COMPS_API: comps }
}
