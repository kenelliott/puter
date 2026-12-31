import { defineConfig } from 'prisma/config'
import { databaseName } from './src/database.ts'

const db = databaseName(process.env.PUTER_TARGET)
export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations', seed: 'node src/manage.ts seed' },
  datasource: { url: `postgresql://${db}_app:local-${db}@db:5432/${db}` },
})
