import * as ort from 'onnxruntime-web/webgpu'
import wasmModuleUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url'
import type {
  ImageModel, InpaintBackend, WorkerInpaintRequest, WorkerInpaintResult, WorkerRequest, WorkerResponse,
} from '../engine/workerProtocol'
import type { ProgressUpdate } from '../types/engine'
import { MODEL_SIZE, canvasContext, composite, getImageType, projectCrop, readMask } from './imagePixels'

const scope = self as unknown as DedicatedWorkerGlobalScope
const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator
if (hasWebGpu) ort.env.webgpu.powerPreference = 'high-performance'
ort.env.wasm.numThreads = 1
// The native /webgpu entry uses the Asyncify runtime. JSEP is paired with /all.
const wasmBinaryUrl = import.meta.env.VITE_ORT_WASM_URL ||
  `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/ort-wasm-simd-threaded.asyncify.wasm`
ort.env.wasm.wasmPaths = {
  mjs: new URL(wasmModuleUrl, scope.location.href).href,
  wasm: new URL(wasmBinaryUrl, scope.location.origin).href,
}

const modelCaches = { migan: 'watermark-remover-models-v1', lama: 'watermark-remover-lama-v2' }
const modelNames = { migan: 'MI-GAN v2', lama: 'LaMa' }
const DOWNLOAD_START = 0.15
const DOWNLOAD_END = 0.85
type Report = (status: ProgressUpdate['status'], progress: number, message: string) => void

interface ModelSession {
  bytes: ArrayBuffer
  session: ort.InferenceSession
  backend: InpaintBackend
}

const sessions = new Map<ImageModel, ModelSession>()

function reply(message: WorkerResponse) {
  scope.postMessage(message)
}

async function loadModel(model: ImageModel, modelUrl: string, report: Report) {
  report('loading-model', 0.05, 'Checking the browser model cache')
  const cache = await scope.caches?.open(modelCaches[model]).catch(() => undefined)
  const cached = await cache?.match(modelUrl).catch(() => undefined)
  if (cached) return { bytes: await cached.arrayBuffer(), cache: undefined }

  const name = modelNames[model]
  report('loading-model', DOWNLOAD_START, `Downloading ${name}`)
  const response = await fetch(modelUrl, { credentials: 'omit' }).catch(() => {
    throw new Error(`Could not download ${name}. Check the model URL and its CORS settings.`)
  })
  if (!response.ok) throw new Error(`${name} download failed (HTTP ${response.status}).`)
  return { bytes: await readModelDownload(response, name, report), cache }
}

async function readModelDownload(response: Response, name: string, report: Report) {
  const reader = response.body?.getReader()
  if (!reader) return response.arrayBuffer()

  const length = Number(response.headers.get('Content-Length'))
  const encoding = response.headers.get('Content-Encoding')
  const total = Number.isSafeInteger(length) && length > 0 && (!encoding || encoding === 'identity')
    ? length : 0
  const chunks: Uint8Array[] = []
  let received = 0
  let progress = DOWNLOAD_START
  let lastUpdate = -Infinity
  const megabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1)

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      received += value.byteLength

      const now = performance.now()
      if (now - lastUpdate < 100) continue
      lastUpdate = now

      // Encoded transfer sizes and decoded body sizes can differ.
      const knownSize = total > 0 && received <= total
      if (knownSize) progress = DOWNLOAD_START + (DOWNLOAD_END - DOWNLOAD_START) * (received / total)
      const size = knownSize ? `${megabytes(received)} / ${megabytes(total)}` : megabytes(received)
      report('loading-model', progress, `Downloading ${name} (${size} MB)`)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  report('loading-model', DOWNLOAD_END, `Downloaded ${name} (${megabytes(received)} MB)`)
  return bytes.buffer
}

async function getSession(model: ImageModel, modelUrl: string, report: Report) {
  const existing = sessions.get(model)
  if (existing) return existing

  const { bytes, cache } = await loadModel(model, modelUrl, report)
  let session: ort.InferenceSession | undefined
  let backend: InpaintBackend = 'WASM'

  report('loading-model', DOWNLOAD_END, 'Starting ONNX Runtime')
  if (hasWebGpu) {
    try {
      session = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu', 'wasm'] })
      if (await ort.env.webgpu.device) {
        backend = 'WebGPU'
      } else {
        // A mixed session can hide provider initialization errors. Ask for WebGPU
        // alone to recover ORT's error while retaining the usable WASM session.
        await logDroppedWebGpu(bytes)
      }
    } catch (err) {
      console.warn('[inpaint] WebGPU fallback:', err)
      await session?.release().catch(() => undefined)
      session = undefined
    }
    if (backend === 'WASM') report('loading-model', 0.88, 'WebGPU unavailable, switching to WASM')
  } else {
    console.warn('[inpaint] WebGPU fallback:', 'navigator.gpu is unavailable in the worker.')
  }
  session ??= await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] })
  const active = { bytes, session, backend }
  sessions.set(model, active)
  // Cache only after the bytes are accepted by ONNX Runtime.
  await cache?.put(modelUrl, new Response(bytes)).catch(() => undefined)
  report('loading-model', 0.89, `${modelNames[model]} ready (${backend})`)
  return active
}

async function logDroppedWebGpu(bytes: ArrayBuffer) {
  try {
    const probe = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] })
    await probe.release()
    console.warn('[inpaint] WebGPU fallback:', 'ONNX Runtime did not expose a WebGPU device for the mixed session.')
  } catch (err) {
    console.warn('[inpaint] WebGPU fallback:', err)
  }
}

