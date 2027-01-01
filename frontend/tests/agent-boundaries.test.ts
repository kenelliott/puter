import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import config from '../vite.config.ts'
import docker from '../vite.docker.ts'

// Keep the checks scoped to the whole repository when Vitest runs inside frontend/.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

it('disables environment file loading in the frontend', () => {
  expect(config.envDir).toBe(false)
  expect(docker.envDir).toBe(false)
})

it('uses polling behind the gateway only in Docker and keeps the optional host proxy separate', () => {
  expect(docker.server).toMatchObject({
    host: '0.0.0.0', port: 5173, strictPort: true, cors: false,
    watch: { usePolling: true, followSymlinks: false },
  })
  expect(docker.server?.proxy).toBeUndefined()
  expect(config.server).toMatchObject({
    host: '127.0.0.1', port: 5174, proxy: { '/api': { target: 'http://127.0.0.1:5173', ws: true } },
  })
})

it('ignores sensitive filenames in the root and nested projects', () => {
  // These are hypothetical paths. No environment files are created or read.
  const paths = [
    '.env', '.env.development', 'api/.env.production.local', 'docker/test.env',
    'docker/dev.env.backup', 'secrets/token', 'api/credentials.key', 'db/pgdata/PG_VERSION',
    'backups/marketplace.dump', 'uploads/item.jpg',
  ]
  const ignored = execFileSync('git', ['check-ignore', '--no-index', '-z', '--stdin'], {
    input: paths.join('\0') + '\0',
    cwd: repoRoot,
    encoding: 'utf8',
  })
  expect(ignored.split('\0').filter(Boolean)).toEqual(paths)
})

it('rejects private files forced into the Git index', () => {
  // Check names only, including files already tracked before ignore rules changed.
  const protectedPatterns = [
    '.env*', '*.env', '*.env.*', '*.pem', '*.key', '*.p12', '*.pfx', '*.dump',
    '*.sql.gz', 'secrets/**', 'pgdata/**', 'backups/**', 'uploads/**',
  ]
  const matches = execFileSync('git', [
    'ls-files', '--cached', '-z', '--',
    ...protectedPatterns.map((pattern) => ':(glob,icase)**/' + pattern),
  ], { cwd: repoRoot })
  expect(matches.length, 'Remove sensitive paths from the Git index before continuing').toBe(0)
})
