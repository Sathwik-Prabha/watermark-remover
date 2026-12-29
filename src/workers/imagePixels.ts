type ExportType = 'image/png' | 'image/jpeg' | 'image/webp'

export const MODEL_SIZE = 512
const MODEL_MASK_DILATION = 4

export interface Region {
  x: number
  y: number
  width: number
  height: number
}

export async function getImageType(blob: Blob): Promise<ExportType> {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const png = [137, 80, 78, 71, 13, 10, 26, 10]
  if (png.every((value, i) => bytes[i] === value)) return 'image/png'
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  const header = new TextDecoder().decode(bytes)
  if (header.startsWith('RIFF') && header.slice(8) === 'WEBP') return 'image/webp'
  throw new Error('Choose a PNG, JPEG, or WebP image.')
}

export function canvasContext(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D {
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('The browser could not create a canvas in the worker.')
  return context
}

export function readMask(bitmap: ImageBitmap, width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height)
  const context = canvasContext(canvas)
  context.imageSmoothingEnabled = false
  context.drawImage(bitmap, 0, 0, width, height)
  const { data } = context.getImageData(0, 0, width, height)

  const known = new Uint8Array(width * height)
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      const i = p * 4
      const brightness = Math.min(data[i], data[i + 1], data[i + 2]) * (data[i + 3] / 255)
      if (brightness < 128) {
        known[p] = 255
      } else {
        left = Math.min(left, x)
        right = Math.max(right, x)
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
      }
    }
  }

  if (right === -1) return undefined

  const span = Math.max(right - left + 1, bottom - top + 1)
  // Keep a native 512px square whenever the selection fits. Reserve up to 1.5×
  // total context for larger selections, which the model must see at a reduced scale.
  const side = span <= MODEL_SIZE ? MODEL_SIZE : Math.ceil(span * 1.5)
  const cropWidth = Math.min(side, width)
  const cropHeight = Math.min(side, height)
  const region: Region = {
    x: Math.max(0, Math.min(width - cropWidth, Math.floor((left + right + 1 - cropWidth) / 2))),
    y: Math.max(0, Math.min(height - cropHeight, Math.floor((top + bottom + 1 - cropHeight) / 2))),
    width: cropWidth,
    height: cropHeight,
  }
  const mask = new Uint8Array(region.width * region.height)
  for (let row = 0; row < region.height; row++) {
    const start = (region.y + row) * width + region.x
    mask.set(known.subarray(start, start + region.width), row * region.width)
  }
  return { mask, region }
}

export function projectCrop(canvas: OffscreenCanvas, region: Region, mask: Uint8Array, original: ImageData) {
  const scale = Math.min(1, MODEL_SIZE / Math.max(region.width, region.height))
  const width = Math.max(1, Math.round(region.width * scale))
  const height = Math.max(1, Math.round(region.height * scale))
  let { data } = original
  if (scale < 1) {
    const context = canvasContext(new OffscreenCanvas(width, height))
    context.imageSmoothingQuality = 'high'
    context.drawImage(canvas, region.x, region.y, region.width, region.height, 0, 0, width, height)
    data = context.getImageData(0, 0, width, height).data
  }

  const projectedMask = new Uint8Array(width * height).fill(255)
  for (let y = 0, p = 0; y < region.height; y++) {
    const row = Math.floor((y + 0.5) * height / region.height) * width
    for (let x = 0; x < region.width; x++, p++) {
      // Map native pixel centers and retain mask strokes thinner than one model pixel.
      if (!mask[p]) projectedMask[row + Math.floor((x + 0.5) * width / region.width)] = 0
    }
  }

  // Expand only the model mask. The full-resolution selection controls what is edited.
  const distance = distanceToMask(projectedMask, width, height, 0)
  const pixels = MODEL_SIZE * MODEL_SIZE
  const rgb = new Uint8Array(pixels * 3)
  const known = new Uint8Array(pixels)
  for (let y = 0, p = 0; y < MODEL_SIZE; y++) {
    const row = Math.min(y, height - 1) * width
    for (let x = 0; x < MODEL_SIZE; x++, p++) {
      // Extend both the image and its mask into padding, keeping masked edges hidden.
      const source = row + Math.min(x, width - 1)
      const i = source * 4
      rgb[p] = data[i]
      rgb[p + pixels] = data[i + 1]
      rgb[p + pixels * 2] = data[i + 2]
      known[p] = distance[source] <= MODEL_MASK_DILATION ? 0 : 255
    }
  }
  return { rgb, known, width, height }
}

