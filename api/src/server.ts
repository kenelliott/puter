import { buildApp } from './app.ts'
import { connect, prepare, target } from './database.ts'
import { devAnalysisEnabled } from './openai.ts'
import { compsEnabled } from './comps.ts'

export async function start(mode: unknown, port: number, toggle?: string, compsToggle?: string) {
  const validated = target.parse(mode)
  const openai = devAnalysisEnabled(validated, toggle)
  const comps = compsEnabled(validated, openai, compsToggle)
  const pool = await connect(validated)
  const app = buildApp(pool, undefined, undefined, openai, comps)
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
  const app = await start(process.env.PUTER_TARGET, 3000, process.env.PUTER_IMAGE_ANALYSIS, process.env.PUTER_COMPS_API)
  process.once('SIGTERM', () => void app.close())
  process.once('SIGINT', () => void app.close())
}