async function infer(
  model: ImageModel,
  modelUrl: string,
  feeds: Record<string, ort.Tensor>,
  report: Report,
) {
  const active = await getSession(model, modelUrl, report)
  report('processing', 0.9, `Running ${modelNames[model]} (${active.backend})`)
  let pixels: Uint8ClampedArray
  try {
    pixels = await predict(active.session)
  } catch (err) {
    if (active.backend !== 'WebGPU') throw err

    console.warn('[inpaint] WebGPU fallback:', err)
    report('processing', 0.9, 'WebGPU inference failed, switching to WASM')
    sessions.delete(model)
    await active.session.release().catch(() => undefined)
    active.session = await ort.InferenceSession.create(active.bytes, { executionProviders: ['wasm'] })
    active.backend = 'WASM'
    sessions.set(model, active)
    report('processing', 0.9, `Running ${modelNames[model]} (WASM)`)
    pixels = await predict(active.session)
  }
  return { pixels, backend: active.backend }

  async function predict(session: ort.InferenceSession) {
    const outputs = await session.run(feeds)
    try {
      return readPrediction(model, outputs)
    } finally {
      for (const tensor of Object.values(outputs)) tensor.dispose()
    }
  }
}

function createFeeds(model: ImageModel, rgb: Uint8Array, known: Uint8Array) {
  const rgbShape = [1, 3, MODEL_SIZE, MODEL_SIZE]
  const maskShape = [1, 1, MODEL_SIZE, MODEL_SIZE]
  const lamaMask = model === 'lama' ? Float32Array.from(known, (value) => value === 0 ? 1 : 0) : undefined
  // Zero all three planes where LaMa should inpaint. This is idempotent for
  // exports that also multiply by (1 - mask) inside the graph.
  const image = lamaMask
    ? new ort.Tensor('float32', Float32Array.from(rgb, (value, i) => lamaMask[i % lamaMask.length] ? 0 : value / 255), rgbShape)
    : new ort.Tensor('uint8', rgb, rgbShape)
  try {
    const mask = lamaMask
      ? new ort.Tensor('float32', lamaMask, maskShape)
      : new ort.Tensor('uint8', known, maskShape)
    return { image, mask }
  } catch (error) {
    image.dispose()
    throw error
  }
}

function readPrediction(model: ImageModel, outputs: Record<string, ort.Tensor>) {
  const result = model === 'migan' ? outputs.result : outputs.output
  const expectedShape = [1, 3, MODEL_SIZE, MODEL_SIZE]
  if (
    !result ||
    result.dims.length !== expectedShape.length ||
    expectedShape.some((dim, i) => result.dims[i] !== dim)
  ) {
    throw new Error(`${modelNames[model]} must return a 512×512 NCHW RGB image.`)
  }
  let rgb: Uint8Array | Float32Array
  let multiplier = 1
  if (result.type === 'uint8') {
    rgb = result.data as Uint8Array
  } else if (model === 'lama' && result.type === 'float32') {
    const data = result.data as Float32Array
    let max = -Infinity
    for (const value of data) {
      if (!Number.isFinite(value)) throw new Error('LaMa returned non-finite RGB values.')
      if (value > max) max = value
    }
    const range = import.meta.env.VITE_LAMA_OUTPUT_RANGE
    // Allow modest overshoot on normalized predictions before clamping to byte RGB.
    if (range === '1' || (range !== '255' && max <= 1.5)) multiplier = 255
    rgb = data
  } else {
    throw new Error(`${modelNames[model]} returned an unsupported pixel type (${result.type}).`)
  }

  const pixels = MODEL_SIZE * MODEL_SIZE
  const rgba = new Uint8ClampedArray(pixels * 4)
  for (let p = 0, i = 0; p < pixels; p++, i += 4) {
    rgba[i] = rgb[p] * multiplier
    rgba[i + 1] = rgb[p + pixels] * multiplier
    rgba[i + 2] = rgb[p + pixels * 2] * multiplier
    rgba[i + 3] = 255
  }
  return rgba
}

async function inpaint(
  request: WorkerInpaintRequest,
  model: ImageModel,
  modelUrl: string,
  report: Report,
): Promise<WorkerInpaintResult> {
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
  const crop = projectCrop(canvas, region, mask, original)
  const feeds = createFeeds(model, crop.rgb, crop.known)

  const { pixels, backend } = await infer(model, modelUrl, feeds, report).finally(() => {
    feeds.image.dispose()
    feeds.mask.dispose()
  })
  report('processing', 0.96, 'Compositing at original resolution')
  composite(original, pixels, selection, request.featherPx, crop, canvas)
  context.putImageData(original, x, y)

  const cleanedBlob = await canvas.convertToBlob({ type, quality: 0.98 })
  if (cleanedBlob.type !== type) {
    throw new Error(`This browser cannot export ${type} images from a worker canvas.`)
  }
  return { cleanedBlob, durationMs: performance.now() - started, backend }
}

async function handle(request: WorkerRequest) {
  const { id, model, modelUrl } = request
  const report: Report = (status, progress, message) =>
    reply({ id, kind: 'progress', update: { status, progress, message } })

  try {
    if (request.kind === 'init') {
      const { backend } = await getSession(model, modelUrl, report)
      report('idle', 1, `${modelNames[model]} ready (${backend})`)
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
