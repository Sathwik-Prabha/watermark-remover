import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import {
  buildCleanVideoFilename,
  formatBytes,
  formatDimensions,
  formatDurationMs,
  formatVideoTime,
} from '../ui/format'
import type { LoadedVideo } from '../ui/format'
import {
  BoxIcon,
  CheckIcon,
  ClockIcon,
  ColumnsIcon,
  DownloadIcon,
  PauseIcon,
  PlayIcon,
  UploadIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from './Icons'

type CompareView = 'side-by-side' | 'toggle'
type SingleSide = 'before' | 'after'

interface VideoResultViewProps {
  video: LoadedVideo
  cleanedBlob: Blob
  cleanedUrl: string
  mimeType: string
  durationMs: number
  onEditBoxesAgain: () => void
  onUploadNew: () => void
}

function sliderStyle(value: number, min: number, max: number): CSSProperties {
  return {
    '--attr-min': min,
    '--attr-max': max,
    '--control-value': value,
  } as CSSProperties
}

export function VideoResultView({
  video,
  cleanedBlob,
  cleanedUrl,
  mimeType,
  durationMs,
  onEditBoxesAgain,
  onUploadNew,
}: VideoResultViewProps) {
  const scrubId = useId()
  const beforeRef = useRef<HTMLVideoElement>(null)
  const afterRef = useRef<HTMLVideoElement>(null)

  const [compareView, setCompareView] = useState<CompareView>('side-by-side')
  const [singleSide, setSingleSide] = useState<SingleSide>('after')
  const [isPlaying, setIsPlaying] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(video.durationSec)

  const downloadFilename = buildCleanVideoFilename(video.name, mimeType || cleanedBlob.type)

  const getActiveVideos = useCallback(() => {
    const list: HTMLVideoElement[] = []
    if (beforeRef.current) list.push(beforeRef.current)
    if (afterRef.current) list.push(afterRef.current)
    return list
  }, [])

  const togglePlay = useCallback(() => {
    const videos = getActiveVideos()
    if (videos.length === 0) return
    const shouldPlay = videos.some((v) => v.paused)
    for (const el of videos) {
      if (shouldPlay) {
        el.currentTime = currentTime
        void el.play().catch(() => undefined)
      } else {
        el.pause()
      }
    }
    setIsPlaying(shouldPlay)
  }, [getActiveVideos, currentTime])

  const seekTo = useCallback(
    (time: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, time))
      setCurrentTime(clamped)
      for (const el of getActiveVideos()) {
        el.currentTime = clamped
      }
    },
    [duration, getActiveVideos],
  )

  useEffect(() => {
    if (afterRef.current) afterRef.current.currentTime = currentTime
    if (beforeRef.current) beforeRef.current.currentTime = currentTime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compareView, singleSide])

  const handleDownload = useCallback(() => {
    const link = document.createElement('a')
    link.href = cleanedUrl
    link.download = downloadFilename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }, [cleanedUrl, downloadFilename])

  const showBefore = compareView === 'side-by-side' || singleSide === 'before'
  const showAfter = compareView === 'side-by-side' || singleSide === 'after'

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
            {formatDimensions(video.width, video.height)} px
          </span>
          <span className="hidden text-xs tabular-nums text-[var(--wm-text-dim)] sm:inline">
            {formatBytes(video.sizeBytes)} → {formatBytes(cleanedBlob.size)}
          </span>
        </div>

        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1.5 text-xs tabular-nums text-[var(--wm-text-muted)]">
            <ClockIcon className="h-3.5 w-3.5 text-[var(--wm-accent)]" />
            <span>{formatDurationMs(durationMs)}</span>
          </span>

          <div
            className="flex items-center gap-0.5 rounded-lg border p-0.5"
            style={{
              backgroundColor: 'var(--wm-bg-subtle)',
              borderColor: 'var(--wm-border)',
            }}
          >
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={compareView === 'side-by-side'}
              onClick={() => setCompareView('side-by-side')}
            >
              <ColumnsIcon className="h-3.5 w-3.5" />
              <span>Side-by-side</span>
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={compareView === 'toggle' && singleSide === 'before'}
              onClick={() => {
                setCompareView('toggle')
                setSingleSide('before')
              }}
            >
              Before
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={compareView === 'toggle' && singleSide === 'after'}
              onClick={() => {
                setCompareView('toggle')
                setSingleSide('after')
              }}
            >
              After
            </button>
          </div>
        </div>
      </div>

      {/* Video comparison stage */}
      <div className="wm-stage flex min-h-[240px] flex-1 items-center justify-center overflow-hidden p-4 sm:p-5">
        <div
          className={`grid h-full max-h-full w-full max-w-7xl items-center justify-center gap-4 ${
            compareView === 'side-by-side' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {showBefore && (
            <div className="relative flex max-h-full w-full flex-col items-center justify-center overflow-hidden rounded-xl border bg-black shadow-2xl" style={{ borderColor: 'var(--wm-border-strong)' }}>
              <span
                className="pointer-events-none absolute top-2.5 left-2.5 z-10 rounded-md border px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase"
                style={{
                  backgroundColor: 'rgba(11, 13, 16, 0.82)',
                  borderColor: 'var(--wm-border-strong)',
                  color: 'var(--wm-text)',
                }}
              >
                Before
              </span>
              <video
                ref={beforeRef}
                src={video.previewUrl}
                muted
                playsInline
                className="max-h-[calc(100dvh-250px)] w-full object-contain"
                onTimeUpdate={(e) => {
                  if (compareView === 'toggle' && singleSide === 'before') {
                    setCurrentTime(e.currentTarget.currentTime)
                  }
                }}
                onEnded={() => setIsPlaying(false)}
              />
            </div>
          )}

          {showAfter && (
            <div className="relative flex max-h-full w-full flex-col items-center justify-center overflow-hidden rounded-xl border bg-black shadow-2xl" style={{ borderColor: 'rgba(45, 212, 191, 0.4)' }}>
              <span
                className="pointer-events-none absolute top-2.5 left-2.5 z-10 rounded-md border px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase"
                style={{
                  backgroundColor: 'rgba(4, 47, 46, 0.85)',
                  borderColor: 'rgba(45, 212, 191, 0.45)',
                  color: '#99f6e4',
                }}
              >
                After
              </span>
              <video
                ref={afterRef}
                src={cleanedUrl}
                muted={isMuted}
                playsInline
                className="max-h-[calc(100dvh-250px)] w-full object-contain"
                onLoadedMetadata={(e) => {
                  if (Number.isFinite(e.currentTarget.duration)) {
                    setDuration(e.currentTarget.duration)
                  }
                }}
                onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
                onEnded={() => setIsPlaying(false)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Synced transport bar */}
      <div
        className="shrink-0 border-t px-4 py-2 sm:px-6"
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
            aria-label={isPlaying ? 'Pause comparison' : 'Play comparison'}
          >
            {isPlaying ? <PauseIcon className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />}
          </button>

          <span className="w-[46px] shrink-0 text-right text-[11px] tabular-nums text-[var(--wm-text)]">
            {formatVideoTime(currentTime)}
          </span>

          <div className="flex flex-1 items-center">
            <label htmlFor={scrubId} className="sr-only">
              Seek video comparison
            </label>
            <input
              id={scrubId}
              type="range"
              min={0}
              max={duration > 0 ? duration : 1}
              step={0.05}
              value={Math.min(currentTime, duration > 0 ? duration : 1)}
              onChange={(e) => seekTo(Number(e.target.value))}
              className="wm-slider"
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
            aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
          >
            {isMuted ? (
              <VolumeMuteIcon className="h-4 w-4" />
            ) : (
              <VolumeIcon className="h-4 w-4" />
            )}
          </button>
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
              onClick={onEditBoxesAgain}
            >
              <BoxIcon className="h-4 w-4" />
              <span>Edit Boxes Again</span>
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-ghost h-10 px-4 text-sm"
              onClick={onUploadNew}
            >
              <UploadIcon className="h-4 w-4" />
              <span>Upload New Video</span>
            </button>
          </div>

          <button
            type="button"
            className="wm-btn wm-btn-primary h-10 px-5 text-sm"
            onClick={handleDownload}
          >
            <DownloadIcon className="h-4 w-4" />
            <span>Download Clean Video</span>
          </button>
        </div>
      </div>
    </div>
  )
}
