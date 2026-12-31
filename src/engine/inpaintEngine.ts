import type { ProgressUpdate, WatermarkEngine } from '../types/engine'
import type { ImageModel, WorkerCommand, WorkerInpaintResult, WorkerRequest, WorkerResponse } from './workerProtocol'

const DEFAULT_MODEL_URL =
  'https://huggingface.co/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx'
const DEFAULT_LAMA_URL = 'https://huggingface.co/Carve/LaMa-ONNX/resolve/main/lama_fp32.onnx'

type OnProgress = (update: ProgressUpdate) => void
type WorkerCompletion = Extract<WorkerResponse, { kind: 'initialized' | 'result' }>

interface PendingRequest {
  onProgress?: OnProgress
  resolve: (response: WorkerCompletion) => void
  reject: (error: Error) => void
}

export function createInpaintEngine(
  modelUrl = import.meta.env.VITE_INPAINT_MODEL_URL || DEFAULT_MODEL_URL,
  lamaUrl = import.meta.env.VITE_LAMA_MODEL_URL || DEFAULT_LAMA_URL,
) {
  let worker: Worker | undefined
  let nextId = 0
  const pending = new Map<number, PendingRequest>()

  function getWorker() {
    if (worker) return worker

    const instance = new Worker(new URL('../workers/inpaint.worker.ts', import.meta.url), {
      type: 'module',
    })
    worker = instance

    instance.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      const request = pending.get(data.id)
      if (!request) return

      if (data.kind === 'progress') {
        request.onProgress?.(data.update)
        return
      }

      pending.delete(data.id)
      if (data.kind === 'error') request.reject(new Error(data.message))
      else request.resolve(data)
    }

    function fail(message: string) {
      if (worker !== instance) return
      instance.terminate()
      worker = undefined
      for (const request of pending.values()) request.reject(new Error(message))
      pending.clear()
    }

    instance.onerror = (event) => fail(event.message || 'The inpainting worker failed to start.')
    instance.onmessageerror = () => fail('Could not read a response from the inpainting worker.')
    return instance
  }

  async function call(command: WorkerCommand, model: ImageModel, onProgress?: OnProgress) {
    const id = nextId++
    try {
      const request: WorkerRequest = {
        ...command,
        id,
        model,
        modelUrl: new URL(model === 'lama' ? lamaUrl : modelUrl, document.baseURI).href,
      }
      const instance = getWorker()
      return await new Promise<WorkerCompletion>((resolve, reject) => {
        pending.set(id, { resolve, reject, onProgress })
        try {
          instance.postMessage(request, command.kind === 'inpaint' ? [command.mask] : [])
        } catch (error) {
          pending.delete(id)
          reject(error)
        }
      })
    } catch (error) {
      // Closing a transferred bitmap on this side is a no-op.
      if (command.kind === 'inpaint') command.mask.close()
      throw error
    }
  }

  function reportError(onProgress: OnProgress | undefined, error: unknown): never {
    onProgress?.({
      status: 'error',
      progress: 0,
      message: error instanceof Error ? error.message : String(error),
    })
    throw error
  }

  return {
    async init(onProgress) {
      try {
        await call({ kind: 'init' }, 'migan', onProgress)
      } catch (error) {
        reportError(onProgress, error)
      }
    },
    async removeWatermark(req, onProgress): Promise<WorkerInpaintResult> {
      try {
        const featherPx = req.featherPx ?? 3
        if (!Number.isFinite(featherPx) || featherPx < 0) {
          throw new RangeError('featherPx must be a nonnegative finite number.')
        }
        const mask = await createImageBitmap(req.maskCanvas)
        const response = await call(
          { kind: 'inpaint', originalImage: req.originalImage, mask, featherPx },
          req.model ?? 'migan',
          onProgress,
        )
        if (response.kind !== 'result') throw new Error('The worker returned no image.')
        return response.result
      } catch (error) {
        return reportError(onProgress, error)
      }
    },
  } satisfies WatermarkEngine
}

export const inpaintEngine = createInpaintEngine()
