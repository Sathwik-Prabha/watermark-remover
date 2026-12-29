import * as ort from 'onnxruntime-web/webgpu'
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import type { ImageModel, WorkerInpaintRequest, WorkerRequest, WorkerResponse } from '../engine/workerProtocol'
import type { InpaintResult, ProgressUpdate } from '../types/engine'
import { MODEL_SIZE, canvasContext, composite, getImageType, projectCrop, readMask } from './imagePixels'

const scope = self as unknown as DedicatedWorkerGlobalScope
ort.env.wasm.numThreads = 1
const wasmBinaryUrl = import.meta.env.VITE_ORT_WASM_URL ||
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/ort-wasm-simd-threaded.asyncify.wasm`
ort.env.wasm.wasmPaths = {
  mjs: new URL(wasmModuleUrl, scope.location.href).href,
  wasm: new URL(wasmBinaryUrl, scope.location.origin).href,
}

const MODEL_CACHE = 'watermark-remover-models-v1'
const modelNames = { migan: 'MI-GAN v2', lama: 'LaMa' }
type Report = (status: ProgressUpdate['status'], progress: number, message: string) => void

interface ModelSession {
  bytes: ArrayBuffer
  session: ort.InferenceSession
  provider: 'webgpu' | 'wasm'
}

const sessions = new Map<ImageModel, ModelSession>()

function reply(message: WorkerResponse) {
  scope.postMessage(message)
}

async function loadModel(model: ImageModel, modelUrl: string, report: Report) {
  report('loading-model', 0.05, 'Checking the browser model cache')
  const cache = await scope.caches?.open(MODEL_CACHE).catch(() => undefined)
  const cached = await cache?.match(modelUrl).catch(() => undefined)
  if (cached) return { bytes: await cached.arrayBuffer(), cache: undefined }

  report('loading-model', 0.15, `Downloading ${modelNames[model]}`)
  const response = await fetch(modelUrl, { credentials: 'omit' }).catch(() => {
    throw new Error(`Could not download ${modelNames[model]}. Check the model URL and its CORS settings.`)
  })
  if (!response.ok) throw new Error(`${modelNames[model]} download failed (HTTP ${response.status}).`)
  return { bytes: await response.arrayBuffer(), cache }
}

async function getSession(model: ImageModel, modelUrl: string, report: Report) {
  const existing = sessions.get(model)
  if (existing) return existing

  const { bytes, cache } = await loadModel(model, modelUrl, report)
  let session: ort.InferenceSession | undefined
  let provider: ModelSession['provider'] = 'wasm'

  report('loading-model', 0.65, 'Starting ONNX Runtime')
  if ('gpu' in scope.navigator) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] })
      provider = 'webgpu'
    } catch {
      report('loading-model', 0.75, 'WebGPU unavailable, switching to WebAssembly')
    }
  }
  session ??= await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })
  const active = { bytes, session, provider }
  sessions.set(model, active)
  // Cache only after the bytes are accepted by ONNX Runtime.
  await cache?.put(modelUrl, new Response(bytes)).catch(() => undefined)
  return active
}

async function infer(
  model: ImageModel,
  modelUrl: string,
  feeds: Record<string, ort.Tensor>,
  report: Report,
) {
  const active = await getSession(model, modelUrl, report)
  report('processing', 0.75, 'Inpainting the selected area')
  try {
    return await active.session.run(feeds)
  } catch (error) {
    if (active.provider !== 'webgpu') throw error

    report('processing', 0.75, 'WebGPU inference failed, switching to WebAssembly')
    sessions.delete(model)
    await active.session.release().catch(() => undefined)
    active.session = await ort.InferenceSession.create(active.bytes, { executionProviders: ['wasm'] })
    active.provider = 'wasm'
    sessions.set(model, active)
    return active.session.run(feeds)
  }
}

function createFeeds(model: ImageModel, rgb: Uint8Array, known: Uint8Array) {
  const rgbShape = [1, 3, MODEL_SIZE, MODEL_SIZE]
  const maskShape = [1, 1, MODEL_SIZE, MODEL_SIZE]
  if (model === 'lama') {
    return {
      image: new ort.Tensor('float32', Float32Array.from(rgb, (value) => value / 255), rgbShape),
      mask: new ort.Tensor('float32', Float32Array.from(known, (value) => value === 0 ? 1 : 0), maskShape),
    }
  }
  return {
    image: new ort.Tensor('uint8', rgb, rgbShape),
    mask: new ort.Tensor('uint8', known, maskShape),
  }
}

function readPrediction(model: ImageModel, outputs: Record<string, ort.Tensor>) {
  const result = model === 'migan' ? outputs.result : (outputs.output ?? Object.values(outputs)[0])
  const expectedShape = [1, 3, MODEL_SIZE, MODEL_SIZE]
  if (
    !result ||
    result.dims.length !== expectedShape.length ||
    expectedShape.some((dim, i) => result.dims[i] !== dim)
  ) {
    throw new Error(`${modelNames[model]} must return a 512×512 NCHW RGB image.`)
  }
  if (result.type === 'uint8') return result.data as Uint8Array
  if (model === 'lama' && result.type === 'float32') {
    const data = result.data as Float32Array
    const range = import.meta.env.VITE_LAMA_OUTPUT_RANGE
    // Common LaMa exports return float RGB in either [0, 1] or [0, 255].
    const normalized = range === '1' || (range !== '255' && !data.some((value) => value > 1))
    return Uint8ClampedArray.from(data, (value) => value * (normalized ? 255 : 1))
  }
  throw new Error(`${modelNames[model]} returned an unsupported pixel type (${result.type}).`)
}

async function inpaint(
  request: WorkerInpaintRequest,
  model: ImageModel,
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
  if (!selection) return { cleanedBlob: request.originalImage, durationMs: performance.now() - started }

  const { mask, region } = selection
  const { x, y, width, height } = region
  const original = context.getImageData(x, y, width, height)
  const crop = projectCrop(canvas, region, mask)
  const feeds = createFeeds(model, crop.rgb, crop.known)

  try {
    const outputs = await infer(model, modelUrl, feeds, report)
    try {
      const prediction = readPrediction(model, outputs)
      report('processing', 0.9, 'Compositing at original resolution')
      composite(original, prediction, selection, request.featherPx, crop, canvas)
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
  const { id, model, modelUrl } = request
  const report: Report = (status, progress, message) =>
    reply({ id, kind: 'progress', update: { status, progress, message } })

  try {
    if (request.kind === 'init') {
      await getSession(model, modelUrl, report)
      report('idle', 1, 'Inpainting model ready')
      reply({ id, kind: 'initialized' })
    } else {
      const result = await inpaint(request, model, modelUrl, report)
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
