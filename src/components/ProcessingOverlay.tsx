import { useId } from 'react'
import type { ProgressUpdate } from '../types/engine'
import { formatDurationMs } from '../ui/format'
import { SpinnerIcon } from './Icons'

interface ProcessingOverlayProps {
  update: ProgressUpdate
  elapsedMs: number
  mode?: 'image' | 'video'
  imageModel?: 'migan' | 'lama'
}

export function ProcessingOverlay({
  update,
  elapsedMs,
  mode = 'image',
  imageModel = 'migan',
}: ProcessingOverlayProps) {
  const labelId = useId()
  const clamped = Math.max(0, Math.min(1, Number.isFinite(update.progress) ? update.progress : 0))
  const percent = Math.round(clamped * 100)
  const isDownloading = update.status === 'loading-model'
  const isIndeterminate = clamped <= 0.01

  let title = 'Removing Watermark'
  let subtitle = 'Running neural inpainting locally'

  if (mode === 'video') {
    title = isDownloading ? 'Loading FFmpeg Engine' : 'Removing Video Watermark'
    subtitle = isDownloading
      ? 'Initializing single-threaded FFmpeg WASM in your browser'
      : 'Filtering selected regions and encoding H.264 output locally'
  } else if (imageModel === 'lama') {
    title = isDownloading ? 'Preparing LaMa Model' : 'Removing Watermark'
    subtitle = isDownloading
      ? 'First-time ~208 MB download is cached locally for future runs'
      : 'Running high-quality LaMa inpainting locally'
  } else {
    title = isDownloading ? 'Preparing MI-GAN v2 Model' : 'Removing Watermark'
    subtitle = isDownloading
      ? 'First-time download is cached for future runs'
      : 'Running fast MI-GAN inpainting locally'
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-4"
      style={{
        backgroundColor: 'rgba(9, 11, 14, 0.78)',
        backdropFilter: 'blur(8px)',
        WebkitBackdropFilter: 'blur(8px)',
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelId}
    >
      <div
        className="w-full max-w-md rounded-2xl border p-6 shadow-2xl"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border-strong)',
        }}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border"
              style={{
                backgroundColor: 'var(--wm-accent-soft)',
                borderColor: 'rgba(45, 212, 191, 0.3)',
              }}
            >
              <SpinnerIcon className="h-5 w-5 text-[var(--wm-accent)]" />
            </div>
            <div>
              <h2 id={labelId} className="text-sm font-semibold text-[var(--wm-text)]">
                {title}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--wm-text-muted)]">{subtitle}</p>
            </div>
          </div>

          <span className="text-sm font-semibold tabular-nums text-[var(--wm-accent)]">
            {isIndeterminate ? '…' : `${percent}%`}
          </span>
        </div>

        <div className="mt-5">
          <progress
            className="wm-progress"
            max={1}
            {...(isIndeterminate ? {} : { value: clamped })}
            aria-labelledby={labelId}
            aria-valuetext={`${percent}% — ${update.message}`}
          />
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 text-xs">
          <span role="status" aria-live="polite" className="truncate text-[var(--wm-text-muted)]">
            {update.message ||
              (isDownloading
                ? mode === 'video'
                  ? 'Loading FFmpeg…'
                  : 'Loading model…'
                : 'Processing…')}
          </span>
          <span className="shrink-0 tabular-nums text-[var(--wm-text-dim)]">
            {formatDurationMs(elapsedMs)}
          </span>
        </div>
      </div>
    </div>
  )
}
