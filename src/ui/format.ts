export interface LoadedImage {
  file: File
  name: string
  mimeType: SupportedMimeType
  width: number
  height: number
  sizeBytes: number
  previewUrl: string
}

export type SupportedMimeType = 'image/png' | 'image/jpeg' | 'image/webp'

const SUPPORTED_TYPES: readonly SupportedMimeType[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
]

export const ACCEPT_ATTRIBUTE = SUPPORTED_TYPES.join(',')

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unitIndex = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex++
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2
  return `${value.toFixed(decimals)} ${units[unitIndex]}`
}

export function formatDurationMs(durationMs: number): string {
  const rounded = Math.max(0, Math.round(durationMs))
  if (rounded < 1000) return `${rounded} ms`
  return `${(rounded / 1000).toFixed(2)} s (${rounded.toLocaleString()} ms)`
}

export function formatDimensions(width: number, height: number): string {
  return `${width.toLocaleString()} × ${height.toLocaleString()}`
}

function extensionForMime(mimeType: string): string {
  if (mimeType === 'image/png') return '.png'
  if (mimeType === 'image/webp') return '.webp'
  return '.jpg'
}

export function buildCleanFilename(originalName: string, outputMimeType: string): string {
  const trimmed = originalName.trim() || 'image'
  const lastDot = trimmed.lastIndexOf('.')
  if (lastDot > 0 && lastDot < trimmed.length - 1) {
    const stem = trimmed.slice(0, lastDot)
    const ext = trimmed.slice(lastDot)
    return `${stem}-clean${ext}`
  }
  return `${trimmed}-clean${extensionForMime(outputMimeType)}`
}

export async function detectImageMimeType(blob: Blob): Promise<SupportedMimeType | null> {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const pngSig = [137, 80, 78, 71, 13, 10, 26, 10]
  if (bytes.length >= 8 && pngSig.every((value, i) => bytes[i] === value)) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) {
    return 'image/jpeg'
  }
  if (bytes.length >= 12) {
    const header = new TextDecoder().decode(bytes)
    if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') {
      return 'image/webp'
    }
  }
  return null
}

export async function loadValidatedImage(file: File): Promise<LoadedImage> {
  const detected = await detectImageMimeType(file)
  if (!detected) {
    throw new Error('Unsupported file format. Please choose a PNG, JPG, or WebP image.')
  }

  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw new Error('Could not decode this image file. It may be corrupted.')
  }

  const width = bitmap.width
  const height = bitmap.height
  bitmap.close()

  if (width <= 0 || height <= 0) {
    throw new Error('The selected image has invalid dimensions.')
  }

  return {
    file,
    name: file.name,
    mimeType: detected,
    width,
    height,
    sizeBytes: file.size,
    previewUrl: URL.createObjectURL(file),
  }
}

export function getDefaultBrushSize(width: number, height: number): number {
  const minDim = Math.min(width, height)
  return Math.max(12, Math.min(72, Math.round(minDim * 0.04)))
}

export function getMaxBrushSize(width: number, height: number): number {
  const maxDim = Math.max(width, height)
  return Math.max(120, Math.min(400, Math.round(maxDim * 0.16)))
}

export interface LoadedVideo {
  file: File
  name: string
  mimeType: string
  width: number
  height: number
  durationSec: number
  sizeBytes: number
  previewUrl: string
}

export const VIDEO_ACCEPT_ATTRIBUTE = 'video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov'

const ALLOWED_VIDEO_EXTENSIONS = ['.mp4', '.m4v', '.webm', '.mov']
const ALLOWED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
])

export function formatVideoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00.0'
  const totalTenths = Math.floor(seconds * 10)
  const tenths = totalTenths % 10
  const totalSeconds = Math.floor(totalTenths / 10)
  const secs = totalSeconds % 60
  const mins = Math.floor(totalSeconds / 60) % 60
  const hrs = Math.floor(totalSeconds / 3600)
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`
  }
  return `${mins}:${String(secs).padStart(2, '0')}.${tenths}`
}

export function buildCleanVideoFilename(originalName: string, outputMimeType: string): string {
  const trimmed = originalName.trim() || 'video'
  const lastDot = trimmed.lastIndexOf('.')
  const stem = lastDot > 0 ? trimmed.slice(0, lastDot) : trimmed
  const ext = outputMimeType === 'video/x-matroska' ? '.mkv' : '.mp4'
  return `${stem}-clean${ext}`
}

export function isSupportedVideoFile(file: File): boolean {
  if (ALLOWED_VIDEO_MIMES.has(file.type)) return true
  const lower = file.name.toLowerCase()
  return ALLOWED_VIDEO_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

export async function loadValidatedVideo(file: File): Promise<LoadedVideo> {
  if (!isSupportedVideoFile(file)) {
    throw new Error('Unsupported video format. Please choose an MP4, WebM, or MOV file.')
  }

  const previewUrl = URL.createObjectURL(file)
  try {
    const metadata = await new Promise<{ width: number; height: number; durationSec: number }>(
      (resolve, reject) => {
        const video = document.createElement('video')
        video.preload = 'metadata'
        video.muted = true
        video.playsInline = true

        const timeout = window.setTimeout(() => {
          cleanup()
          reject(new Error('Timed out reading video metadata. The file may be unsupported.'))
        }, 12000)

        const cleanup = () => {
          window.clearTimeout(timeout)
          video.removeAttribute('src')
          video.load()
        }

        video.onloadedmetadata = () => {
          const width = video.videoWidth
          const height = video.videoHeight
          const durationSec = Number.isFinite(video.duration) ? video.duration : 0
          cleanup()
          if (width <= 0 || height <= 0) {
            reject(new Error('Could not determine video dimensions. Try another MP4, WebM, or MOV file.'))
            return
          }
          resolve({ width, height, durationSec })
        }

        video.onerror = () => {
          cleanup()
          reject(new Error('Could not decode this video in your browser. Try MP4 (H.264), WebM, or MOV.'))
        }

        video.src = previewUrl
      },
    )

    return {
      file,
      name: file.name,
      mimeType: file.type || 'video/mp4',
      width: metadata.width,
      height: metadata.height,
      durationSec: metadata.durationSec,
      sizeBytes: file.size,
      previewUrl,
    }
  } catch (error) {
    URL.revokeObjectURL(previewUrl)
    throw error
  }
}