function distanceToMask(mask: Uint8Array, width: number, height: number, target: 0 | 255) {
  const distance = Float32Array.from(mask, (value) => (value === target ? 0 : Infinity))
  const diagonal = Math.SQRT2

  // Two passes approximate Euclidean distance to the nearest pixel of the target class.
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      if (mask[p] === target) continue
      let value = distance[p]
      if (x > 0) value = Math.min(value, distance[p - 1] + 1)
      if (y > 0) {
        value = Math.min(value, distance[p - width] + 1)
        if (x > 0) value = Math.min(value, distance[p - width - 1] + diagonal)
        if (x + 1 < width) value = Math.min(value, distance[p - width + 1] + diagonal)
      }
      distance[p] = value
    }
  }

  for (let y = height - 1, p = mask.length - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--, p--) {
      if (mask[p] === target) continue
      let value = distance[p]
      if (x + 1 < width) value = Math.min(value, distance[p + 1] + 1)
      if (y + 1 < height) {
        value = Math.min(value, distance[p + width] + 1)
        if (x > 0) value = Math.min(value, distance[p + width - 1] + diagonal)
        if (x + 1 < width) value = Math.min(value, distance[p + width + 1] + diagonal)
      }
      distance[p] = value
    }
  }
  return distance
}

export function composite(
  original: ImageData,
  prediction: Uint8ClampedArray,
  { mask, region }: { mask: Uint8Array; region: Region },
  featherPx: number,
  { width: modelWidth, height: modelHeight }: { width: number; height: number },
  canvas: OffscreenCanvas,
) {
  const { data, width, height } = original
  const native = width === modelWidth && height === modelHeight
  const distances = featherPx > 0 ? distanceToMask(mask, width, height, 255) : undefined
  const hasLeft = region.x > 0
  const hasRight = region.x + width < canvas.width
  const hasTop = region.y > 0
  const hasBottom = region.y + height < canvas.height

  for (let y = 0, p = 0; y < height; y++) {
    const my = native ? y : Math.max(0, Math.min(modelHeight - 1, (y + 0.5) * modelHeight / height - 0.5))
    const y0 = Math.floor(my)
    const y1 = Math.min(y0 + 1, modelHeight - 1)
    const verticalEdge = Math.min(hasTop ? y + 1 : Infinity, hasBottom ? height - y : Infinity)
    for (let x = 0; x < width; x++, p++) {
      if (mask[p]) continue
      const mx = native ? x : Math.max(0, Math.min(modelWidth - 1, (x + 0.5) * modelWidth / width - 0.5))
      const x0 = Math.floor(mx)
      const x1 = Math.min(x0 + 1, modelWidth - 1)
      // When a selection touches the crop boundary, the pixels just outside the
      // crop still contribute to feathering as long as they are inside the image.
      const distance = distances && Math.min(
        distances[p], verticalEdge, hasLeft ? x + 1 : Infinity, hasRight ? width - x : Infinity,
      )
      const t = distance === undefined ? 1 : Math.min(1, (distance - 0.5) / featherPx)
      const alpha = t * t * (3 - 2 * t)
      const topLeft = (y0 * MODEL_SIZE + x0) * 4
      const topRight = (y0 * MODEL_SIZE + x1) * 4
      const bottomLeft = (y1 * MODEL_SIZE + x0) * 4
      const bottomRight = (y1 * MODEL_SIZE + x1) * 4
      for (let channel = 0; channel < 3; channel++) {
        const top = sampleRow(topLeft + channel, topRight + channel)
        const bottom = sampleRow(bottomLeft + channel, bottomRight + channel)
        const color = top + (bottom - top) * (my - y0)
        const i = p * 4 + channel
        data[i] += (color - data[i]) * alpha
      }

      function sampleRow(left: number, right: number) {
        return prediction[left] + (prediction[right] - prediction[left]) * (mx - x0)
      }
    }
  }
}
