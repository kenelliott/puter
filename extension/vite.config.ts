import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  envDir: false,
  plugins: [react()],
  build: {
    modulePreload: false,
    rolldownOptions: {
      input: { sidebar: 'index.html', background: 'background/worker.ts' },
      output: { entryFileNames: '[name].js' },
    },
  },
  test: {
    include: ['tests/**/*.test.{ts,tsx}'],
    environment: 'jsdom',
    coverage: {
      provider: 'v8', allowExternal: true,
      include: ['{sidebar,background,adapters}/**/*.{ts,tsx}', '../shared/edge.ts'],
      thresholds: { lines: 90, branches: 90, functions: 90, statements: 90 },
    },
  },
})
