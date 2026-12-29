import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    exclude: ['onnxruntime-web', '@ffmpeg/ffmpeg'],
  },
  resolve: {
    conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm'],
  },
  worker: {
    format: 'es',
  },
  build: {
    // Bundle both engines independently while the UI exposes only image editing.
    rolldownOptions: {
      input: {
        app: 'index.html',
        engine: 'src/engine/inpaintEngine.ts',
        'video-engine': 'src/engine/videoEngine.ts',
      },
      preserveEntrySignatures: 'strict',
      output: {
        entryFileNames: (entry) =>
          entry.name === 'app' ? 'assets/[name]-[hash].js' : 'assets/[name].js',
      },
    },
  },
})
