import * as ort from 'onnxruntime-web/webgpu'
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import wasmBinaryUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url'
import type { WorkerInpaintRequest, WorkerRequest, WorkerResponse } from '../engine/workerProtocol'
import type { InpaintResult, ProgressUpdate } from '../types/engine'
import { canvasContext, composite, getImageType, readMask, toPlanarRgb } from './imagePixels'

const scope = self as unknown as DedicatedWorkerGlobalScope
ort.env.wasm.numThreads = 1
ort.env.wasm.wasmPaths = {
  mjs: new URL(wasmModuleUrl, scope.location.href).href,
  wasm: new URL(wasmBinaryUrl, scope.location.href).href,
}

const MODEL_CACHE = 'watermark-remover-models-v1'
type Report = (status: ProgressUpdate['status'], progress: number, message: string) => void

let modelBytes: ArrayBuffer | undefined
let session: ort.InferenceSession | undefined
let provider: 'webgpu' | 'wasm' = 'wasm'

function reply(message: WorkerResponse) {
  scope.postMessage(message)
}

async function loadModel(modelUrl: string, report: Report) {
  if (modelBytes) return modelBytes

  report('loading-model', 0.05, 'Checking the browser model cache')
  const cache = await scope.caches?.open(MODEL_CACHE).catch(() => undefined)
  const cached = await cache?.match(modelUrl).catch(() => undefined)
  if (cached) {
    modelBytes = await cached.arrayBuffer()
    return modelBytes
  }

  report('loading-model', 0.15, 'Downloading MI-GAN v2')
  const response = await fetch(modelUrl, { credentials: 'omit' }).catch(() => {
    throw new Error('Could not download MI-GAN v2. Check the model URL and its CORS settings.')
  })
  if (!response.ok) throw new Error(`MI-GAN v2 download failed (HTTP ${response.status}).`)

  const bytes = await response.arrayBuffer()
  // Cache only after the bytes are accepted by ONNX Runtime.
  return { bytes, cache }
}

async function getSession(modelUrl: string, report: Report) {
  if (session) return session

  const model = await loadModel(modelUrl, report)
  const bytes = model instanceof ArrayBuffer ? model : model.bytes

  report('loading-model', 0.65, 'Starting ONNX Runtime')
  if ('gpu' in scope.navigator) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] })
      provider = 'webgpu'
    } catch {
      report('loading-model', 0.75, 'WebGPU unavailable, switching to WebAssembly')
    }
  }
  if (!session) {
    session = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })
    provider = 'wasm'
  }

  modelBytes = bytes
  if (!(model instanceof ArrayBuffer) && model.cache) {
    await model.cache.put(modelUrl, new Response(bytes)).catch(() => undefined)
  }
  return session
}

async function infer(
  modelUrl: string,
  feeds: Record<string, ort.Tensor>,
  report: Report,
) {
  const active = await getSession(modelUrl, report)
  report('processing', 0.75, 'Inpainting the selected area')
  try {
    return await active.run(feeds)
  } catch (error) {
    if (provider !== 'webgpu' || !modelBytes) throw error

    report('processing', 0.75, 'WebGPU inference failed, switching to WebAssembly')
    await active.release().catch(() => undefined)
    session = undefined
    provider = 'wasm'
    session = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] })
    return session.run(feeds)
  }
}

async function inpaint(
  request: WorkerInpaintRequest,
  modelUrl: string,
  report: Report,
): Promise<InpaintResult> {
  const started = performance.now()
  const type = await getImageType(request.originalImage)
  const image = await createImageBitmap(request.originalImage)
  const canvas = new OffscreenCanvas(image.width, image.height)
  const context = canvasContext(canvas)
  try {
    context.drawImage(image, 0, 0)
  } finally {
    image.close()
  }
  const selection = readMask(request.mask, canvas.width, canvas.height)
  request.mask.close()

  if (!selection) {
    return { cleanedBlob: request.originalImage, durationMs: performance.now() - started }
  }

  const { mask, region: { x, y, width, height } } = selection
  const original = context.getImageData(x, y, width, height)
  const feeds = {
    image: new ort.Tensor('uint8', toPlanarRgb(original), [1, 3, height, width]),
    mask: new ort.Tensor('uint8', mask, [1, 1, height, width]),
  }

  try {
    const outputs = await infer(modelUrl, feeds, report)
    try {
      const result = outputs.result
      if (
        result?.type !== 'uint8' ||
        result.dims.length !== 4 ||
        result.dims[0] !== 1 ||
        result.dims[1] !== 3 ||
        result.dims[2] !== height ||
        result.dims[3] !== width
      ) {
        throw new Error('The model must return MI-GAN v2 uint8 RGB output at the input dimensions.')
      }
      report('processing', 0.9, 'Compositing at original resolution')
      composite(original, result.data as Uint8Array, mask, request.featherPx)
      context.putImageData(original, x, y)
    } finally {
      for (const tensor of Object.values(outputs)) tensor.dispose()
    }
  } finally {
    feeds.image.dispose()
    feeds.mask.dispose()
  }

  const cleanedBlob = await canvas.convertToBlob({ type, quality: 0.98 })
  if (cleanedBlob.type !== type) {
    throw new Error(`This browser cannot export ${type} images from a worker canvas.`)
  }
  return { cleanedBlob, durationMs: performance.now() - started }
}

async function handle(request: WorkerRequest) {
  const { id, modelUrl } = request
  const report: Report = (status, progress, message) =>
    reply({ id, kind: 'progress', update: { status, progress, message } })

  try {
    if (request.kind === 'init') {
      await getSession(modelUrl, report)
      report('idle', 1, 'Inpainting model ready')
      reply({ id, kind: 'initialized' })
    } else {
      const result = await inpaint(request, modelUrl, report)
      report('done', 1, 'Image ready')
      reply({ id, kind: 'result', result })
    }
  } catch (error) {
    reply({ id, kind: 'error', message: error instanceof Error ? error.message : String(error) })
  } finally {
    if (request.kind === 'inpaint') request.mask.close()
  }
}

// Sessions and fallback are shared by serial requests to this worker.
let queue = Promise.resolve()
scope.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  queue = queue.then(() => handle(data))
}
