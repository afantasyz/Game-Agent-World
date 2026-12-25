import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist/ui' },
  server: { host: '127.0.0.1' },
  optimizeDeps: { include: ['pixi.js', 'pixi.js/unsafe-eval', 'lucide-react'] },
})
