import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'assistant-dev-token',
    apply: 'serve',
    transformIndexHtml() {
      const token = process.env.LIVE_ASSISTANT_DEV_TOKEN
      if (!token) return []
      return [{ tag: 'script', children: `window.__ASSISTANT_TOKEN__=${JSON.stringify(token)}`, injectTo: 'head-prepend' }]
    },
  }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: Number(process.env.FRONTEND_PORT || 5173), strictPort: true, proxy: { '/api': { target: process.env.VITE_API_TARGET || 'http://127.0.0.1:8765', changeOrigin: true } } },
})
