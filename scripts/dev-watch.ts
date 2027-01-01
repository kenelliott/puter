import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

// Poll metadata on the two small read-only mounts. Native Linux file notifications
// can miss saves made by Windows editors through Docker Desktop.
export function sourceVersion(directories: string[]) {
  const files: string[] = []
  function scan(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ['node_modules', 'secrets', 'backups', 'pgdata', 'uploads'].includes(entry.name)) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) scan(path)
      if (!entry.isFile() || !entry.name.endsWith('.ts') || entry.name.includes('.env.')) continue
      // An editor may replace the file between readdir and stat.
      const stat = statSync(path, { throwIfNoEntry: false })
      if (stat) files.push(path + ':' + stat.mtimeMs + ':' + stat.size)
    }
  }
  directories.forEach(scan)
  return files.sort().join('\n')
}

/** Coalesce a burst of saves and wait for the old process to release its port or job. */
export async function watchService(
  start: () => ReturnType<typeof spawn>, version: () => string, shutdown: AbortSignal, interval = 500,
) {
  while (!shutdown.aborted) {
    const initial = version()
    let pending = initial
    let restarting = false
    const child = start()
    const stop = () => { if (!child.killed) child.kill('SIGTERM') }
    shutdown.addEventListener('abort', stop, { once: true })
    const timer = setInterval(() => {
      if (restarting || shutdown.aborted) return
      const current = version()
      if (current !== initial && current === pending) {
        restarting = true
        stop()
      }
      pending = current
    }, interval)
    try {
      const [code] = await once(child, 'exit')
      // Preserve Compose's on-failure recovery for an unexpected worker crash.
      if (!restarting && !shutdown.aborted) return code ?? 1
    } finally {
      clearInterval(timer)
      shutdown.removeEventListener('abort', stop)
    }
  }
  return 0
}

if (import.meta.main) {
  const service = process.argv[2]
  if (!existsSync('/.dockerenv') || process.env.PUTER_TARGET !== 'dev' ||
      (service !== 'server' && service !== 'worker' && service !== 'assistant')) throw new Error('Use the Docker development stack')
  const shutdown = new AbortController()
  process.once('SIGTERM', () => shutdown.abort())
  process.once('SIGINT', () => shutdown.abort())
  process.exitCode = await watchService(
    () => spawn(process.execPath, ['src/' + service + '.ts'], { stdio: 'inherit' }),
    () => sourceVersion(['src', '../shared']),
    shutdown.signal,
  )
}
