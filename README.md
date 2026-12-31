# Watermark Remover

The app processes images in the browser with ONNX Runtime Web. The repository also exports a browser-only video engine using single-threaded FFmpeg WASM. Both engines run in workers. Neither requires a backend, paid API, or media upload.

## Development

```sh
npm ci
npm run dev
npm run build
npm run preview
```

Use a current browser with module workers, OffscreenCanvas, and WebAssembly SIMD. HTTPS or localhost enables WebGPU and persistent model caching.

## Image inpainting

Import `inpaintEngine` from `src/engine/inpaintEngine.ts`. Call `init(onProgress)` to warm up MI-GAN or pass `model: 'lama'` to `removeWatermark({ originalImage, maskCanvas, featherPx, model }, onProgress)` to load LaMa on demand. Use white to mark removal and black or transparency for unmasked pixels. Each model is cached by URL and uses WebGPU with WASM fallback.

- `VITE_INPAINT_MODEL_URL` defaults to the [official MI-GAN v2 ONNX pipeline](https://github.com/Picsart-AI-Research/MI-GAN#for-developers). It accepts NCHW uint8 `image` and `mask` inputs, with 0 denoting a masked pixel, and returns a uint8 `result`. See the [upstream weights terms](https://github.com/Picsart-AI-Research/MI-GAN#pre-trained-weights).
- `VITE_LAMA_MODEL_URL` defaults to [Carve/LaMa-ONNX](https://huggingface.co/Carve/LaMa-ONNX). Use a compatible export with NCHW float32 `image` and `mask` inputs in [0, 1], with 1 denoting a masked pixel, and an NCHW RGB tensor named `output`. Set `VITE_LAMA_OUTPUT_RANGE` to `1` or `255` to specify the float RGB range explicitly. By default, a maximum of 1.5 or less is treated as normalized RGB.

Set URL overrides in `.env.local` before running Vite. External origins must allow CORS. Use versioned URLs to avoid serving stale weights from Cache Storage.

Selections up to 512×512 use a native-resolution crop with surrounding context. Smaller images are padded, and larger selections are scaled to the model size. The model mask expands by four model pixels to hide nearby halos from inference. The worker composites within the painted selection at original dimensions and feathers inward by 3 pixels by default. PNG export preserves unmasked canvas pixels. JPEG and WebP are encoded at quality 0.98 and can change unmasked pixels through compression. An empty mask returns the original file.

## Video removal

Import `videoEngine` from `src/engine/videoEngine.ts`. Call `removeWatermark({ videoFile, boxes, startTimeSec, endTimeSec, method }, onProgress)`. Boxes use native encoded video pixel coordinates. The default `ai-migan` and optional `ai-lama` methods clean frames in batches with 4px feathering. Choose `delogo` for the original FFmpeg filter. Optional times limit which frames are edited without slicing out a clip.

AI output uses the probed frame rate as a constant rate, including the average rate of variable-rate sources. FFmpeg copies the original audio streams and stops the AI output at the shortest stream. The engine returns H.264 in MP4 for compatible audio and H.264 in Matroska for other audio codecs. Odd dimensions are padded to even values for H.264.

Progress callbacks report values from 0 to 1. The single-threaded video engine works without cross-origin isolation. The production bundle keeps both large WASM binaries off the static host to fit size limits such as those on Cloudflare Pages. They default to versioned jsDelivr URLs. Set `VITE_ORT_WASM_URL` or `VITE_FFMPEG_WASM_URL` to serve the exact matching binary from another host.
