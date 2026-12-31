import { useId } from 'react'
import type { ProgressUpdate, VideoRemovalMethod } from '../types/engine'
import { formatDurationMs } from '../ui/format'
import { SpinnerIcon } from './Icons'

interface ProcessingOverlayProps {
  update: ProgressUpdate
  elapsedMs: number
  mode?: 'image' | 'video'
  imageModel?: 'migan' | 'lama'
  videoMethod?: VideoRemovalMethod
}

const VIDEO_METHOD_META: Record<
  VideoRemovalMethod,
  { label: string; loadingTitle: string; loadingSubtitle: string; processingSubtitle: string }
> = {
  'ai-migan': {
    label: 'AI Clean (MI-GAN)',
    loadingTitle: 'Preparing AI Clean (MI-GAN)',
    loadingSubtitle: 'Loading FFmpeg and the MI-GAN v2 model (cached locally)',
    processingSubtitle: 'Reconstructing selected video areas frame by frame with MI-GAN',
  },
  'ai-lama': {
    label: 'AI Ultra (LaMa)',
    loadingTitle: 'Preparing AI Ultra (LaMa)',
    loadingSubtitle: 'First-time ~208 MB model download is cached locally for future runs',
    processingSubtitle: 'Reconstructing selected video areas frame by frame with LaMa',
  },
  delogo: {
    label: 'Fast Blur (FFmpeg)',
    loadingTitle: 'Loading Fast Blur (FFmpeg)',
    loadingSubtitle: 'Initializing single-threaded FFmpeg WASM in your browser',
    processingSubtitle: 'Applying FFmpeg delogo blur and encoding H.264 output',
  },
}

export function ProcessingOverlay({
  update,
  elapsedMs,
  mode = 'image',
  imageModel = 'migan',
  videoMethod = 'ai-migan',
}: ProcessingOverlayProps) {
  const labelId = useId()
  const clamped = Math.max(0, Math.min(1, Number.isFinite(update.progress) ? update.progress : 0))
  const percent = Math.round(clamped * 100)
  const isDownloading = update.status === 'loading-model'
  const isIndeterminate = clamped <= 0.01

  let title = 'Removing Watermark'
  let subtitle = 'Running neural inpainting locally'
  let methodBadge: string | null = null

  if (mode === 'video') {
    const meta = VIDEO_METHOD_META[videoMethod]
    methodBadge = meta.label
    title = isDownloading ? meta.loadingTitle : 'Removing Video Watermark'
    subtitle = isDownloading ? meta.loadingSubtitle : meta.processingSubtitle
  } else if (imageModel === 'lama') {
    methodBadge = 'High Quality (LaMa)'
    title = isDownloading ? 'Preparing LaMa Model' : 'Removing Watermark'
    subtitle = isDownloading
      ? 'First-time ~208 MB download is cached locally for future runs'
      : 'Running high-quality LaMa inpainting locally'
  } else {
    methodBadge = 'Fast (MI-GAN)'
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
          <div className="flex min-w-0 items-start gap-3">
            <div
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border"
              style={{
                backgroundColor: 'var(--wm-accent-soft)',
                borderColor: 'rgba(45, 212, 191, 0.3)',
              }}
            >
              <SpinnerIcon className="h-5 w-5 text-[var(--wm-accent)]" />
            </div>
            <div className="min-w-0">
              <h2 id={labelId} className="text-sm font-semibold text-[var(--wm-text)]">
                {title}
              </h2>
              {methodBadge && (
                <span
                  className="mt-1 inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--wm-bg-subtle)',
                    borderColor: 'var(--wm-border-strong)',
                    color: 'var(--wm-accent)',
                  }}
                >
                  {methodBadge}
                </span>
              )}
              <p className="mt-1 text-xs leading-relaxed text-[var(--wm-text-muted)]">{subtitle}</p>
            </div>
          </div>

          <span className="shrink-0 text-sm font-semibold tabular-nums text-[var(--wm-accent)]">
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

        <div className="mt-3 flex items-start justify-between gap-3 text-xs">
          <span
            role="status"
            aria-live="polite"
            className="min-w-0 flex-1 break-words leading-snug text-[var(--wm-text-muted)]"
          >
            {update.message ||
              (isDownloading
                ? mode === 'video'
                  ? 'Loading FFmpeg…'
                  : 'Loading model…'
                : 'Processing…')}
          </span>
          <span className="shrink-0 pt-px tabular-nums text-[var(--wm-text-dim)]">
            {formatDurationMs(elapsedMs)}
          </span>
        </div>
      </div>
    </div>
  )
}
