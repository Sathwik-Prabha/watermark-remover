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
