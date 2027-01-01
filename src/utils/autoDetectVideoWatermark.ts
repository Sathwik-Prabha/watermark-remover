import type { VideoBox } from '../types/engine'

export interface AutoDetectOptions {
  /** 0-100. Higher finds fainter watermarks but risks more false positives. */
  sensitivity?: number
  /** Number of frames sampled across the clip. Default 10. */
  samples?: number
}

export interface AutoDetectResult {
  /** Bounding box of the exact mask, or null when nothing was detected. */
  box: VideoBox | null
  /** Native-resolution mask: opaque white = remove, transparent = keep. */
  mask: HTMLCanvasElement
  /** Native-resolution preview: translucent fill + bright exact outline. */
  overlay: HTMLCanvasElement
  width: number
  height: number
  pixelCount: number
}

interface Component {
  pixels: number[]
  minX: number
  minY: number
  maxX: number
  maxY: number
  edgeSum: number
  score: number
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

function seekTo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup()
      reject(new Error('Timed out while sampling a video frame.'))
    }, 10000)
    const cleanup = () => {
      window.clearTimeout(timeout)
      video.removeEventListener('seeked', onSeeked)
      video.removeEventListener('error', onError)
    }
    const onSeeked = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error('The video could not be sampled for auto-detection.'))
    }
    video.addEventListener('seeked', onSeeked)
    video.addEventListener('error', onError)
    video.currentTime = time
  })
}

/** Dilate a binary map by `radius` px (square structuring element, separable). */
function dilate(src: Uint8Array, width: number, height: number, radius: number) {
  const horizontal = new Uint8Array(src.length)
  for (let y = 0; y < height; y++) {
    const row = y * width
    let windowSum = 0
    for (let x = -radius; x <= radius; x++) {
      if (x >= 0 && x < width) windowSum += src[row + x]
    }
    for (let x = 0; x < width; x++) {
      horizontal[row + x] = windowSum > 0 ? 1 : 0
      const leaving = x - radius
      const entering = x + radius + 1
      if (leaving >= 0) windowSum -= src[row + leaving]
      if (entering < width) windowSum += src[row + entering]
    }
  }
  const out = new Uint8Array(src.length)
  for (let x = 0; x < width; x++) {
    let windowSum = 0
    for (let y = -radius; y <= radius; y++) {
      if (y >= 0 && y < height) windowSum += horizontal[y * width + x]
    }
    for (let y = 0; y < height; y++) {
      out[y * width + x] = windowSum > 0 ? 1 : 0
      const leaving = y - radius
      const entering = y + radius + 1
      if (leaving >= 0) windowSum -= horizontal[leaving * width + x]
      if (entering < height) windowSum += horizontal[entering * width + x]
    }
  }
  return out
}

function connectedComponents(
  binary: Uint8Array,
  edge: Float32Array,
  width: number,
  height: number,
): Component[] {
  const labels = new Int32Array(binary.length).fill(-1)
  const components: Component[] = []
  const stack: number[] = []
  for (let start = 0; start < binary.length; start++) {
    if (!binary[start] || labels[start] !== -1) continue
    const id = components.length
    const component: Component = {
      pixels: [],
      minX: width,
      minY: height,
      maxX: -1,
      maxY: -1,
      edgeSum: 0,
      score: 0,
    }
    stack.length = 0
    stack.push(start)
    labels[start] = id
    while (stack.length) {
      const p = stack.pop() as number
      const x = p % width
      const y = (p - x) / width
      component.pixels.push(p)
      component.edgeSum += edge[p]
      if (x < component.minX) component.minX = x
      if (x > component.maxX) component.maxX = x
      if (y < component.minY) component.minY = y
      if (y > component.maxY) component.maxY = y
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= height) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= width || (dx === 0 && dy === 0)) continue
          const np = ny * width + nx
          if (binary[np] && labels[np] === -1) {
            labels[np] = id
            stack.push(np)
          }
        }
      }
    }
    components.push(component)
  }
  return components
}

