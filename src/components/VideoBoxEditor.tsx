import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import type { VideoBox, VideoRemovalMethod } from '../types/engine'
import { formatBytes, formatDimensions, formatVideoTime } from '../ui/format'
import {
  autoDetectVideoWatermark,
  maskToOverlay,
  measureMask,
} from '../utils/autoDetectVideoWatermark'
import type { LoadedVideo } from '../ui/format'
import {
  AlertIcon,
  BoxIcon,
  PauseIcon,
  PlayIcon,
  SparkleIcon,
  TrashIcon,
  VolumeIcon,
  VolumeMuteIcon,
  XIcon,
} from './Icons'

export interface EditableVideoBox extends VideoBox {
  id: string
}

type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

type DragState =
  | {
      kind: 'draw'
      pointerId: number
      startX: number
      startY: number
      draftBox: VideoBox
    }
  | {
      kind: 'move'
      pointerId: number
      boxId: string
      startX: number
      startY: number
      originBox: VideoBox
    }
  | {
      kind: 'resize'
      pointerId: number
      boxId: string
      handle: ResizeHandle
      startX: number
      startY: number
      originBox: VideoBox
    }

interface VideoBoxEditorProps {
  video: LoadedVideo
  isBusy: boolean
  error: string | null
  onDismissError: () => void
  onSubmit: (
    boxes: VideoBox[],
    method: VideoRemovalMethod,
    startTimeSec?: number,
    endTimeSec?: number,
    maskCanvas?: HTMLCanvasElement,
  ) => void
  isActive?: boolean
}

const VIDEO_METHODS: readonly {
  id: VideoRemovalMethod
  label: string
  hint: string
}[] = [
  {
    id: 'ai-migan',
    label: 'AI Clean (MI-GAN)',
    hint: 'AI frame-by-frame reconstruction · best balance of speed & quality',
  },
  {
    id: 'ai-lama',
    label: 'AI Ultra (LaMa)',
    hint: 'Highest AI quality per frame · slower on long clips (~208 MB first download)',
  },
  {
    id: 'delogo',
    label: 'Fast Blur (delogo)',
    hint: 'Instant FFmpeg blur · best only for flat/solid backgrounds',
  },
]

const HANDLES: { id: ResizeHandle; style: CSSProperties; cursor: string }[] = [
  { id: 'nw', style: { left: 0, top: 0 }, cursor: 'nwse-resize' },
  { id: 'n', style: { left: '50%', top: 0 }, cursor: 'ns-resize' },
  { id: 'ne', style: { left: '100%', top: 0 }, cursor: 'nesw-resize' },
  { id: 'e', style: { left: '100%', top: '50%' }, cursor: 'ew-resize' },
  { id: 'se', style: { left: '100%', top: '100%' }, cursor: 'nwse-resize' },
  { id: 's', style: { left: '50%', top: '100%' }, cursor: 'ns-resize' },
  { id: 'sw', style: { left: 0, top: '100%' }, cursor: 'nesw-resize' },
  { id: 'w', style: { left: 0, top: '50%' }, cursor: 'ew-resize' },
]

function sliderStyle(value: number, min: number, max: number): CSSProperties {
  return {
    '--attr-min': min,
    '--attr-max': max,
    '--control-value': value,
  } as CSSProperties
}

function clampBox(box: VideoBox, frameW: number, frameH: number): VideoBox {
  const minSize = Math.min(4, frameW, frameH)
  const w = Math.max(minSize, Math.min(frameW, Math.round(box.width)))
  const h = Math.max(minSize, Math.min(frameH, Math.round(box.height)))
  const x = Math.max(0, Math.min(frameW - w, Math.round(box.x)))
  const y = Math.max(0, Math.min(frameH - h, Math.round(box.y)))
  return { x, y, width: w, height: h }
}

function parseOptionalSeconds(value: string): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : NaN
}

