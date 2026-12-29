import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import {
  formatBytes,
  formatDimensions,
  getDefaultBrushSize,
  getMaxBrushSize,
} from '../ui/format'
import type { LoadedImage } from '../ui/format'
import {
  buildBinaryMaskCanvas,
  canvasHasMaskPixels,
  clampRect,
  drawMaskSegment,
  imageDataDiffers,
  unionRects,
} from '../ui/maskUtils'
import type { MaskHistoryPatch, Rect } from '../ui/maskUtils'
import {
  AlertIcon,
  BrushIcon,
  EraserIcon,
  FitIcon,
  HandIcon,
  RedoIcon,
  SparkleIcon,
  TrashIcon,
  UndoIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from './Icons'

type ToolMode = 'brush' | 'eraser' | 'pan'
type ImageModel = 'migan' | 'lama'

interface MaskEditorProps {
  image: LoadedImage
  isBusy: boolean
  error: string | null
  onDismissError: () => void
  onSubmit: (maskCanvas: HTMLCanvasElement, featherPx: number, model: ImageModel) => void
  onActiveChange?: boolean
}

const MAX_HISTORY = 35
const MIN_BRUSH = 4
const MIN_FEATHER = 0
const MAX_FEATHER = 24
const DEFAULT_FEATHER = 3

function sliderStyle(value: number, min: number, max: number): CSSProperties {
  return {
    '--attr-min': min,
    '--attr-max': max,
    '--control-value': value,
  } as CSSProperties
}

export function MaskEditor({
  image,
  isBusy,
  error,
  onDismissError,
  onSubmit,
  onActiveChange = true,
}: MaskEditorProps) {
  const brushSliderId = useId()
  const featherSliderId = useId()

  const stageRef = useRef<HTMLDivElement>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null)
  const preStrokeCanvasRef = useRef<HTMLCanvasElement | null>(null)

  const maxBrush = useMemo(
    () => getMaxBrushSize(image.width, image.height),
    [image.width, image.height],
  )

  const [tool, setTool] = useState<ToolMode>('brush')
  const [model, setModel] = useState<ImageModel>('migan')
  const [spacePressed, setSpacePressed] = useState(false)
  const [brushSize, setBrushSize] = useState(() =>
    getDefaultBrushSize(image.width, image.height),
  )
  const [featherPx, setFeatherPx] = useState(DEFAULT_FEATHER)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [hasMask, setHasMask] = useState(false)
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number } | null>(null)
  const [maskHint, setMaskHint] = useState<string | null>(null)

  const undoStackRef = useRef<MaskHistoryPatch[]>([])
  const redoStackRef = useRef<MaskHistoryPatch[]>([])
  const hasMaskRef = useRef(false)
  const hasUserZoomedRef = useRef(false)
  const zoomRef = useRef(zoom)
  const panRef = useRef(pan)

  zoomRef.current = zoom
  panRef.current = pan

  const activeStrokeRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
    mode: 'brush' | 'eraser'
    dirtyRect: Rect | null
  } | null>(null)

  const activePanRef = useRef<{
    pointerId: number
    startClientX: number
    startClientY: number
    startPanX: number
    startPanY: number
  } | null>(null)

  const syncHistoryState = useCallback((nextHasMask: boolean) => {
    hasMaskRef.current = nextHasMask
    setHasMask(nextHasMask)
    setUndoCount(undoStackRef.current.length)
    setRedoCount(redoStackRef.current.length)
    if (nextHasMask) setMaskHint(null)
  }, [])

  const fitToView = useCallback(() => {
    const stage = stageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return

    const pad = 40
    const availW = Math.max(80, rect.width - pad * 2)
    const availH = Math.max(80, rect.height - pad * 2)
    const nextZoom = Math.max(
      0.05,
      Math.min(availW / image.width, availH / image.height, 2),
    )
    const nextPanX = (rect.width - image.width * nextZoom) / 2
    const nextPanY = (rect.height - image.height * nextZoom) / 2
    setZoom(nextZoom)
    setPan({ x: nextPanX, y: nextPanY })
  }, [image.width, image.height])

  // Initialize canvases and fit when the image changes.
  useEffect(() => {
    const overlay = overlayCanvasRef.current
    if (!overlay) return
    overlay.width = image.width
    overlay.height = image.height
    const ctx = overlay.getContext('2d', { willReadFrequently: true })
    ctx?.clearRect(0, 0, image.width, image.height)

    const backup = document.createElement('canvas')
    backup.width = image.width
    backup.height = image.height
    preStrokeCanvasRef.current = backup

    undoStackRef.current = []
    redoStackRef.current = []
    hasUserZoomedRef.current = false
    setBrushSize(getDefaultBrushSize(image.width, image.height))
    setMaskHint(null)
    syncHistoryState(false)

    const frame = requestAnimationFrame(() => fitToView())
    return () => cancelAnimationFrame(frame)
  }, [image.width, image.height, image.previewUrl, fitToView, syncHistoryState])

  // Keep image fitted on container resize until user manually zooms/pans.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const observer = new ResizeObserver(() => {
      if (!hasUserZoomedRef.current) {
        fitToView()
      }
    })
    observer.observe(stage)
    return () => observer.disconnect()
  }, [fitToView])

  const zoomAtPoint = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const stage = stageRef.current
      if (!stage) return
      const rect = stage.getBoundingClientRect()
      const anchorX = clientX !== undefined ? clientX - rect.left : rect.width / 2
      const anchorY = clientY !== undefined ? clientY - rect.top : rect.height / 2

      const prevZoom = zoomRef.current
      const prevPan = panRef.current
      const nextZoom = Math.max(0.05, Math.min(8, prevZoom * factor))
      if (nextZoom === prevZoom) return

      const imgX = (anchorX - prevPan.x) / prevZoom
      const imgY = (anchorY - prevPan.y) / prevZoom

      hasUserZoomedRef.current = true
      setZoom(nextZoom)
      setPan({
        x: anchorX - imgX * nextZoom,
        y: anchorY - imgY * nextZoom,
      })
    },
    [],
  )

  const handleSetActualSize = useCallback(() => {
    const stage = stageRef.current
    if (!stage) return
    const rect = stage.getBoundingClientRect()
    hasUserZoomedRef.current = true
    setZoom(1)
    setPan({
      x: (rect.width - image.width) / 2,
      y: (rect.height - image.height) / 2,
    })
  }, [image.width, image.height])

  const handleFit = useCallback(() => {
    hasUserZoomedRef.current = false
    fitToView()
  }, [fitToView])

  // Non-passive wheel listener for smooth pointer-centered zoom.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const delta = -event.deltaY
      const zoomFactor = Math.exp(delta * (event.ctrlKey ? 0.008 : 0.002))
      zoomAtPoint(zoomFactor, event.clientX, event.clientY)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [zoomAtPoint])

  const handleUndo = useCallback(() => {
    const overlay = overlayCanvasRef.current
    const ctx = overlay?.getContext('2d', { willReadFrequently: true })
    if (!overlay || !ctx) return
    const patch = undoStackRef.current.pop()
    if (!patch) return
    ctx.putImageData(patch.before, patch.rect.x, patch.rect.y)
    redoStackRef.current.push(patch)
    syncHistoryState(patch.hadMaskBefore)
  }, [syncHistoryState])

  const handleRedo = useCallback(() => {
    const overlay = overlayCanvasRef.current
    const ctx = overlay?.getContext('2d', { willReadFrequently: true })
    if (!overlay || !ctx) return
    const patch = redoStackRef.current.pop()
    if (!patch) return
    ctx.putImageData(patch.after, patch.rect.x, patch.rect.y)
    undoStackRef.current.push(patch)
    syncHistoryState(patch.hasMaskAfter)
  }, [syncHistoryState])

  const handleClearMask = useCallback(() => {
    const overlay = overlayCanvasRef.current
    const ctx = overlay?.getContext('2d', { willReadFrequently: true })
    if (!overlay || !ctx || !hasMaskRef.current) return

    const fullRect: Rect = { x: 0, y: 0, width: overlay.width, height: overlay.height }
    const before = ctx.getImageData(0, 0, overlay.width, overlay.height)
    ctx.clearRect(0, 0, overlay.width, overlay.height)
    const after = ctx.getImageData(0, 0, overlay.width, overlay.height)

    undoStackRef.current.push({
      rect: fullRect,
      before,
      after,
      hadMaskBefore: true,
      hasMaskAfter: false,
    })
    if (undoStackRef.current.length > MAX_HISTORY) undoStackRef.current.shift()
    redoStackRef.current = []
    syncHistoryState(false)
  }, [syncHistoryState])

  // Keyboard shortcuts when editor is visible.
  useEffect(() => {
    if (!onActiveChange) return

    const isEditable = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false
      const tag = target.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (isBusy || isEditable(event.target)) return

      const mod = event.ctrlKey || event.metaKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) handleRedo()
        else handleUndo()
        return
      }
      if (mod && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        handleRedo()
        return
      }

      if (event.code === 'Space') {
        event.preventDefault()
        setSpacePressed(true)
        return
      }

      switch (event.key.toLowerCase()) {
        case 'b':
          setTool('brush')
          break
        case 'e':
          setTool('eraser')
          break
        case 'h':
          setTool('pan')
          break
        case '[':
          setBrushSize((s) => Math.max(MIN_BRUSH, s - Math.max(2, Math.round(s * 0.15))))
          break
        case ']':
          setBrushSize((s) => Math.min(maxBrush, s + Math.max(2, Math.round(s * 0.15))))
          break
        case 'f':
        case '0':
          if (!mod) handleFit()
          break
        case '=':
        case '+':
          if (!mod) zoomAtPoint(1.25)
          break
        case '-':
          if (!mod) zoomAtPoint(0.8)
          break
      }
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false)
    }

    const onBlur = () => setSpacePressed(false)

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [onActiveChange, isBusy, maxBrush, handleUndo, handleRedo, handleFit, zoomAtPoint])

  const effectivePanMode = tool === 'pan' || spacePressed

  const clientToImage = useCallback((clientX: number, clientY: number) => {
    const stage = stageRef.current
    if (!stage) return { x: 0, y: 0, localX: 0, localY: 0 }
    const rect = stage.getBoundingClientRect()
    const localX = clientX - rect.left
    const localY = clientY - rect.top
    return {
      x: (localX - panRef.current.x) / zoomRef.current,
      y: (localY - panRef.current.y) / zoomRef.current,
      localX,
      localY,
    }
  }, [])

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (isBusy) return
      const stage = stageRef.current
      if (!stage) return

      // Middle click, Space+drag, or Pan tool initiates panning.
      if (event.button === 1 || effectivePanMode) {
        event.preventDefault()
        stage.setPointerCapture(event.pointerId)
        activePanRef.current = {
          pointerId: event.pointerId,
          startClientX: event.clientX,
          startClientY: event.clientY,
          startPanX: panRef.current.x,
          startPanY: panRef.current.y,
        }
        hasUserZoomedRef.current = true
        return
      }

      if (event.button !== 0) return

      const overlay = overlayCanvasRef.current
      const backup = preStrokeCanvasRef.current
      if (!overlay || !backup) return
      const ctx = overlay.getContext('2d', { willReadFrequently: true })
      const backupCtx = backup.getContext('2d', { willReadFrequently: true })
      if (!ctx || !backupCtx) return

      // Snapshot the mask once before the stroke for crisp dirty-rect undo.
      backupCtx.clearRect(0, 0, backup.width, backup.height)
      backupCtx.drawImage(overlay, 0, 0)

      const { x, y, localX, localY } = clientToImage(event.clientX, event.clientY)
      const mode: 'brush' | 'eraser' = tool === 'eraser' ? 'eraser' : 'brush'
      setCursorPos({ x: localX, y: localY })

      stage.setPointerCapture(event.pointerId)
      const initialRect = drawMaskSegment(ctx, x, y, x, y, brushSize, mode)
      activeStrokeRef.current = {
        pointerId: event.pointerId,
        lastX: x,
        lastY: y,
        mode,
        dirtyRect: initialRect,
      }
    },
    [isBusy, effectivePanMode, clientToImage, tool, brushSize],
  )

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const stage = stageRef.current
      if (!stage) return
      const rect = stage.getBoundingClientRect()
      setCursorPos({ x: event.clientX - rect.left, y: event.clientY - rect.top })

      const panState = activePanRef.current
      if (panState && panState.pointerId === event.pointerId) {
        setPan({
          x: panState.startPanX + (event.clientX - panState.startClientX),
          y: panState.startPanY + (event.clientY - panState.startClientY),
        })
        return
      }

      const stroke = activeStrokeRef.current
      if (!stroke || stroke.pointerId !== event.pointerId) return

      const overlay = overlayCanvasRef.current
      const ctx = overlay?.getContext('2d', { willReadFrequently: true })
      if (!ctx) return

      const { x, y } = clientToImage(event.clientX, event.clientY)
      const segRect = drawMaskSegment(ctx, stroke.lastX, stroke.lastY, x, y, brushSize, stroke.mode)
      stroke.lastX = x
      stroke.lastY = y
      stroke.dirtyRect = unionRects(stroke.dirtyRect, segRect)
    },
    [clientToImage, brushSize],
  )

  const finishInteraction = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const stage = stageRef.current
      if (stage?.hasPointerCapture(event.pointerId)) {
        stage.releasePointerCapture(event.pointerId)
      }

      if (activePanRef.current?.pointerId === event.pointerId) {
        activePanRef.current = null
      }

      const stroke = activeStrokeRef.current
      if (!stroke || stroke.pointerId !== event.pointerId) return
      activeStrokeRef.current = null

      const overlay = overlayCanvasRef.current
      const backup = preStrokeCanvasRef.current
      if (!overlay || !backup || !stroke.dirtyRect) return

      const clamped = clampRect(stroke.dirtyRect, overlay.width, overlay.height)
      if (!clamped) return

      const ctx = overlay.getContext('2d', { willReadFrequently: true })
      const backupCtx = backup.getContext('2d', { willReadFrequently: true })
      if (!ctx || !backupCtx) return

      const before = backupCtx.getImageData(clamped.x, clamped.y, clamped.width, clamped.height)
      const after = ctx.getImageData(clamped.x, clamped.y, clamped.width, clamped.height)
      if (!imageDataDiffers(before, after)) return

      const hadMaskBefore = hasMaskRef.current
      const hasMaskAfter =
        stroke.mode === 'brush' ? true : canvasHasMaskPixels(overlay)

      undoStackRef.current.push({
        rect: clamped,
        before,
        after,
        hadMaskBefore,
        hasMaskAfter,
      })
      if (undoStackRef.current.length > MAX_HISTORY) undoStackRef.current.shift()
      redoStackRef.current = []
      syncHistoryState(hasMaskAfter)
    },
    [syncHistoryState],
  )

  const handleSubmit = useCallback(() => {
    if (isBusy) return
    const overlay = overlayCanvasRef.current
    if (!overlay) return
    if (!hasMaskRef.current || !canvasHasMaskPixels(overlay)) {
      setMaskHint('Paint over the watermark with the red brush first.')
      return
    }
    setMaskHint(null)
    const binaryMaskCanvas = buildBinaryMaskCanvas(overlay)
    onSubmit(binaryMaskCanvas, featherPx, model)
  }, [isBusy, featherPx, model, onSubmit])

  const cursorDiameter = Math.max(4, brushSize * zoom)
  const zoomPercent = Math.round(zoom * 100)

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
        {/* File metadata */}
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className="max-w-[160px] truncate text-xs font-medium text-[var(--wm-text)] sm:max-w-[220px]"
            title={image.name}
          >
            {image.name}
          </span>
          <span
            className="hidden rounded border px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--wm-text-muted)] sm:inline"
            style={{
              backgroundColor: 'var(--wm-bg-subtle)',
              borderColor: 'var(--wm-border)',
            }}
          >
            {formatDimensions(image.width, image.height)} px
          </span>
          <span className="hidden text-[11px] tabular-nums text-[var(--wm-text-dim)] lg:inline">
            {formatBytes(image.sizeBytes)}
          </span>
        </div>

        {/* Model quality selector */}
        <div
          className="flex items-center gap-1 rounded-lg border p-0.5"
          style={{
            backgroundColor: 'var(--wm-bg-subtle)',
            borderColor: 'var(--wm-border)',
          }}
          role="radiogroup"
          aria-label="Inpainting model quality"
        >
          <button
            type="button"
            role="radio"
            aria-checked={model === 'migan'}
            disabled={isBusy}
            onClick={() => setModel('migan')}
            className="wm-btn h-7 rounded-md px-2.5 text-[11px]"
            style={{
              backgroundColor: model === 'migan' ? 'var(--wm-surface-active)' : 'transparent',
              color: model === 'migan' ? 'var(--wm-text)' : 'var(--wm-text-muted)',
              borderColor: model === 'migan' ? 'var(--wm-border-ui)' : 'transparent',
            }}
          >
            Fast (MI-GAN)
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={model === 'lama'}
            disabled={isBusy}
            onClick={() => setModel('lama')}
            className="wm-btn h-7 rounded-md px-2.5 text-[11px]"
            style={{
              backgroundColor: model === 'lama' ? 'var(--wm-accent-soft)' : 'transparent',
              color: model === 'lama' ? '#99f6e4' : 'var(--wm-text-muted)',
              borderColor: model === 'lama' ? 'rgba(45, 212, 191, 0.42)' : 'transparent',
            }}
          >
            High Quality (LaMa)
          </button>
        </div>

        {/* Zoom controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="wm-btn wm-btn-ghost h-8 w-8 p-0"
            onClick={() => zoomAtPoint(0.8)}
            aria-label="Zoom out"
            title="Zoom out (-)"
          >
            <ZoomOutIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="wm-btn wm-btn-ghost h-8 min-w-[54px] px-2 text-xs tabular-nums"
            onClick={handleSetActualSize}
            title="Jump to 100% actual pixels"
          >
            {zoomPercent}%
          </button>
          <button
            type="button"
            className="wm-btn wm-btn-ghost h-8 w-8 p-0"
            onClick={() => zoomAtPoint(1.25)}
            aria-label="Zoom in"
            title="Zoom in (+)"
          >
            <ZoomInIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            className="wm-btn wm-btn-secondary ml-1 h-8 px-2.5 text-xs"
            onClick={handleFit}
            title="Fit image to screen (F)"
          >
            <FitIcon className="h-3.5 w-3.5" />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* High Quality (LaMa) info hint */}
      {model === 'lama' && (
        <div
          className="flex shrink-0 items-center justify-center gap-2 border-b px-4 py-1.5 text-center text-[11px]"
          style={{
            backgroundColor: 'var(--wm-accent-soft)',
            borderColor: 'rgba(45, 212, 191, 0.25)',
            color: '#ccfbf1',
          }}
        >
          <SparkleIcon className="h-3.5 w-3.5 shrink-0 text-[var(--wm-accent)]" />
          <span>
            High Quality (LaMa) is larger on first download (~208 MB, cached locally) and gives
            sharper results on complex textures.
          </span>
        </div>
      )}

      {/* Inline error banner */}
      {error && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2.5 text-xs sm:text-sm"
          style={{
            backgroundColor: 'var(--wm-danger-soft)',
            borderColor: 'var(--wm-danger-border)',
            color: '#fecaca',
          }}
        >
          <div className="flex items-center gap-2">
            <AlertIcon className="h-4 w-4 shrink-0 text-[var(--wm-danger)]" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={onDismissError}
            className="wm-btn wm-btn-ghost px-2 py-1 text-xs text-[#fecaca]"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main interactive canvas stage */}
      <div
        ref={stageRef}
        className="wm-stage relative min-h-[260px] flex-1 touch-none select-none overflow-hidden"
        style={{
          cursor: effectivePanMode ? (activePanRef.current ? 'grabbing' : 'grab') : 'none',
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishInteraction}
        onPointerCancel={finishInteraction}
        onPointerLeave={() => setCursorPos(null)}
        role="application"
        aria-label="Interactive watermark mask canvas. Drag to paint over watermark areas."
      >
        <div
          className="wm-checker pointer-events-none absolute top-0 left-0 shadow-2xl"
          style={{
            width: image.width,
            height: image.height,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: '0 0',
            outline: '1px solid rgba(255, 255, 255, 0.14)',
          }}
        >
          <img
            src={image.previewUrl}
            alt={`Editing ${image.name}`}
            draggable={false}
            className="block h-full w-full"
            style={{
              imageRendering: zoom >= 2.5 ? 'pixelated' : 'auto',
            }}
          />
          <canvas
            ref={overlayCanvasRef}
            className="pointer-events-none absolute inset-0 h-full w-full"
            style={{
              opacity: 0.52,
              imageRendering: zoom >= 2.5 ? 'pixelated' : 'auto',
            }}
          />
        </div>

        {/* Custom brush/eraser cursor preview */}
        {cursorPos && !effectivePanMode && !isBusy && (
          <div
            className="pointer-events-none absolute z-10 rounded-full"
            style={{
              left: cursorPos.x,
              top: cursorPos.y,
              width: cursorDiameter,
              height: cursorDiameter,
              transform: 'translate(-50%, -50%)',
              border:
                tool === 'eraser'
                  ? '1.5px dashed rgba(45, 212, 191, 0.95)'
                  : '1.5px solid rgba(255, 255, 255, 0.92)',
              backgroundColor:
                tool === 'eraser' ? 'rgba(45, 212, 191, 0.12)' : 'rgba(239, 68, 68, 0.22)',
              boxShadow: '0 0 0 1px rgba(0, 0, 0, 0.65)',
            }}
            aria-hidden="true"
          />
        )}

        {/* Helpful floating cue before first stroke */}
        {!hasMask && (
          <div
            className="pointer-events-none absolute bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-full border px-3.5 py-1.5 text-xs font-medium shadow-lg"
            style={{
              backgroundColor: 'rgba(16, 19, 24, 0.9)',
              borderColor: 'var(--wm-border-strong)',
              color: maskHint ? '#fecaca' : 'var(--wm-text-muted)',
              backdropFilter: 'blur(6px)',
            }}
          >
            {maskHint ?? 'Paint over the watermark with the red brush'}
          </div>
        )}
      </div>

      {/* Bottom editing dock */}
      <div
        className="shrink-0 border-t px-3 py-2.5 sm:px-4"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border)',
        }}
      >
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-2.5">
          {/* Tools + History */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="flex items-center gap-0.5 rounded-xl border p-1"
              style={{
                backgroundColor: 'var(--wm-bg-subtle)',
                borderColor: 'var(--wm-border)',
              }}
              role="toolbar"
              aria-label="Mask editing tools"
            >
              <button
                type="button"
                className="wm-btn wm-btn-tool h-8 px-2.5 text-xs"
                data-tool="brush"
                data-active={tool === 'brush' && !spacePressed}
                onClick={() => setTool('brush')}
                title="Paint mask (B)"
                aria-pressed={tool === 'brush' && !spacePressed}
              >
                <BrushIcon className="h-3.5 w-3.5" />
                <span>Brush</span>
              </button>
              <button
                type="button"
                className="wm-btn wm-btn-tool h-8 px-2.5 text-xs"
                data-tool="eraser"
                data-active={tool === 'eraser' && !spacePressed}
                onClick={() => setTool('eraser')}
                title="Erase mask (E)"
                aria-pressed={tool === 'eraser' && !spacePressed}
              >
                <EraserIcon className="h-3.5 w-3.5" />
                <span>Eraser</span>
              </button>
              <button
                type="button"
                className="wm-btn wm-btn-tool h-8 px-2.5 text-xs"
                data-tool="pan"
                data-active={effectivePanMode}
                onClick={() => setTool('pan')}
                title="Pan view (H or hold Space)"
                aria-pressed={effectivePanMode}
              >
                <HandIcon className="h-3.5 w-3.5" />
                <span>Pan</span>
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                className="wm-btn wm-btn-secondary h-8 w-8 p-0"
                onClick={handleUndo}
                disabled={undoCount === 0 || isBusy}
                aria-label="Undo"
                title="Undo (Ctrl/Cmd+Z)"
              >
                <UndoIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="wm-btn wm-btn-secondary h-8 w-8 p-0"
                onClick={handleRedo}
                disabled={redoCount === 0 || isBusy}
                aria-label="Redo"
                title="Redo (Ctrl/Cmd+Shift+Z)"
              >
                <RedoIcon className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                className="wm-btn wm-btn-secondary h-8 px-2.5 text-xs"
                onClick={handleClearMask}
                disabled={!hasMask || isBusy}
                title="Clear painted mask"
              >
                <TrashIcon className="h-3.5 w-3.5" />
                <span>Clear Mask</span>
              </button>
            </div>
          </div>

          {/* Brush size & Feather sliders */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="flex w-36 items-center gap-2 sm:w-40">
              <label
                htmlFor={brushSliderId}
                className="shrink-0 text-xs font-medium text-[var(--wm-text-muted)]"
              >
                Brush
              </label>
              <input
                id={brushSliderId}
                type="range"
                min={MIN_BRUSH}
                max={maxBrush}
                step={1}
                value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className={`wm-slider ${tool === 'eraser' ? '' : 'wm-slider-danger'}`}
                style={sliderStyle(brushSize, MIN_BRUSH, maxBrush)}
                aria-valuetext={`${brushSize} pixels`}
              />
              <span className="w-9 shrink-0 text-right text-xs font-medium tabular-nums text-[var(--wm-text)]">
                {brushSize}px
              </span>
            </div>

            <div className="flex w-36 items-center gap-2 sm:w-40">
              <label
                htmlFor={featherSliderId}
                className="shrink-0 text-xs font-medium text-[var(--wm-text-muted)]"
                title="Softens mask edges inward inside the selection"
              >
                Feather
              </label>
              <input
                id={featherSliderId}
                type="range"
                min={MIN_FEATHER}
                max={MAX_FEATHER}
                step={1}
                value={featherPx}
                onChange={(e) => setFeatherPx(Number(e.target.value))}
                className="wm-slider"
                style={sliderStyle(featherPx, MIN_FEATHER, MAX_FEATHER)}
                aria-valuetext={`${featherPx} pixels`}
              />
              <span className="w-8 shrink-0 text-right text-xs font-medium tabular-nums text-[var(--wm-text)]">
                {featherPx}px
              </span>
            </div>
          </div>

          {/* Primary CTA */}
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden items-center gap-1 text-[11px] text-[var(--wm-text-dim)] 2xl:inline-flex">
              <kbd className="wm-kbd">Space</kbd>
              <span>pan</span>
              <span className="mx-1">·</span>
              <kbd className="wm-kbd">[</kbd>
              <kbd className="wm-kbd">]</kbd>
              <span>size</span>
            </span>
            <button
              type="button"
              className="wm-btn wm-btn-primary h-10 px-5 text-sm"
              onClick={handleSubmit}
              disabled={!hasMask || isBusy}
            >
              <SparkleIcon className="h-4 w-4" />
              <span>Remove Watermark</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
