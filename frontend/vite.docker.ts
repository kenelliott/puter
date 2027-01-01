import { defineConfig } from 'vite'
import base from './vite.config.ts'

// Only the gateway publishes a port. It also handles /api, including the listing WebSocket.
export default defineConfig({
  envDir: base.envDir,
  plugins: base.plugins,
  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    cors: false,
    // Docker Desktop may not forward Windows filesystem events to Linux.
    watch: { usePolling: true, interval: 350, followSymlinks: false },
  },
})