export function VideoBoxEditor({
  video,
  isBusy,
  error,
  onDismissError,
  onSubmit,
  isActive = true,
}: VideoBoxEditorProps) {
  const startId = useId()
  const endId = useId()
  const scrubId = useId()

  const stageRef = useRef<HTMLDivElement>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const videoElRef = useRef<HTMLVideoElement>(null)
  const nextBoxNumRef = useRef(1)

  const [frameSize, setFrameSize] = useState<{ width: number; height: number }>({
    width: Math.min(video.width, 960),
    height: Math.min(video.height, 540),
  })
  const [method, setMethod] = useState<VideoRemovalMethod>('ai-migan')
  const [boxes, setBoxes] = useState<EditableVideoBox[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draftBox, setDraftBox] = useState<VideoBox | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [isMuted, setIsMuted] = useState(true)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(video.durationSec)
  const [startInput, setStartInput] = useState('')
  const [endInput, setEndInput] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [detectMode, setDetectMode] = useState<'auto' | 'manual'>('auto')
  const [sensitivity, setSensitivity] = useState(50)
  const [isDetecting, setIsDetecting] = useState(false)
  const [detectedBox, setDetectedBox] = useState<VideoBox | null>(null)
  const [maskPixelCount, setMaskPixelCount] = useState(0)
  const [hasMask, setHasMask] = useState(false)
  const [refineTool, setRefineTool] = useState<'brush' | 'eraser'>('brush')
  const [brushSize, setBrushSize] = useState(24)
  const [copiedCoords, setCopiedCoords] = useState(false)

  const dragRef = useRef<DragState | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const detectRunRef = useRef(0)
  const paintingRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null)
  const paintSegmentRef = useRef<((a: number, b: number, c: number, d: number) => void) | null>(null)

  // Reset boxes when a different video loads.
  useEffect(() => {
    setBoxes([])
    setSelectedId(null)
    setDraftBox(null)
    setCurrentTime(0)
    setDuration(video.durationSec)
    setStartInput('')
    setEndInput('')
    setLocalError(null)
    setIsPlaying(false)
    setDetectedBox(null)
    setMaskPixelCount(0)
    setHasMask(false)
    setCopiedCoords(false)
    maskCanvasRef.current = null
    detectRunRef.current++
    nextBoxNumRef.current = 1
  }, [video.previewUrl, video.durationSec])

  // Keep video frame fitted cleanly at exact native aspect ratio.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    const updateSize = () => {
      const rect = stage.getBoundingClientRect()
      const padX = window.innerWidth >= 640 ? 48 : 24
      const padY = window.innerWidth >= 640 ? 32 : 20
      const availW = Math.max(180, rect.width - padX)
      const availH = Math.max(140, rect.height - padY)
      const scale = Math.min(availW / video.width, availH / video.height)
      setFrameSize({
        width: Math.max(1, Math.round(video.width * scale)),
        height: Math.max(1, Math.round(video.height * scale)),
      })
    }

    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [video.width, video.height])

  const displayToNative = useCallback(
    (clientX: number, clientY: number) => {
      const overlay = overlayRef.current
      if (!overlay) return { x: 0, y: 0 }
      const rect = overlay.getBoundingClientRect()
      const scaleX = video.width / Math.max(1, rect.width)
      const scaleY = video.height / Math.max(1, rect.height)
      const x = Math.max(0, Math.min(video.width, (clientX - rect.left) * scaleX))
      const y = Math.max(0, Math.min(video.height, (clientY - rect.top) * scaleY))
      return { x, y }
    },
    [video.width, video.height],
  )

  const togglePlay = useCallback(() => {
    const el = videoElRef.current
    if (!el) return
    if (el.paused) {
      void el.play().catch(() => undefined)
    } else {
      el.pause()
    }
  }, [])

  const seekTo = useCallback(
    (time: number) => {
      const el = videoElRef.current
      const clamped = Math.max(0, Math.min(duration || 0, time))
      if (el) el.currentTime = clamped
      setCurrentTime(clamped)
    },
    [duration],
  )

  const deleteBox = useCallback((id: string) => {
    setBoxes((prev) => prev.filter((box) => box.id !== id))
    setSelectedId((prev) => (prev === id ? null : prev))
  }, [])

  // Keyboard shortcuts for deleting selected box or toggling playback.
  useEffect(() => {
    if (!isActive) return
    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false
      const tag = target.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (isBusy || isEditable(event.target)) return
      if ((event.key === 'Delete' || event.key === 'Backspace') && selectedId) {
        event.preventDefault()
        deleteBox(selectedId)
      } else if (event.code === 'Space') {
        event.preventDefault()
        togglePlay()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isActive, isBusy, selectedId, deleteBox, togglePlay])

  const handleOverlayPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (isBusy || event.button !== 0) return
      const overlay = overlayRef.current
      if (!overlay) return

      // Pause playback so the user gets a crisp frame while drawing a box.
      const el = videoElRef.current
      if (el && !el.paused) el.pause()

      const { x, y } = displayToNative(event.clientX, event.clientY)
      setLocalError(null)
      if (detectMode === 'auto') {
        if (isDetecting) return
        paintingRef.current = { pointerId: event.pointerId, lastX: x, lastY: y }
        paintSegmentRef.current?.(x, y, x, y)
        overlay.setPointerCapture(event.pointerId)
        return
      }
      setSelectedId(null)
      const initial: VideoBox = { x, y, width: 0, height: 0 }
      setDraftBox(initial)
      dragRef.current = {
        kind: 'draw',
        pointerId: event.pointerId,
        startX: x,
        startY: y,
        draftBox: initial,
      }
      overlay.setPointerCapture(event.pointerId)
    },
    [isBusy, displayToNative, detectMode, isDetecting],
  )

  const startMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, box: EditableVideoBox) => {
      if (isBusy || event.button !== 0) return
      event.stopPropagation()
      const el = videoElRef.current
      if (el && !el.paused) el.pause()

      const { x, y } = displayToNative(event.clientX, event.clientY)
      setSelectedId(box.id)
      setLocalError(null)
      dragRef.current = {
        kind: 'move',
        pointerId: event.pointerId,
        boxId: box.id,
        startX: x,
        startY: y,
        originBox: { x: box.x, y: box.y, width: box.width, height: box.height },
      }
      overlayRef.current?.setPointerCapture(event.pointerId)
    },
    [isBusy, displayToNative],
  )

  const startResize = useCallback(
    (
      event: ReactPointerEvent<HTMLDivElement>,
      box: EditableVideoBox,
      handle: ResizeHandle,
    ) => {
      if (isBusy || event.button !== 0) return
      event.stopPropagation()
      const el = videoElRef.current
      if (el && !el.paused) el.pause()

      const { x, y } = displayToNative(event.clientX, event.clientY)
      setSelectedId(box.id)
      dragRef.current = {
        kind: 'resize',
        pointerId: event.pointerId,
        boxId: box.id,
        handle,
        startX: x,
        startY: y,
        originBox: { x: box.x, y: box.y, width: box.width, height: box.height },
      }
      overlayRef.current?.setPointerCapture(event.pointerId)
    },
    [isBusy, displayToNative],
  )

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const painting = paintingRef.current
      if (painting && painting.pointerId === event.pointerId) {
        const point = displayToNative(event.clientX, event.clientY)
        paintSegmentRef.current?.(painting.lastX, painting.lastY, point.x, point.y)
        painting.lastX = point.x
        painting.lastY = point.y
        return
      }
      const state = dragRef.current
      if (!state || state.pointerId !== event.pointerId) return
      const { x, y } = displayToNative(event.clientX, event.clientY)

      if (state.kind === 'draw') {
        const next: VideoBox = {
          x: Math.min(state.startX, x),
          y: Math.min(state.startY, y),
          width: Math.abs(x - state.startX),
          height: Math.abs(y - state.startY),
        }
        state.draftBox = next
        setDraftBox(next)
        return
      }

      const dx = x - state.startX
      const dy = y - state.startY

      if (state.kind === 'move') {
        const moved = clampBox(
          {
            x: state.originBox.x + dx,
            y: state.originBox.y + dy,
            width: state.originBox.width,
            height: state.originBox.height,
          },
          video.width,
          video.height,
        )
        setBoxes((prev) =>
          prev.map((box) => (box.id === state.boxId ? { ...box, ...moved } : box)),
        )
        return
      }

      if (state.kind === 'resize') {
        const o = state.originBox
        let left = o.x
        let top = o.y
        let right = o.x + o.width
        let bottom = o.y + o.height

        if (state.handle.includes('w')) left = Math.min(right - 4, Math.max(0, o.x + dx))
        if (state.handle.includes('e')) right = Math.max(left + 4, Math.min(video.width, o.x + o.width + dx))
        if (state.handle.includes('n')) top = Math.min(bottom - 4, Math.max(0, o.y + dy))
        if (state.handle.includes('s')) bottom = Math.max(top + 4, Math.min(video.height, o.y + o.height + dy))

        const resized = clampBox(
          { x: left, y: top, width: right - left, height: bottom - top },
          video.width,
          video.height,
        )
        setBoxes((prev) =>
          prev.map((box) => (box.id === state.boxId ? { ...box, ...resized } : box)),
        )
      }
    },
    [displayToNative, video.width, video.height],
  )

  const finishDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const overlay = overlayRef.current
      if (overlay?.hasPointerCapture(event.pointerId)) {
        overlay.releasePointerCapture(event.pointerId)
      }
      if (paintingRef.current?.pointerId === event.pointerId) {
        paintingRef.current = null
        if (maskCanvasRef.current) {
          const measured = measureMask(maskCanvasRef.current)
          setDetectedBox(measured.box)
          setMaskPixelCount(measured.pixelCount)
          setCopiedCoords(false)
        }
        return
      }
      const state = dragRef.current
      if (!state || state.pointerId !== event.pointerId) return
      dragRef.current = null

      if (state.kind === 'draw') {
        const minNativeW = Math.max(6, Math.round((6 / Math.max(1, frameSize.width)) * video.width))
        const minNativeH = Math.max(6, Math.round((6 / Math.max(1, frameSize.height)) * video.height))
        if (state.draftBox.width >= minNativeW && state.draftBox.height >= minNativeH) {
          const id = `box-${nextBoxNumRef.current++}`
          const clamped = clampBox(state.draftBox, video.width, video.height)
          setBoxes((prev) => [...prev, { id, ...clamped }])
          setSelectedId(id)
        }
        setDraftBox(null)
      }
    },
    [frameSize.width, frameSize.height, video.width, video.height],
  )

  const drawOverlay = useCallback((source: HTMLCanvasElement) => {
    const canvas = overlayCanvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    if (canvas.width !== source.width) canvas.width = source.width
    if (canvas.height !== source.height) canvas.height = source.height
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(source, 0, 0)
  }, [])

  const runDetection = useCallback(
    async (sens: number) => {
      const el = videoElRef.current
      if (!el || isBusy) return
      const runId = ++detectRunRef.current
      setIsDetecting(true)
      setLocalError(null)
      setCopiedCoords(false)
      try {
        if (el.readyState < 1) {
          await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => reject(new Error('Video metadata timed out.')), 10000)
            el.addEventListener(
              'loadedmetadata',
              () => {
                window.clearTimeout(timeout)
                resolve()
              },
              { once: true },
            )
          })
        }
        const result = await autoDetectVideoWatermark(el, { sensitivity: sens })
        if (detectRunRef.current !== runId) return
        maskCanvasRef.current = result.mask
        setDetectedBox(result.box)
        setMaskPixelCount(result.pixelCount)
        setHasMask(true)
        drawOverlay(result.overlay)
        if (!result.box) {
          setLocalError(
            'No static watermark detected. Raise Sensitivity, paint it with Brush, or switch to Manual.',
          )
        }
      } catch (err) {
        if (detectRunRef.current === runId) {
          setLocalError(err instanceof Error ? err.message : 'Auto-detection failed.')
        }
      } finally {
        if (detectRunRef.current === runId) setIsDetecting(false)
      }
    },
    [isBusy, drawOverlay],
  )

  // Auto-run on load / mode switch; sensitivity changes re-run cleanly (debounced).
  useEffect(() => {
    if (detectMode !== 'auto' || !isActive || isBusy) return
    const timer = window.setTimeout(() => void runDetection(sensitivity), 450)
    return () => window.clearTimeout(timer)
  }, [detectMode, isActive, isBusy, sensitivity, video.previewUrl, runDetection])

  const ensureMask = useCallback(() => {
    if (!maskCanvasRef.current) {
      const canvas = document.createElement('canvas')
      canvas.width = video.width
      canvas.height = video.height
      maskCanvasRef.current = canvas
      setHasMask(true)
    }
    return maskCanvasRef.current
  }, [video.width, video.height])

  const paintSegment = useCallback(
    (fromX: number, fromY: number, toX: number, toY: number) => {
      const mask = ensureMask()
      const ctx = mask.getContext('2d')
      if (!ctx) return
      ctx.save()
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.lineWidth = brushSize
      ctx.globalCompositeOperation = refineTool === 'eraser' ? 'destination-out' : 'source-over'
      ctx.strokeStyle = '#fff'
      ctx.beginPath()
      ctx.moveTo(fromX, fromY)
      ctx.lineTo(toX, toY)
      ctx.stroke()
      ctx.restore()
      drawOverlay(maskToOverlay(mask))
    },
    [ensureMask, brushSize, refineTool, drawOverlay],
  )

  paintSegmentRef.current = paintSegment

  const copyCoordsForColab = useCallback(async () => {
    if (!detectedBox) return
    const cropX = Math.max(
      0,
      Math.min(video.width - Math.min(512, video.width), Math.round(detectedBox.x + detectedBox.width / 2 - 256)),
    )
    const cropY = Math.max(
      0,
      Math.min(video.height - Math.min(512, video.height), Math.round(detectedBox.y + detectedBox.height / 2 - 256)),
    )
    const text = [
      `x=${detectedBox.x}, y=${detectedBox.y}, width=${detectedBox.width}, height=${detectedBox.height}`,
      `crop512_x=${cropX}, crop512_y=${cropY}`,
      `mask_in_crop_x=${detectedBox.x - cropX}, mask_in_crop_y=${detectedBox.y - cropY}`,
      `video_width=${video.width}, video_height=${video.height}`,
    ].join('\n')
    try {
      await navigator.clipboard.writeText(text)
      setCopiedCoords(true)
    } catch {
      setLocalError('Clipboard copy was blocked by the browser.')
    }
  }, [detectedBox, video.width, video.height])

  const handleSubmit = useCallback(() => {
    if (isBusy || isDetecting) return
    setLocalError(null)
    if (detectMode === 'auto' && (!detectedBox || !maskCanvasRef.current || maskPixelCount === 0)) {
      setLocalError('Auto-detect or paint the exact watermark outline first.')
      return
    }
    if (detectMode === 'manual' && boxes.length === 0) {
      setLocalError('Draw at least one box over a watermark first.')
      return
    }

    const startTimeSec = parseOptionalSeconds(startInput)
    const endTimeSec = parseOptionalSeconds(endInput)

    if (startTimeSec !== undefined && (Number.isNaN(startTimeSec) || startTimeSec < 0)) {
      setLocalError('Start time must be 0 or greater.')
      return
    }
    if (
      endTimeSec !== undefined &&
      (Number.isNaN(endTimeSec) || endTimeSec <= (startTimeSec ?? 0))
    ) {
      setLocalError('End time must be greater than start time.')
      return
    }
    if (duration > 0 && endTimeSec !== undefined && endTimeSec > duration + 0.05) {
      setLocalError(`End time cannot exceed video duration (${duration.toFixed(1)}s).`)
      return
    }

    if (detectMode === 'auto' && detectedBox && maskCanvasRef.current) {
      const maskClone = document.createElement('canvas')
      maskClone.width = maskCanvasRef.current.width
      maskClone.height = maskCanvasRef.current.height
      maskClone.getContext('2d')?.drawImage(maskCanvasRef.current, 0, 0)
      onSubmit([detectedBox], method, startTimeSec, endTimeSec, maskClone)
      return
    }
    const payload: VideoBox[] = boxes.map(({ x, y, width, height }) => ({
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
    }))
    onSubmit(payload, method, startTimeSec, endTimeSec)
  }, [
    isBusy,
    isDetecting,
    detectMode,
    detectedBox,
    maskPixelCount,
    boxes,
    method,
    startInput,
    endInput,
    duration,
    onSubmit,
  ])

  const activeMethodMeta = VIDEO_METHODS.find((m) => m.id === method) ?? VIDEO_METHODS[0]
  const combinedError = error ?? localError
  const parsedStart = parseOptionalSeconds(startInput)
  const parsedEnd = parseOptionalSeconds(endInput)
  const hasValidHighlight =
    duration > 0 &&
    ((parsedStart !== undefined && Number.isFinite(parsedStart) && parsedStart >= 0) ||
      (parsedEnd !== undefined && Number.isFinite(parsedEnd) && parsedEnd > 0))
  const highlightStartPct = hasValidHighlight
    ? Math.max(0, Math.min(100, ((parsedStart ?? 0) / duration) * 100))
    : 0
  const highlightEndPct = hasValidHighlight
    ? Math.max(highlightStartPct, Math.min(100, ((parsedEnd ?? duration) / duration) * 100))
    : 100

  const toPct = (val: number, max: number) => `${(val / Math.max(1, max)) * 100}%`

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Top toolbar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-3 py-2 sm:px-4"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border)',
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="max-w-[140px] truncate text-xs font-medium text-[var(--wm-text)] sm:max-w-[190px] xl:max-w-[240px]"
            title={video.name}
          >
            {video.name}
          </span>
          <span
            className="rounded border px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--wm-text-muted)]"
            style={{
              backgroundColor: 'var(--wm-bg-subtle)',
              borderColor: 'var(--wm-border)',
            }}
          >
            {formatDimensions(video.width, video.height)} px
          </span>
          <span className="text-[11px] tabular-nums text-[var(--wm-text-muted)]">
            {formatVideoTime(duration)}
          </span>
          <span className="hidden text-[11px] tabular-nums text-[var(--wm-text-dim)] xl:inline">
            {formatBytes(video.sizeBytes)}
          </span>
        </div>

        <div
          className="flex items-center gap-0.5 rounded-lg border p-0.5"
          style={{ backgroundColor: 'var(--wm-bg-subtle)', borderColor: 'var(--wm-border)' }}
          role="radiogroup"
          aria-label="Watermark selection mode"
        >
          {(
            [
              { id: 'auto', label: 'Auto Detect' },
              { id: 'manual', label: 'Manual' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={detectMode === opt.id}
              disabled={isBusy || isDetecting}
              onClick={() => setDetectMode(opt.id)}
              className="wm-btn h-7 rounded-md px-2.5 text-[11px]"
              style={{
                backgroundColor: detectMode === opt.id ? 'var(--wm-accent-soft)' : 'transparent',
                color: detectMode === opt.id ? '#99f6e4' : 'var(--wm-text-muted)',
                borderColor: detectMode === opt.id ? 'rgba(45, 212, 191, 0.42)' : 'transparent',
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* 3-option Video Removal Method selector */}
        <div
          className="flex flex-wrap items-center gap-0.5 rounded-lg border p-0.5"
          style={{
            backgroundColor: 'var(--wm-bg-subtle)',
            borderColor: 'var(--wm-border)',
          }}
          role="radiogroup"
          aria-label="Video watermark removal method"
        >
          {VIDEO_METHODS.map((opt) => {
            const active = method === opt.id
            const isAI = opt.id !== 'delogo'
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={isBusy}
                onClick={() => setMethod(opt.id)}
                className="wm-btn h-7 rounded-md px-2.5 text-[11px]"
                style={{
                  backgroundColor: active
                    ? isAI
                      ? 'var(--wm-accent-soft)'
                      : 'var(--wm-surface-active)'
                    : 'transparent',
                  color: active
                    ? isAI
                      ? '#99f6e4'
                      : 'var(--wm-text)'
                    : 'var(--wm-text-muted)',
                  borderColor: active
                    ? isAI
                      ? 'rgba(45, 212, 191, 0.42)'
                      : 'var(--wm-border-ui)'
                    : 'transparent',
                }}
              >
                {opt.label}
              </button>
            )
          })}
        </div>

        {/* Active box chips summary */}
        <div className="flex items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium tabular-nums"
            style={{
              backgroundColor: boxes.length > 0 ? 'var(--wm-danger-soft)' : 'var(--wm-bg-subtle)',
              borderColor: boxes.length > 0 ? 'var(--wm-danger-border)' : 'var(--wm-border)',
              color: boxes.length > 0 ? '#fecaca' : 'var(--wm-text-muted)',
            }}
          >
            <BoxIcon className="h-3.5 w-3.5" />
            <span>
              {detectMode === 'auto'
                ? detectedBox
                  ? '1 outline'
                  : '0 outlines'
                : `${boxes.length} ${boxes.length === 1 ? 'box' : 'boxes'}`}
            </span>
          </span>
        </div>
      </div>

      {/* Compact inline method & draw hint (kept above video so bottom corners stay clear) */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-center gap-x-2.5 gap-y-0.5 border-b px-4 py-1 text-center text-[11px]"
        style={{
          backgroundColor: method === 'ai-lama' ? 'var(--wm-accent-soft)' : 'var(--wm-bg-subtle)',
          borderColor: method === 'ai-lama' ? 'rgba(45, 212, 191, 0.25)' : 'var(--wm-border)',
          color: method === 'ai-lama' ? '#ccfbf1' : 'var(--wm-text-muted)',
        }}
      >
        {method !== 'delogo' && (
          <SparkleIcon className="h-3 w-3 shrink-0 text-[var(--wm-accent)]" />
        )}
        <span>{activeMethodMeta.hint}</span>
        {detectMode === 'auto' && (
          <>
            <span aria-hidden="true" className="opacity-45">·</span>
            <span className="font-medium text-[var(--wm-text)]">
              {isDetecting
                ? 'Auto-detecting static watermark…'
                : detectedBox
                  ? `Exact outline ${detectedBox.width}×${detectedBox.height} · ${maskPixelCount.toLocaleString()} px — refine, then Confirm & Remove`
                  : 'Auto-detect will outline the static watermark'}
            </span>
          </>
        )}
        {detectMode === 'manual' && boxes.length === 0 && !draftBox && (
          <>
            <span aria-hidden="true" className="opacity-45">
              ·
            </span>
            <span className="font-medium text-[var(--wm-text)]">
              Pause on a watermark frame and drag to draw a box
            </span>
          </>
        )}
      </div>

      {/* Inline error banner */}
      {combinedError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2 text-xs sm:text-sm"
          style={{
            backgroundColor: 'var(--wm-danger-soft)',
            borderColor: 'var(--wm-danger-border)',
            color: '#fecaca',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertIcon className="h-4 w-4 shrink-0 text-[var(--wm-danger)]" />
            <span>{combinedError}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setLocalError(null)
              onDismissError()
            }}
            className="wm-btn wm-btn-ghost px-2 py-1 text-xs text-[#fecaca]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Video frame stage with interactive box overlay */}
      <div
        ref={stageRef}
        className="wm-stage relative flex min-h-[220px] w-full flex-1 items-center justify-center overflow-hidden p-3 sm:p-4"
      >
        <div
          className="relative mx-auto shrink-0 overflow-hidden rounded-lg bg-black shadow-2xl"
          style={{
            width: `${frameSize.width}px`,
            height: `${frameSize.height}px`,
            outline: '1px solid rgba(255, 255, 255, 0.16)',
          }}
        >
          <video
            ref={videoElRef}
            src={video.previewUrl}
            muted={isMuted}
            playsInline
            preload="auto"
            className="block h-full w-full"
            onLoadedMetadata={(e) => {
              if (Number.isFinite(e.currentTarget.duration)) {
                setDuration(e.currentTarget.duration)
              }
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
          />

          {/* Interactive overlay layer mapped 1:1 to exact video display pixels (never CSS-scaled) */}
          <div
            ref={overlayRef}
            className="absolute inset-0 touch-none select-none"
            style={{ cursor: isBusy ? 'default' : 'crosshair' }}
            onPointerDown={handleOverlayPointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            role="application"
            aria-label="Watermark box editor. Drag to draw boxes around video watermarks."
          >
            {detectMode === 'auto' && (
              <canvas
                ref={overlayCanvasRef}
                width={video.width}
                height={video.height}
                className="pointer-events-none absolute inset-0 h-full w-full"
                aria-label="Exact detected watermark outline preview"
              />
            )}
            {(detectMode === 'manual' ? boxes : []).map((box, index) => {
              const isSelected = box.id === selectedId
              const scaleX = frameSize.width / Math.max(1, video.width)
              const scaleY = frameSize.height / Math.max(1, video.height)
              const dispX = box.x * scaleX
              const dispY = box.y * scaleY
              const dispW = box.width * scaleX
              const dispH = box.height * scaleY
              const dispBottom = dispY + dispH

              // Flip badge inside/below/right so dimensions & delete button are never clipped.
              const nearRightEdge = frameSize.width - dispX < 112 && dispX + dispW >= 112
              const nearTopEdge = dispY < 26
              const roomBelow = frameSize.height - dispBottom >= 24

              const badgePosition: CSSProperties = nearTopEdge
                ? roomBelow
                  ? { top: 'calc(100% + 4px)' }
                  : { top: '4px' }
                : { bottom: 'calc(100% + 4px)' }

              if (nearRightEdge) {
                badgePosition.right = 0
              } else {
                badgePosition.left = 0
              }

              // Hide edge mid-handles on small boxes (<60px) so they never cover the watermark.
              const isSmallBox = dispW < 60 || dispH < 60
              const visibleHandles = isSmallBox
                ? HANDLES.filter(
                    (h) =>
                      h.id === 'nw' || h.id === 'ne' || h.id === 'se' || h.id === 'sw',
                  )
                : HANDLES

              return (
                <div
                  key={box.id}
                  onPointerDown={(e) => startMove(e, box)}
                  className="absolute"
                  style={{
                    left: toPct(box.x, video.width),
                    top: toPct(box.y, video.height),
                    width: toPct(box.width, video.width),
                    height: toPct(box.height, video.height),
                    backgroundColor: isSelected
                      ? 'rgba(239, 68, 68, 0.28)'
                      : 'rgba(239, 68, 68, 0.20)',
                    border: isSelected
                      ? '1.5px solid #fca5a5'
                      : '1.5px solid rgba(248, 113, 113, 0.85)',
                    boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.45)',
                    cursor: isBusy ? 'default' : 'move',
                  }}
                >
                  {/* Compact screen-pixel badge (~20px tall) */}
                  <div
                    className="pointer-events-auto absolute z-10 inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] leading-none font-medium whitespace-nowrap shadow"
                    style={{
                      ...badgePosition,
                      height: '20px',
                      maxWidth: `${Math.max(84, frameSize.width - 8)}px`,
                      backgroundColor: isSelected ? '#dc2626' : 'rgba(15, 19, 26, 0.92)',
                      color: '#fef2f2',
                      border: '1px solid rgba(248, 113, 113, 0.5)',
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <span>#{index + 1}</span>
                    <span className="tabular-nums opacity-85">
                      {Math.round(box.width)}×{Math.round(box.height)}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        deleteBox(box.id)
                      }}
                      className="inline-flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded-sm hover:bg-white/20"
                      aria-label={`Delete box ${index + 1}`}
                    >
                      <XIcon className="h-2.5 w-2.5" />
                    </button>
                  </div>

                  {/* Tiny 5x5px visual handle dots (1px border) inside comfortable 12x12px hit targets */}
                  {isSelected &&
                    visibleHandles.map((handle) => (
                      <div
                        key={handle.id}
                        onPointerDown={(e) => startResize(e, box, handle.id)}
                        className="absolute z-20 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center"
                        style={{
                          ...handle.style,
                          width: '12px',
                          height: '12px',
                          cursor: handle.cursor,
                        }}
                        aria-hidden="true"
                      >
                        <span
                          className="block rounded-full bg-white shadow"
                          style={{
                            width: '5px',
                            height: '5px',
                            border: '1px solid #0b0d10',
                          }}
                        />
                      </div>
                    ))}
                </div>
              )
            })}

            {/* In-progress draw box */}
            {draftBox && draftBox.width > 1 && draftBox.height > 1 && (
              <div
                className="pointer-events-none absolute"
                style={{
                  left: toPct(draftBox.x, video.width),
                  top: toPct(draftBox.y, video.height),
                  width: toPct(draftBox.width, video.width),
                  height: toPct(draftBox.height, video.height),
                  backgroundColor: 'rgba(239, 68, 68, 0.25)',
                  border: '1.5px dashed #fca5a5',
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Custom video transport bar (keeps video overlay 100% unobstructed) */}
      <div
        className="shrink-0 border-t px-3 py-2 sm:px-4"
        style={{
          backgroundColor: 'var(--wm-bg-subtle)',
          borderColor: 'var(--wm-border)',
        }}
      >
        <div className="mx-auto flex max-w-6xl items-center gap-3">
          <button
            type="button"
            className="wm-btn wm-btn-secondary h-8 w-8 shrink-0 p-0"
            onClick={togglePlay}
            aria-label={isPlaying ? 'Pause video' : 'Play video'}
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
          >
            {isPlaying ? <PauseIcon className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />}
          </button>

          <span className="w-[46px] shrink-0 text-right text-[11px] tabular-nums text-[var(--wm-text)]">
            {formatVideoTime(currentTime)}
          </span>

          <div className="relative flex flex-1 items-center">
            {hasValidHighlight && (
              <div
                className="pointer-events-none absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
                style={{
                  left: `${highlightStartPct}%`,
                  width: `${Math.max(0.5, highlightEndPct - highlightStartPct)}%`,
                  backgroundColor: 'rgba(239, 68, 68, 0.35)',
                }}
                aria-hidden="true"
              />
            )}
            <label htmlFor={scrubId} className="sr-only">
              Seek video timeline
            </label>
            <input
              id={scrubId}
              type="range"
              min={0}
              max={duration > 0 ? duration : 1}
              step={0.05}
              value={Math.min(currentTime, duration > 0 ? duration : 1)}
              onChange={(e) => seekTo(Number(e.target.value))}
              className="wm-slider relative z-10"
              style={sliderStyle(currentTime, 0, duration > 0 ? duration : 1)}
              aria-valuetext={formatVideoTime(currentTime)}
            />
          </div>

          <span className="w-[46px] shrink-0 text-[11px] tabular-nums text-[var(--wm-text-muted)]">
            {formatVideoTime(duration)}
          </span>

          <button
            type="button"
            className="wm-btn wm-btn-ghost h-8 w-8 shrink-0 p-0"
            onClick={() => setIsMuted((m) => !m)}
            aria-label={isMuted ? 'Unmute video' : 'Mute video'}
          >
            {isMuted ? (
              <VolumeMuteIcon className="h-4 w-4" />
            ) : (
              <VolumeIcon className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Bottom editing dock: optional time range + boxes + CTA */}
      <div
        className="shrink-0 border-t px-3 py-2.5 sm:px-4"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border)',
        }}
      >
        {detectMode === 'auto' && (
          <div className="mx-auto mb-2.5 flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 border-b pb-2.5" style={{ borderColor: 'var(--wm-border)' }}>
            <button
              type="button"
              className="wm-btn wm-btn-secondary h-8 px-3 text-xs"
              disabled={isBusy || isDetecting}
              onClick={() => void runDetection(sensitivity)}
            >
              {isDetecting ? 'Detecting…' : 'Auto-Detect Watermark'}
            </button>
            <label className="flex items-center gap-2 text-xs text-[var(--wm-text-muted)]">
              Sensitivity {sensitivity}%
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={sensitivity}
                disabled={isBusy}
                onChange={(e) => setSensitivity(Number(e.target.value))}
                className="wm-slider w-32"
                style={sliderStyle(sensitivity, 0, 100)}
                aria-label="Auto-detection sensitivity"
              />
            </label>
            <div className="flex items-center gap-0.5 rounded-lg border p-0.5" style={{ backgroundColor: 'var(--wm-bg-subtle)', borderColor: 'var(--wm-border)' }} role="radiogroup" aria-label="Refine tool">
              {(['brush', 'eraser'] as const).map((tool) => (
                <button
                  key={tool}
                  type="button"
                  role="radio"
                  aria-checked={refineTool === tool}
                  disabled={isBusy || isDetecting}
                  onClick={() => setRefineTool(tool)}
                  className="wm-btn h-7 rounded-md px-2.5 text-[11px] capitalize"
                  style={{
                    backgroundColor: refineTool === tool ? 'var(--wm-surface-active)' : 'transparent',
                    color: refineTool === tool ? 'var(--wm-text)' : 'var(--wm-text-muted)',
                    borderColor: 'transparent',
                  }}
                >
                  {tool === 'brush' ? 'Brush' : 'Eraser'}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-[var(--wm-text-muted)]">
              Brush {brushSize}px
              <input
                type="range"
                min={4}
                max={80}
                step={2}
                value={brushSize}
                disabled={isBusy}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="wm-slider w-24"
                style={sliderStyle(brushSize, 4, 80)}
                aria-label="Refine brush size"
              />
            </label>
            <button
              type="button"
              className="wm-btn wm-btn-secondary h-8 px-3 text-xs"
              disabled={!detectedBox || isBusy || isDetecting}
              onClick={() => void copyCoordsForColab()}
            >
              {copiedCoords ? 'Copied ✓' : 'Copy Coords for Colab'}
            </button>
            {hasMask && detectedBox && (
              <span className="text-[11px] tabular-nums text-[var(--wm-text-muted)]">
                x={detectedBox.x} y={detectedBox.y} {detectedBox.width}×{detectedBox.height}
              </span>
            )}
          </div>
        )}
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          {/* Timed watermark controls */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex items-center gap-1.5">
              <label
                htmlFor={startId}
                className="text-xs font-medium text-[var(--wm-text-muted)]"
              >
                Start (sec)
              </label>
              <input
                id={startId}
                type="number"
                min={0}
                max={duration > 0 ? Number(duration.toFixed(2)) : undefined}
                step={0.1}
                placeholder="0.0"
                value={startInput}
                onChange={(e) => {
                  setStartInput(e.target.value)
                  setLocalError(null)
                }}
                className="h-8 w-20 rounded-lg border px-2 text-xs tabular-nums text-[var(--wm-text)] focus-visible:outline-2 focus-visible:outline-[var(--wm-accent)]"
                style={{
                  backgroundColor: 'var(--wm-bg-subtle)',
                  borderColor: 'var(--wm-border-strong)',
                }}
              />
              <button
                type="button"
                className="wm-btn wm-btn-secondary h-8 px-2 text-[11px]"
                onClick={() => {
                  setStartInput(currentTime.toFixed(1))
                  setLocalError(null)
                }}
                title="Set start time to current video frame"
              >
                Use Current
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <label
                htmlFor={endId}
                className="text-xs font-medium text-[var(--wm-text-muted)]"
              >
                End (sec)
              </label>
              <input
                id={endId}
                type="number"
                min={0}
                max={duration > 0 ? Number(duration.toFixed(2)) : undefined}
                step={0.1}
                placeholder={duration > 0 ? duration.toFixed(1) : 'End'}
                value={endInput}
                onChange={(e) => {
                  setEndInput(e.target.value)
                  setLocalError(null)
                }}
                className="h-8 w-20 rounded-lg border px-2 text-xs tabular-nums text-[var(--wm-text)] focus-visible:outline-2 focus-visible:outline-[var(--wm-accent)]"
                style={{
                  backgroundColor: 'var(--wm-bg-subtle)',
                  borderColor: 'var(--wm-border-strong)',
                }}
              />
              <button
                type="button"
                className="wm-btn wm-btn-secondary h-8 px-2 text-[11px]"
                onClick={() => {
                  setEndInput(currentTime.toFixed(1))
                  setLocalError(null)
                }}
                title="Set end time to current video frame"
              >
                Use Current
              </button>
            </div>

            {(startInput || endInput) && (
              <button
                type="button"
                className="wm-btn wm-btn-ghost h-8 px-2 text-[11px]"
                onClick={() => {
                  setStartInput('')
                  setEndInput('')
                  setLocalError(null)
                }}
              >
                Full video
              </button>
            )}
          </div>

          {/* Box clear + Primary CTA */}
          <div className="ml-auto flex items-center gap-2">
            {detectMode === 'manual' && boxes.length > 0 && (
              <button
                type="button"
                className="wm-btn wm-btn-secondary h-9 px-3 text-xs"
                onClick={() => {
                  setBoxes([])
                  setSelectedId(null)
                }}
                disabled={isBusy}
              >
                <TrashIcon className="h-3.5 w-3.5" />
                <span>Clear Boxes</span>
              </button>
            )}
            <button
              type="button"
              className="wm-btn wm-btn-primary h-10 px-5 text-sm"
              onClick={handleSubmit}
              disabled={
                isBusy ||
                isDetecting ||
                (detectMode === 'auto'
                  ? !detectedBox || maskPixelCount === 0
                  : boxes.length === 0)
              }
            >
              <SparkleIcon className="h-4 w-4" />
              <span>{detectMode === 'auto' ? 'Confirm & Remove' : 'Remove Watermark'}</span>
            </button>
          </div>
        </div>

        {/* Selected boxes list for quick inspection/deletion */}
        {detectMode === 'manual' && boxes.length > 0 && (
          <div className="mx-auto mt-2 flex max-w-7xl flex-wrap items-center gap-1.5 border-t pt-2" style={{ borderColor: 'var(--wm-border)' }}>
            {boxes.map((box, idx) => {
              const isSelected = box.id === selectedId
              return (
                <div
                  key={box.id}
                  className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] tabular-nums"
                  style={{
                    backgroundColor: isSelected ? 'var(--wm-danger-soft)' : 'var(--wm-bg-subtle)',
                    borderColor: isSelected ? 'var(--wm-danger-border)' : 'var(--wm-border)',
                    color: isSelected ? '#fecaca' : 'var(--wm-text-muted)',
                  }}
                >
                  <button
                    type="button"
                    className="cursor-pointer font-medium"
                    onClick={() => setSelectedId(box.id)}
                  >
                    #{idx + 1} · {Math.round(box.x)},{Math.round(box.y)} ({Math.round(box.width)}×
                    {Math.round(box.height)})
                  </button>
                  <button
                    type="button"
                    className="inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded hover:bg-white/15"
                    onClick={() => deleteBox(box.id)}
                    aria-label={`Remove box ${idx + 1}`}
                  >
                    <XIcon className="h-2.5 w-2.5" />
                  </button>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
