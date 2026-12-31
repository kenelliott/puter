import { connect, prepare } from './database.ts'
import { z } from 'zod'

export async function manage(command: unknown, mode: unknown) {
  const action = z.enum(['migrate', 'seed', 'setup', 'status', 'diff']).parse(command)
  const target = z.enum(['dev', 'test']).parse(mode)
  const pool = await connect(target)
  try {
    await prepare(pool, target, action)
    console.log('Completed', action, 'for', target)
  } finally {
    await pool.end()
  }
}

if (import.meta.main) await manage(process.argv[2], process.env.PUTER_TARGET)
