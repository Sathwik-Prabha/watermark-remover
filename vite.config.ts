import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    exclude: ['onnxruntime-web'],
  },
  resolve: {
    conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm'],
  },
  worker: {
    format: 'es',
  },
  build: {
    // Build the worker and its assets even while the UI is a placeholder.
    rolldownOptions: {
      input: { app: 'index.html', engine: 'src/engine/inpaintEngine.ts' },
      preserveEntrySignatures: 'strict',
      output: {
        entryFileNames: (entry) =>
          entry.name === 'engine' ? 'assets/engine.js' : 'assets/[name]-[hash].js',
      },
    },
  },
})
