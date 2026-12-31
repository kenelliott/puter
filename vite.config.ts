import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The browser build must never load local service credentials.
  envDir: false,
  plugins: [react()],
  test: {
    // Backend tests belong to the Docker test project, never this host runner.
    include: ['src/**/*.test.{ts,tsx}', 'tests/agent-boundaries.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx,ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/*.d.ts'],
      thresholds: {
        lines: 90,
        branches: 90,
        functions: 90,
        statements: 90,
      },
    },
  },
})
