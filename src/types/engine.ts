export type EngineStatus = 'idle' | 'loading-model' | 'processing' | 'done' | 'error'

export interface ProgressUpdate {
  status: EngineStatus
  progress: number
  message: string
}

export interface InpaintRequest {
  originalImage: Blob
  maskCanvas: HTMLCanvasElement
  featherPx?: number
}

export interface InpaintResult {
  cleanedBlob: Blob
  durationMs: number
}

export interface WatermarkEngine {
  init(onProgress?: (u: ProgressUpdate) => void): Promise<void>
  removeWatermark(
    req: InpaintRequest,
    onProgress?: (u: ProgressUpdate) => void,
  ): Promise<InpaintResult>
}
