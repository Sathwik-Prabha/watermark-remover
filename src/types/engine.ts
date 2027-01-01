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
  model?: 'migan' | 'lama'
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

export interface VideoBox {
  x: number
  y: number
  width: number
  height: number
}

export type VideoRemovalMethod = 'ai-migan' | 'ai-lama' | 'delogo'

export interface VideoRemoveRequest {
  videoFile: File | Blob
  boxes: VideoBox[]
  /** Exact pixel mask (white = remove). When set, AI methods use it instead of boxes. */
  maskCanvas?: HTMLCanvasElement
  startTimeSec?: number
  endTimeSec?: number
  method?: VideoRemovalMethod
}

export interface VideoRemoveResult {
  cleanedBlob: Blob
  durationMs: number
  mimeType: string
}

export interface VideoWatermarkEngine {
  init(onProgress?: (u: ProgressUpdate) => void): Promise<void>
  removeWatermark(
    req: VideoRemoveRequest,
    onProgress?: (u: ProgressUpdate) => void,
  ): Promise<VideoRemoveResult>
}
