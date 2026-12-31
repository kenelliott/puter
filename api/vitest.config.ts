import { defineConfig } from 'vitest/config'

export default defineConfig({
  envDir: false,
  test: {
    fsModuleCache: false,
    hookTimeout: 60000,
    testTimeout: 30000,
    coverage: {
      provider: 'v8',
      reportsDirectory: '/tmp/puter-coverage',
      include: ['src/**/*.ts', '../shared/**/*.ts', 'tests/evaluation.ts', 'tests/mixer-rubric.ts'],
      allowExternal: true,
      thresholds: { lines: 90, branches: 90, statements: 90, functions: 90 },
    },
  },
})
