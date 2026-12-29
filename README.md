# Image Watermark Remover

A Vite, React, TypeScript, and Tailwind CSS v4 scaffold with browser-only inpainting. The current app is a placeholder for the canvas UI. The engine runs ONNX Runtime Web in a dedicated worker. It requires no backend, paid API, or image upload.

## Development

```sh
npm ci
npm run dev
npm run build
npm run preview
```

Use a current browser with module workers, OffscreenCanvas, and WebAssembly SIMD. Use HTTPS or localhost for WebGPU and persistent model caching.

## Model and engine

The default URL points to the [official MI-GAN v2 ONNX pipeline](https://github.com/Picsart-AI-Research/MI-GAN#for-developers). The first use downloads the model. The worker reuses its ONNX session and stores the model in browser Cache Storage when available. Clearing site data or changing the model URL can trigger another download. See the [upstream model terms](https://github.com/Picsart-AI-Research/MI-GAN#pre-trained-weights) for usage and redistribution.

Set `VITE_INPAINT_MODEL_URL` in `.env.local` before running Vite to host a copy elsewhere. Use a versioned URL that serves the MI-GAN v2 pipeline with the `image`, `mask`, and `result` tensor names and dynamic NCHW uint8 inputs and output. Cross-origin hosting requires CORS. The production build includes the engine, worker, and runtime assets.

Import `inpaintEngine` from `src/engine/inpaintEngine.ts`. Call `init(onProgress)` to warm up the model or call `removeWatermark({ originalImage, maskCanvas, featherPx }, onProgress)` to load it on demand. Progress is reported on a 0–1 scale. The mask canvas uses white for removal and black or transparent for unmasked pixels. The worker scales mask coordinates to the decoded image dimensions if needed.

The worker tries WebGPU first and falls back to WASM. The export keeps the decoded image dimensions and original PNG, JPEG, or WebP format. Feathering defaults to 3 pixels and stays inside the selection. The compositor preserves all unmasked canvas pixels. PNG encoding is lossless. JPEG and WebP exports request quality 0.98, and their lossy encoders can change unmasked pixels in the encoded file. Canvas export re-encodes the image without the original file metadata. An empty mask returns the original file as-is.
