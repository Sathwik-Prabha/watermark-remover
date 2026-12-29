import type { InpaintRequest, InpaintResult, ProgressUpdate } from '../types/engine'

export type ImageModel = NonNullable<InpaintRequest['model']>

export interface WorkerInpaintRequest {
  originalImage: Blob
  mask: ImageBitmap
  featherPx: number
}

export type WorkerCommand =
  | { kind: 'init' }
  | ({ kind: 'inpaint' } & WorkerInpaintRequest)

export type WorkerRequest = WorkerCommand & { id: number; model: ImageModel; modelUrl: string }

export type WorkerResponse =
  | { id: number; kind: 'progress'; update: ProgressUpdate }
  | { id: number; kind: 'initialized' }
  | { id: number; kind: 'result'; result: InpaintResult }
  | { id: number; kind: 'error'; message: string }
