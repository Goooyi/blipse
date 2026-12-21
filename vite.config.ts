import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: { outDir: 'dist/web', emptyOutDir: true, assetsInlineLimit: 0, chunkSizeWarningLimit: 2000, minify: false, sourcemap: false },
  server: { proxy: { '/api': 'http://localhost:8787', '/media': 'http://localhost:8787', '/mcp': 'http://localhost:8787' } },
})