/** Build the preview overlay (fill + exact outline) from a white-on-transparent mask. */
export function maskToOverlay(mask: HTMLCanvasElement): HTMLCanvasElement {
  const { width, height } = mask
  const overlay = makeCanvas(width, height)
  const maskCtx = mask.getContext('2d', { willReadFrequently: true })
  const ctx = overlay.getContext('2d')
  if (!maskCtx || !ctx) return overlay
  const { data } = maskCtx.getImageData(0, 0, width, height)
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && data[(y * width + x) * 4 + 3] > 127
  const image = ctx.createImageData(width, height)
  const out = image.data
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!inside(x, y)) continue
      const i = (y * width + x) * 4
      const isOutline =
        !inside(x - 1, y) || !inside(x + 1, y) || !inside(x, y - 1) || !inside(x, y + 1)
      if (isOutline) {
        out[i] = 248
        out[i + 1] = 113
        out[i + 2] = 113
        out[i + 3] = 255
      } else {
        out[i] = 239
        out[i + 1] = 68
        out[i + 2] = 68
        out[i + 3] = 110
      }
    }
  }
  ctx.putImageData(image, 0, 0)
  return overlay
}

/** Bounding box + pixel count of a white-on-transparent mask canvas. */
export function measureMask(mask: HTMLCanvasElement): {
  box: VideoBox | null
  pixelCount: number
} {
  const { width, height } = mask
  const ctx = mask.getContext('2d', { willReadFrequently: true })
  if (!ctx) return { box: null, pixelCount: 0 }
  const { data } = ctx.getImageData(0, 0, width, height)
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  let pixelCount = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 127) {
        pixelCount++
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (!pixelCount) return { box: null, pixelCount: 0 }
  return {
    box: { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
    pixelCount,
  }
}

/**
 * Detect a static watermark: sample frames across the clip, keep pixels that
 * barely change over time (Welford temporal variance) yet carry strong Sobel
 * edge energy in the temporal-mean frame, filter connected components, then
 * dilate the winner by 3px. Restores the video's time and play state.
 */
export async function autoDetectVideoWatermark(
  video: HTMLVideoElement,
  options: AutoDetectOptions = {},
): Promise<AutoDetectResult> {
  const sensitivity = Math.max(0, Math.min(100, options.sensitivity ?? 50))
  const samples = Math.max(2, Math.min(30, Math.round(options.samples ?? 10)))
  const width = video.videoWidth
  const height = video.videoHeight
  if (!width || !height || !Number.isFinite(video.duration) || video.duration <= 0) {
    throw new Error('Load the video before running auto-detection.')
  }

  const originalTime = video.currentTime
  const wasPaused = video.paused
  video.pause()

  const frameCanvas = makeCanvas(width, height)
  const frameCtx = frameCanvas.getContext('2d', { willReadFrequently: true })
  if (!frameCtx) throw new Error('The browser could not create a detection canvas.')

  const count = width * height
  const mean = new Float32Array(count)
  const m2 = new Float32Array(count)
  let taken = 0
  try {
    for (let i = 0; i < samples; i++) {
      // Spread samples over the middle 90% so fades/intros do not dominate.
      const time = video.duration * (0.05 + (0.9 * i) / (samples - 1))
      await seekTo(video, Math.min(time, Math.max(0, video.duration - 0.05)))
      frameCtx.drawImage(video, 0, 0, width, height)
      const { data } = frameCtx.getImageData(0, 0, width, height)
      taken++
      for (let p = 0; p < count; p++) {
        const i4 = p * 4
        const gray = 0.299 * data[i4] + 0.587 * data[i4 + 1] + 0.114 * data[i4 + 2]
        const delta = gray - mean[p]
        mean[p] += delta / taken
        m2[p] += delta * (gray - mean[p])
      }
    }
  } finally {
    await seekTo(video, originalTime).catch(() => undefined)
    if (!wasPaused) void video.play().catch(() => undefined)
  }

  // Sobel edge energy of the temporal-mean frame.
  const edge = new Float32Array(count)
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x
      const gx =
        -mean[p - width - 1] - 2 * mean[p - 1] - mean[p + width - 1] +
        mean[p - width + 1] + 2 * mean[p + 1] + mean[p + width + 1]
      const gy =
        -mean[p - width - 1] - 2 * mean[p - width] - mean[p - width + 1] +
        mean[p + width - 1] + 2 * mean[p + width] + mean[p + width + 1]
      edge[p] = Math.hypot(gx, gy) / 4
    }
  }

  // Higher sensitivity tolerates more temporal change and weaker edges.
  const stdMax = 4 + sensitivity * 0.35
  const edgeMin = 95 - sensitivity * 0.8
  const candidate = new Uint8Array(count)
  for (let p = 0; p < count; p++) {
    const std = Math.sqrt(m2[p] / Math.max(1, taken))
    if (std <= stdMax && edge[p] >= edgeMin) candidate[p] = 1
  }

  const dilated = dilate(candidate, width, height, 3)
  const components = connectedComponents(dilated, edge, width, height)

  const frameArea = width * height
  const plausible = components.filter((c) => {
    const area = c.pixels.length
    const boxW = c.maxX - c.minX + 1
    const boxH = c.maxY - c.minY + 1
    return (
      area >= Math.max(24, frameArea * 0.00005) &&
      area <= frameArea * 0.05 &&
      boxW <= width * 0.4 &&
      boxH <= height * 0.4 &&
      boxW >= 6 &&
      boxH >= 6
    )
  })
  for (const c of plausible) {
    const boxW = c.maxX - c.minX + 1
    const boxH = c.maxY - c.minY + 1
    const fill = c.pixels.length / (boxW * boxH)
    const edgeDensity = c.edgeSum / c.pixels.length
    // Watermarks usually sit near a corner or edge; reward that, plus dense
    // edges and a reasonably filled, compact shape.
    const edgeDistance = Math.min(c.minX, c.minY, width - 1 - c.maxX, height - 1 - c.maxY)
    const cornerBonus = Math.max(0, 1 - edgeDistance / (0.18 * Math.min(width, height)))
    c.score = edgeDensity * (0.35 + fill) * (1 + cornerBonus) * Math.log10(c.pixels.length + 10)
  }
  plausible.sort((a, b) => b.score - a.score)

  const mask = makeCanvas(width, height)
  const maskCtx = mask.getContext('2d')
  if (!maskCtx) throw new Error('The browser could not create the mask canvas.')

  let box: VideoBox | null = null
  let pixelCount = 0
  const best = plausible[0]
  if (best) {
    // Group neighbouring fragments (e.g. letters of one logo) around the winner.
    const padX = Math.max(24, (best.maxX - best.minX + 1) * 0.6)
    const padY = Math.max(24, (best.maxY - best.minY + 1) * 0.6)
    const kept = plausible.filter(
      (c) =>
        c === best ||
        (c.minX <= best.maxX + padX &&
          c.maxX >= best.minX - padX &&
          c.minY <= best.maxY + padY &&
          c.maxY >= best.minY - padY &&
          c.score >= best.score * 0.25),
    )
    const image = maskCtx.createImageData(width, height)
    let minX = width
    let minY = height
    let maxX = -1
    let maxY = -1
    for (const c of kept) {
      for (const p of c.pixels) {
        const i = p * 4
        if (image.data[i + 3] === 255) continue
        image.data[i] = 255
        image.data[i + 1] = 255
        image.data[i + 2] = 255
        image.data[i + 3] = 255
        pixelCount++
        const x = p % width
        const y = (p - x) / width
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
    maskCtx.putImageData(image, 0, 0)
    box = { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
  }

  return { box, mask, overlay: maskToOverlay(mask), width, height, pixelCount }
}
