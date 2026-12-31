import { buildApp } from './app.ts'
import { connect, prepare, target } from './database.ts'

export async function start(mode: unknown, port: number) {
  const validated = target.parse(mode)
  const pool = await connect(validated)
  const app = buildApp(pool)
  app.addHook('onClose', async () => pool.end())
  try {
    await prepare(pool, validated)
    await app.listen({ host: '0.0.0.0', port })
    return app
  } catch (error) {
    await app.close()
    throw error
  }
}

if (import.meta.main) {
  const app = await start(process.env.PUTER_TARGET, 3000)
  process.once('SIGTERM', () => void app.close())
  process.once('SIGINT', () => void app.close())
}
