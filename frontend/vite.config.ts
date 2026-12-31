import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The browser build must never load local service credentials.
  envDir: false,
  plugins: [react()],
  // Hot reload stays optional. API traffic still goes to the Docker gateway.
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:5173', changeOrigin: true } },
  },
  test: {
    // Backend tests belong to the Docker test project, never this host runner.
    include: ['src/**/*.test.{ts,tsx}', 'tests/agent-boundaries.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{js,jsx,ts,tsx}', '../shared/**/*.ts'],
      allowExternal: true,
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
