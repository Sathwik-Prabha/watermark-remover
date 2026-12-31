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

const DRIFT_THRESHOLD_SEC = 0.055

function sliderStyle(value: number, min: number, max: number): CSSProperties {
  return {
    '--attr-min': min,
    '--attr-max': max,
    '--control-value': value,
  } as CSSProperties
}

function waitForSeek(el: HTMLVideoElement, targetTime: number): Promise<void> {
  if (Math.abs(el.currentTime - targetTime) <= 0.01 && !el.seeking) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      el.removeEventListener('seeked', finish)
      el.removeEventListener('error', finish)
      resolve()
    }
    const timer = window.setTimeout(finish, 350)
    el.addEventListener('seeked', finish, { once: true })
    el.addEventListener('error', finish, { once: true })
    try {
      el.currentTime = targetTime
    } catch {
      finish()
    }
  })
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
  const currentTimeRef = useRef(0)
  const isPlayingRef = useRef(false)
  const playTokenRef = useRef(0)
  const rafRef = useRef<number | null>(null)

  const [compareView, setCompareView] = useState<CompareView>('side-by-side')
  const [singleSide, setSingleSide] = useState<SingleSide>('after')
  const [isPlaying, setIsPlaying] = useState(false)
  const [isMuted, setIsMuted] = useState(false)
  const [currentTime, setCurrentTime] = useState(0)
  const [duration, setDuration] = useState(video.durationSec)

  const downloadFilename = buildCleanVideoFilename(video.name, mimeType || cleanedBlob.type)

  const stopSyncLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
  }, [])

  const getMasterVideo = useCallback((): HTMLVideoElement | null => {
    if (compareView === 'toggle' && singleSide === 'before') {
      return beforeRef.current ?? afterRef.current
    }
    return afterRef.current ?? beforeRef.current
  }, [compareView, singleSide])

  const getBothVideos = useCallback((): HTMLVideoElement[] => {
    const list: HTMLVideoElement[] = []
    if (beforeRef.current) list.push(beforeRef.current)
    if (afterRef.current) list.push(afterRef.current)
    return list
  }, [])

  const startSyncLoop = useCallback(() => {
    stopSyncLoop()
    const tick = () => {
      if (!isPlayingRef.current) return
      const before = beforeRef.current
      const after = afterRef.current
      const master = getMasterVideo()
      if (master) {
        const masterTime = master.currentTime
        currentTimeRef.current = masterTime
        setCurrentTime(masterTime)

        if (before && after) {
          const follower = master === after ? before : after
          const drift = Math.abs(follower.currentTime - masterTime)
          if (drift > DRIFT_THRESHOLD_SEC && !follower.seeking) {
            try {
              follower.currentTime = masterTime
            } catch {
              // Ignore seek while metadata is still settling.
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
  }, [stopSyncLoop, getMasterVideo])

  const pauseBothAt = useCallback(
    (snapTime?: number) => {
      playTokenRef.current += 1
      isPlayingRef.current = false
      setIsPlaying(false)
      stopSyncLoop()
      const videos = getBothVideos()
      const master = getMasterVideo()
      const target = snapTime ?? master?.currentTime ?? currentTimeRef.current
      const clamped = Math.max(0, duration > 0 ? Math.min(duration, target) : target)
      currentTimeRef.current = clamped
      setCurrentTime(clamped)
      for (const el of videos) {
        el.pause()
        if (Math.abs(el.currentTime - clamped) > 0.015) {
          try {
            el.currentTime = clamped
          } catch {
            // Ignore seek before metadata ready.
          }
        }
      }
    },
    [stopSyncLoop, getBothVideos, getMasterVideo, duration],
  )

  const playBothSynced = useCallback(
    async (explicitStart?: number) => {
      const videos = getBothVideos()
      if (videos.length === 0) return

      const token = ++playTokenRef.current
      const baseTime = explicitStart ?? currentTimeRef.current
      const targetTime =
        duration > 0 && baseTime >= duration - 0.05 ? 0 : Math.max(0, baseTime)

      for (const el of videos) el.pause()
      currentTimeRef.current = targetTime
      setCurrentTime(targetTime)

      await Promise.all(videos.map((el) => waitForSeek(el, targetTime)))
      if (playTokenRef.current !== token) return

      // Start playback on both elements in the same turn from the exact aligned frame.
      isPlayingRef.current = true
      setIsPlaying(true)
      const results = await Promise.allSettled(videos.map((el) => el.play()))
      if (playTokenRef.current !== token) return

      const anySucceeded = results.some((r) => r.status === 'fulfilled')
      if (!anySucceeded) {
        isPlayingRef.current = false
        setIsPlaying(false)
        stopSyncLoop()
        return
      }
      startSyncLoop()
    },
    [getBothVideos, duration, stopSyncLoop, startSyncLoop],
  )

  const togglePlay = useCallback(() => {
    if (isPlayingRef.current) {
      pauseBothAt()
    } else {
      void playBothSynced()
    }
  }, [pauseBothAt, playBothSynced])

  const seekTo = useCallback(
    (time: number) => {
      const clamped = Math.max(0, Math.min(duration || 0, time))
      currentTimeRef.current = clamped
      setCurrentTime(clamped)
      for (const el of getBothVideos()) {
        try {
          el.currentTime = clamped
        } catch {
          // Ignore seek before metadata ready.
        }
      }
    },
    [duration, getBothVideos],
  )

  // Snap both elements tightly whenever switching view mode (both remain mounted).
  const switchView = useCallback(
    (nextCompare: CompareView, nextSingle: SingleSide = singleSide) => {
      const master = getMasterVideo()
      const syncedTime = master?.currentTime ?? currentTimeRef.current
      const clamped = Math.max(0, duration > 0 ? Math.min(duration, syncedTime) : syncedTime)
      currentTimeRef.current = clamped
      setCurrentTime(clamped)
      for (const el of getBothVideos()) {
        if (Math.abs(el.currentTime - clamped) > 0.015) {
          try {
            el.currentTime = clamped
          } catch {
            // Ignore seek before metadata ready.
          }
        }
      }
      setCompareView(nextCompare)
      setSingleSide(nextSingle)
    },
    [singleSide, getMasterVideo, getBothVideos, duration],
  )

  // Spacebar toggles synced playback cleanly.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return
      }
      if (event.code === 'Space') {
        event.preventDefault()
        togglePlay()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [togglePlay])

  // Clean up animation loop on unmount.
  useEffect(() => {
    return () => {
      stopSyncLoop()
    }
  }, [stopSyncLoop])

  // Reset playback state when cleaned output changes.
  useEffect(() => {
    pauseBothAt(0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanedUrl, video.previewUrl])

  const handleEnded = useCallback(() => {
    const endTime = duration > 0 ? duration : currentTimeRef.current
    pauseBothAt(endTime)
  }, [duration, pauseBothAt])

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
              onClick={() => switchView('side-by-side')}
            >
              <ColumnsIcon className="h-3.5 w-3.5" />
              <span>Side-by-side</span>
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={compareView === 'toggle' && singleSide === 'before'}
              onClick={() => switchView('toggle', 'before')}
            >
              Before
            </button>
            <button
              type="button"
              className="wm-btn wm-btn-tool h-7 px-2 text-[11px]"
              data-active={compareView === 'toggle' && singleSide === 'after'}
              onClick={() => switchView('toggle', 'after')}
            >
              After
            </button>
          </div>
        </div>
      </div>

      {/* Video comparison stage (both videos stay mounted for zero-drift switching) */}
      <div className="wm-stage flex min-h-[240px] flex-1 items-center justify-center overflow-hidden p-4 sm:p-5">
        <div
          className={`grid h-full max-h-full w-full max-w-7xl items-center justify-center gap-4 ${
            compareView === 'side-by-side' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          <div
            className={`relative flex max-h-full w-full flex-col items-center justify-center overflow-hidden rounded-xl border bg-black shadow-2xl ${
              showBefore ? '' : 'hidden'
            }`}
            style={{ borderColor: 'var(--wm-border-strong)' }}
          >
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
              muted={compareView === 'side-by-side' || singleSide !== 'before' ? true : isMuted}
              playsInline
              preload="auto"
              className="max-h-[calc(100dvh-250px)] w-full object-contain"
              onLoadedMetadata={(e) => {
                if (currentTimeRef.current > 0) {
                  e.currentTarget.currentTime = currentTimeRef.current
                }
              }}
              onEnded={handleEnded}
            />
          </div>

          <div
            className={`relative flex max-h-full w-full flex-col items-center justify-center overflow-hidden rounded-xl border bg-black shadow-2xl ${
              showAfter ? '' : 'hidden'
            }`}
            style={{ borderColor: 'rgba(45, 212, 191, 0.4)' }}
          >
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
              muted={compareView === 'toggle' && singleSide === 'before' ? true : isMuted}
              playsInline
              preload="auto"
              className="max-h-[calc(100dvh-250px)] w-full object-contain"
              onLoadedMetadata={(e) => {
                if (Number.isFinite(e.currentTarget.duration)) {
                  setDuration(e.currentTarget.duration)
                }
                if (currentTimeRef.current > 0) {
                  e.currentTarget.currentTime = currentTimeRef.current
                }
              }}
              onEnded={handleEnded}
            />
          </div>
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
            title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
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
