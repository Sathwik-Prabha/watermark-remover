export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface MaskHistoryPatch {
  rect: Rect
  before: ImageData
  after: ImageData
  hadMaskBefore: boolean
  hasMaskAfter: boolean
}

export const MASK_STROKE_COLOR = '#ef4444'

export function clampRect(rect: Rect, width: number, height: number): Rect | null {
  const x0 = Math.max(0, Math.floor(rect.x))
  const y0 = Math.max(0, Math.floor(rect.y))
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width))
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height))
  if (x1 <= x0 || y1 <= y0) return null
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

export function drawMaskSegment(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  brushSize: number,
  mode: 'brush' | 'eraser',
): Rect {
  const radius = Math.max(1, brushSize / 2)
  ctx.save()
  ctx.globalCompositeOperation = mode === 'eraser' ? 'destination-out' : 'source-over'
  ctx.strokeStyle = MASK_STROKE_COLOR
  ctx.fillStyle = MASK_STROKE_COLOR
  ctx.lineWidth = brushSize
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (fromX === toX && fromY === toY) {
    ctx.beginPath()
    ctx.arc(toX, toY, radius, 0, Math.PI * 2)
    ctx.fill()
  } else {
    ctx.beginPath()
    ctx.moveTo(fromX, fromY)
    ctx.lineTo(toX, toY)
    ctx.stroke()
  }
  ctx.restore()

  const pad = Math.ceil(radius + 2)
  return {
    x: Math.min(fromX, toX) - pad,
    y: Math.min(fromY, toY) - pad,
    width: Math.abs(toX - fromX) + pad * 2,
    height: Math.abs(toY - fromY) + pad * 2,
  }
}

export function unionRects(a: Rect | null, b: Rect): Rect {
  if (!a) return b
  const x0 = Math.min(a.x, b.x)
  const y0 = Math.min(a.y, b.y)
  const x1 = Math.max(a.x + a.width, b.x + b.width)
  const y1 = Math.max(a.y + a.height, b.y + b.height)
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/**
 * Checks quickly whether any painted pixel (alpha >= 128) exists on the overlay canvas.
 */
export function canvasHasMaskPixels(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx || canvas.width === 0 || canvas.height === 0) return false
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] >= 128) return true
  }
  return false
}

/**
 * Generates a detached hidden HTMLCanvasElement at the image's exact original
 * pixel dimensions with a pure black (#000000) background and pure white (#FFFFFF)
 * where the user painted.
 */
export function buildBinaryMaskCanvas(overlayCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const width = overlayCanvas.width
  const height = overlayCanvas.height
  const outputCanvas = document.createElement('canvas')
  outputCanvas.width = width
  outputCanvas.height = height

  const outCtx = outputCanvas.getContext('2d', { willReadFrequently: true })
  if (!outCtx) {
    throw new Error('Could not create the mask export canvas.')
  }

  // Fill explicitly with pure black (#000000) background.
  outCtx.fillStyle = '#000000'
  outCtx.fillRect(0, 0, width, height)

  const srcCtx = overlayCanvas.getContext('2d', { willReadFrequently: true })
  if (!srcCtx) {
    throw new Error('Could not read painted mask data.')
  }

  const srcData = srcCtx.getImageData(0, 0, width, height).data
  const outImage = outCtx.getImageData(0, 0, width, height)
  const dstData = outImage.data

  for (let i = 0; i < srcData.length; i += 4) {
    if (srcData[i + 3] >= 128) {
      // Pure white (#FFFFFF) for painted removal pixels.
      dstData[i] = 255
      dstData[i + 1] = 255
      dstData[i + 2] = 255
      dstData[i + 3] = 255
    } else {
      // Pure black (#000000) for preserved pixels.
      dstData[i] = 0
      dstData[i + 1] = 0
      dstData[i + 2] = 0
      dstData[i + 3] = 255
    }
  }

  outCtx.putImageData(outImage, 0, 0)
  return outputCanvas
}

export function imageDataDiffers(a: ImageData, b: ImageData): boolean {
  const ad = a.data
  const bd = b.data
  for (let i = 3; i < ad.length; i += 4) {
    if (ad[i] !== bd[i]) return true
  }
  return false
}
