type ExportType = 'image/png' | 'image/jpeg' | 'image/webp'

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

  // Leave the native-resolution context the 512px MI-GAN pipeline uses for small holes.
  const contextPadding = 256
  const x = Math.max(0, left - contextPadding)
  const y = Math.max(0, top - contextPadding)
  const region: Region = {
    x,
    y,
    width: Math.min(width, right + 1 + contextPadding) - x,
    height: Math.min(height, bottom + 1 + contextPadding) - y,
  }
  const mask = new Uint8Array(region.width * region.height)
  for (let row = 0; row < region.height; row++) {
    const start = (region.y + row) * width + region.x
    mask.set(known.subarray(start, start + region.width), row * region.width)
  }
  return { mask, region }
}

export function toPlanarRgb({ data }: ImageData) {
  const pixels = data.length / 4
  const rgb = new Uint8Array(pixels * 3)
  for (let p = 0; p < pixels; p++) {
    rgb[p] = data[p * 4]
    rgb[p + pixels] = data[p * 4 + 1]
    rgb[p + pixels * 2] = data[p * 4 + 2]
  }
  return rgb
}

function distanceToKnown(mask: Uint8Array, width: number, height: number) {
  const distance = Float32Array.from(mask, (known) => (known ? 0 : Infinity))
  const diagonal = Math.SQRT2

  // Two passes approximate Euclidean distance to the nearest unmasked pixel.
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p++) {
      if (mask[p]) continue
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
      if (mask[p]) continue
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
  prediction: Uint8Array,
  mask: Uint8Array,
  featherPx: number,
) {
  const { data, width, height } = original
  const pixels = width * height
  const distances = featherPx > 0 ? distanceToKnown(mask, width, height) : undefined

  for (let p = 0; p < pixels; p++) {
    if (mask[p]) continue
    // Feather inward so every unmasked pixel keeps its original RGBA values.
    const t = distances ? Math.min(1, (distances[p] - 0.5) / featherPx) : 1
    const alpha = t * t * (3 - 2 * t)
    for (let channel = 0; channel < 3; channel++) {
      const i = p * 4 + channel
      data[i] += (prediction[p + channel * pixels] - data[i]) * alpha
    }
  }
}
