import { lstatSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// Read one literal assignment from the user-approved local source. No expansion or sourcing.
function devKey() {
  const directory = fileURLToPath(new URL('../.env/', import.meta.url))
  const path = fileURLToPath(new URL('../.env/prd.env', import.meta.url))
  if (!lstatSync(directory).isDirectory()) throw new Error()
  const file = lstatSync(path)
  if (!file.isFile() || file.nlink !== 1 || file.size > 65536) throw new Error()
  return readFileSync(path, 'utf8')
}

/** Only a deliberately enabled dev startup can access the key. Never echo parser errors. */
export function visionOverride(action, toggle, read = devKey) {
  if (action !== 'up' || toggle === undefined || toggle === 'false') return undefined
  if (toggle !== 'true') throw new Error('Set PUTER_IMAGE_ANALYSIS to true or false.')
  return literal(read, 'OPENAI_API_KEY')
}

export function compsOverride(action, toggle, vision, read = devKey) {
  if (action !== 'up' || toggle === undefined || toggle === 'false') return undefined
  if (toggle !== 'true' || !vision) throw new Error('CompsAPI requires opt-in development image analysis.')
  return literal(read, 'COMPS_API_KEY')
}

function literal(read, name) {
  try {
    const assignment = new RegExp('^\\s*(?:export\\s+)?' + name + '\\s*=')
    const assignments = read().split(/\r?\n/).filter((line) => assignment.test(line))
    if (assignments.length !== 1) throw new Error()
    const match = assignments[0].match(/^[^=]+=\s*(["']?)([A-Za-z0-9._-]+)\1\s*(?:#.*)?$/)
    if (!match) throw new Error()
    return match[2]
  } catch {
    throw new Error('Development startup requires one readable literal ' + name + ' assignment.')
  }
}
