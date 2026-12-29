import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import {
  buildCleanFilename,
  formatBytes,
  formatDimensions,
  formatDurationMs,
} from '../ui/format'
import type { LoadedImage } from '../ui/format'
import {
  BrushIcon,
  CheckIcon,
  ClockIcon,
  CompareArrowsIcon,
  DownloadIcon,
  UploadIcon,
} from './Icons'

interface ResultViewProps {
  image: LoadedImage
  cleanedBlob: Blob
  cleanedUrl: string
  durationMs: number
  onEditMaskAgain: () => void
  onUploadNew: () => void
}

export function ResultView({
  image,
  cleanedBlob,
  cleanedUrl,
  durationMs,
  onEditMaskAgain,
  onUploadNew,
}: ResultViewProps) {
  const sliderId = useId()
  const stageRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const [split, setSplit] = useState(50)
  const [isDragging, setIsDragging] = useState(false)
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return

    const updateSize = () => {
      const rect = stage.getBoundingClientRect()
      const padX = window.innerWidth >= 640 ? 48 : 32
      const padY = window.innerWidth >= 640 ? 48 : 32
      const availW = Math.max(120, rect.width - padX)
      const availH = Math.max(120, rect.height - padY)
      const scale = Math.min(availW / image.width, availH / image.height)
      setFrameSize({
        width: Math.max(1, Math.round(image.width * scale)),
        height: Math.max(1, Math.round(image.height * scale)),
      })
    }

    updateSize()
    const observer = new ResizeObserver(updateSize)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [image.width, image.height])

  const downloadFilename = buildCleanFilename(image.name, cleanedBlob.type || image.mimeType)

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const frame = frameRef.current
    if (!frame) return
    const rect = frame.getBoundingClientRect()
    if (rect.width <= 0) return
    const pct = ((clientX - rect.left) / rect.width) * 100
    setSplit(Math.max(0, Math.min(100, pct)))
  }, [])

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      event.currentTarget.setPointerCapture(event.pointerId)
      setIsDragging(true)
      updateSplitFromClientX(event.clientX)
    },
    [updateSplitFromClientX],
  )

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isDragging) return
      updateSplitFromClientX(event.clientX)
    },
    [isDragging, updateSplitFromClientX],
  )

  const handlePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setIsDragging(false)
  }, [])

  const handleDownload = useCallback(() => {
    const link = document.createElement('a')
    link.href = cleanedUrl
    link.download = downloadFilename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }, [cleanedUrl, downloadFilename])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Top summary bar */}
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 sm:px-6"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border)',
        }}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: 'var(--wm-success-soft)',
              borderColor: 'rgba(52, 211, 153, 0.3)',
              color: '#a7f3d0',
            }}
          >
            <CheckIcon className="h-3 w-3 text-[var(--wm-success)]" />
            <span>Cleaned</span>
          </span>
          <span className="truncate text-xs font-medium text-[var(--wm-text)]">
            {downloadFilename}
          </span>
          <span className="text-xs tabular-nums text-[var(--wm-text-muted)]">
            {formatDimensions(image.width, image.height)} px
          </span>
          <span className="hidden text-xs tabular-nums text-[var(--wm-text-dim)] sm:inline">
            {formatBytes(image.sizeBytes)} → {formatBytes(cleanedBlob.size)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-xs tabular-nums text-[var(--wm-text-muted)]">
            <ClockIcon className="h-3.5 w-3.5 text-[var(--wm-accent)]" />
            <span>{formatDurationMs(durationMs)}</span>
          </span>

          <div
            className="hidden items-center gap-0.5 rounded-lg border p-0.5 sm:flex"
            style={{
              backgroundColor: 'var(--wm-bg-subtle)',
              borderColor: 'var(--wm-border)',
            }}
          >
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={split >= 99}
              onClick={() => setSplit(100)}
            >
              Before
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={split > 48 && split < 52}
              onClick={() => setSplit(50)}
            >
              50 / 50
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={split <= 1}
              onClick={() => setSplit(0)}
            >
              After
            </button>
          </div>
        </div>
      </div>

      {/* Before / After comparison stage */}
      <div
        ref={stageRef}
        className="wm-stage flex min-h-[280px] flex-1 items-center justify-center overflow-hidden p-4 sm:p-6"
      >
        <div
          ref={frameRef}
          className="wm-split-shell wm-checker relative touch-none select-none overflow-hidden rounded-xl border shadow-2xl"
          style={{
            width: frameSize ? `${frameSize.width}px` : '100%',
            height: frameSize ? `${frameSize.height}px` : 'auto',
            aspectRatio: frameSize ? undefined : `${image.width} / ${image.height}`,
            maxWidth: '100%',
            maxHeight: '100%',
            borderColor: 'var(--wm-border-strong)',
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          {/* After (cleaned) image base layer */}
          <img
            src={cleanedUrl}
            alt="Cleaned image without watermark"
            draggable={false}
            className="block h-full w-full object-contain"
          />

          {/* Before (original) image clipped from right */}
          <img
            src={image.previewUrl}
            alt="Original image before watermark removal"
            draggable={false}
            className="pointer-events-none absolute inset-0 h-full w-full object-contain"
            style={{
              clipPath: `inset(0 ${100 - split}% 0 0)`,
            }}
          />

          {/* Corner labels */}
          <span
            className="pointer-events-none absolute top-3 left-3 rounded-md border px-2 py-1 text-[11px] font-semibold tracking-wide uppercase"
            style={{
              backgroundColor: 'rgba(11, 13, 16, 0.8)',
              borderColor: 'var(--wm-border-strong)',
              color: 'var(--wm-text)',
              opacity: split > 10 ? 1 : 0,
              transition: 'opacity 140ms ease',
            }}
            aria-hidden="true"
          >
            Before
          </span>
          <span
            className="pointer-events-none absolute top-3 right-3 rounded-md border px-2 py-1 text-[11px] font-semibold tracking-wide uppercase"
            style={{
              backgroundColor: 'rgba(4, 47, 46, 0.85)',
              borderColor: 'rgba(45, 212, 191, 0.45)',
              color: '#99f6e4',
              opacity: split < 90 ? 1 : 0,
              transition: 'opacity 140ms ease',
            }}
            aria-hidden="true"
          >
            After
          </span>

          {/* Split line & handle */}
          <div
            className="pointer-events-none absolute inset-y-0 z-10 w-0.5 -translate-x-1/2"
            style={{
              left: `${split}%`,
              backgroundColor: 'rgba(255, 255, 255, 0.92)',
              boxShadow: '0 0 10px rgba(0, 0, 0, 0.65)',
            }}
            aria-hidden="true"
          >
            <div
              className="wm-split-knob absolute top-1/2 left-1/2 flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 shadow-xl"
              style={{
                backgroundColor: '#0f131a',
                borderColor: '#f8fafc',
                color: '#f8fafc',
              }}
            >
              <CompareArrowsIcon className="h-4 w-4" />
            </div>
          </div>

          {/* Accessible native range slider layered for keyboard control */}
          <label htmlFor={sliderId} className="sr-only">
            Before and after comparison position
          </label>
          <input
            id={sliderId}
            type="range"
            min={0}
            max={100}
            step={0.5}
            value={split}
            onChange={(event) => setSplit(Number(event.target.value))}
            className="wm-split-range"
            aria-valuetext={`${Math.round(split)}% showing original image`}
          />
        </div>
      </div>

      {/* Bottom action bar */}
      <div
        className="shrink-0 border-t px-4 py-3 sm:px-6"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border)',
        }}
      >
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="wm-btn wm-btn-secondary h-10 px-4 text-sm"
              onClick={onEditMaskAgain}
            >
              <BrushIcon className="h-4 w-4" />
              <span>Edit Mask Again</span>
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-ghost h-10 px-4 text-sm"
              onClick={onUploadNew}
            >
              <UploadIcon className="h-4 w-4" />
              <span>Upload New Image</span>
            </button>
          </div>

          <button
            type="button"
            className="wm-btn wm-btn-primary h-10 px-5 text-sm"
            onClick={handleDownload}
          >
            <DownloadIcon className="h-4 w-4" />
            <span>Download Clean Image</span>
          </button>
        </div>
      </div>
    </div>
  )
}
