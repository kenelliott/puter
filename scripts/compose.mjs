import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { photoInput } from './photo-input.mjs'
import { developmentServices } from './dev-services.ts'
import { compsOverride, visionOverride } from './dev-vision.mjs'

const action = process.argv[2]
const databaseTask = ['status', 'migrate', 'seed', 'setup', 'diff', 'generate'].includes(action)
const photoTask = action === 'photos' || action === 'compare-photos'
if (!databaseTask && !photoTask && !['up', 'down', 'test'].includes(action)) throw new Error('Unknown Compose task')

const testing = action === 'test' || photoTask
const project = testing ? 'puter-test-' + randomUUID() : 'puter-dev'
const file = testing ? 'docker-compose.test.yml' : 'docker-compose.yml'
const socket = process.platform === 'win32'
  ? 'npipe:////./pipe/dockerDesktopLinuxEngine'
  : 'unix:///var/run/docker.sock'

// Pin the local development daemon. Do not inherit remote targets, overrides or secrets.
const env = { COMPOSE_DISABLE_ENV_FILE: '1' }
const files = ['-f', file]
const services = developmentServices(action, {
  PUTER_IMAGE_ANALYSIS: process.env.PUTER_IMAGE_ANALYSIS,
  PUTER_COMPS_API: process.env.PUTER_COMPS_API,
})
const visionKey = visionOverride(action, services.PUTER_IMAGE_ANALYSIS)
const compsKey = compsOverride(action, services.PUTER_COMPS_API, Boolean(visionKey))
if (action === 'up') {
  const mode = compsKey ? 'OpenAI listings, scoring and replies with CompsAPI pricing' : visionKey ? 'OpenAI listings and replies' : 'Local demo only'
  console.log('Starting puter-dev with hot reload. Selected services: ' + mode)
}
if (visionKey) {
  files.push('-f', 'docker-compose.vision.yml')
  env.PUTER_VISION_KEY = visionKey
}
if (compsKey) {
  files.push('-f', 'docker-compose.comps.yml')
  env.PUTER_COMPS_KEY = compsKey
}
for (const key of ['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA']) {
  if (process.env[key]) env[key] = process.env[key]
}

// An existing IDE terminal may predate Docker Desktop's per-user PATH update.
if (process.platform === 'win32' && env.LOCALAPPDATA) {
  const bin = join(env.LOCALAPPDATA, 'Programs', 'DockerDesktop', 'resources', 'bin')
  env.PATH = bin + ';' + env.PATH
}

function compose(...args) {
  // Only the disposable offline check gets photo bytes, never a host directory mount.
  const input = photoTask && args[0] === 'run' ? photoInput() : undefined
  const result = spawnSync('docker', ['--host', socket, 'compose', ...files, '-p', project, ...args], {
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    input,
    stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit',
    env,
  })
  if (result.error) throw result.error
  return result.status ?? 1
}

if (databaseTask) {
  // Always rebuild from the checked-out schema. No arbitrary shell or target arguments.
  process.exitCode = compose('build', 'api')
  if (!process.exitCode && action !== 'generate') {
    process.exitCode = compose('run', '--rm', '-T', 'api', 'node', 'src/manage.ts', action)
  }
} else if (testing) {
  try {
    if (photoTask) {
      const mode = action === 'compare-photos' ? 'compare' : 'prepare'
      process.exitCode = compose('build', 'tests') ||
        compose('run', '--rm', '--no-deps', '-T', 'tests', 'node', 'tests/photo-check.ts', mode)
    } else {
      process.exitCode = compose('up', '--build', '--exit-code-from', 'tests', '--abort-on-container-exit')
    }
  } finally {
    // Only this unique project is disposable. PostgreSQL lives in tmpfs.
    if (compose('down', '--volumes', '--rmi', 'local') !== 0) process.exitCode = 1
  }
} else {
  process.exitCode = action === 'up' ? compose('up', '--build', '--wait') : compose('down')
}
