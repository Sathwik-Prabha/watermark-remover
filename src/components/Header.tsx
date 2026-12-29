import type { EngineStatus } from '../types/engine'
import {
  CheckIcon,
  ImageIcon,
  LogoMark,
  ShieldIcon,
  SpinnerIcon,
  UploadIcon,
  VideoIcon,
} from './Icons'

export type AppMode = 'image' | 'video'

interface HeaderProps {
  mode: AppMode
  onModeChange: (mode: AppMode) => void
  status: EngineStatus
  statusLabel: string
  engineReady: boolean
  hasMedia: boolean
  isBusy: boolean
  onUploadNew: () => void
}

export function Header({
  mode,
  onModeChange,
  status,
  statusLabel,
  engineReady,
  hasMedia,
  isBusy,
  onUploadNew,
}: HeaderProps) {
  const showSpinner = status === 'loading-model' || status === 'processing'

  return (
    <header
      className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4 sm:px-6"
      style={{
        backgroundColor: 'var(--wm-bg-subtle)',
        borderColor: 'var(--wm-border)',
      }}
    >
      {/* Left: brand */}
      <div className="flex min-w-0 items-center gap-3">
        <div
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border"
          style={{
            backgroundColor: 'var(--wm-surface-elevated)',
            borderColor: 'var(--wm-border-strong)',
          }}
        >
          <LogoMark className="h-[18px] w-[18px]" />
        </div>
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold tracking-tight text-[var(--wm-text)] sm:text-[15px]">
            Watermark Remover
          </h1>
          <p className="hidden items-center gap-1.5 text-[11px] text-[var(--wm-text-muted)] lg:flex">
            <ShieldIcon className="h-3 w-3 shrink-0 text-[var(--wm-accent)]" />
            <span>Runs locally in your browser · No uploads</span>
          </p>
        </div>
      </div>

      {/* Center: Image | Video segmented switcher */}
      <nav
        aria-label="Workspace mode"
        className="flex shrink-0 items-center gap-1 rounded-xl border p-1"
        style={{
          backgroundColor: 'var(--wm-surface)',
          borderColor: 'var(--wm-border-strong)',
        }}
        role="tablist"
      >
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'image'}
          disabled={isBusy}
          onClick={() => onModeChange('image')}
          className="wm-btn h-7 rounded-lg px-3 text-xs"
          style={{
            backgroundColor: mode === 'image' ? 'var(--wm-surface-active)' : 'transparent',
            color: mode === 'image' ? 'var(--wm-text)' : 'var(--wm-text-muted)',
            borderColor: mode === 'image' ? 'var(--wm-border-ui)' : 'transparent',
          }}
        >
          <ImageIcon
            className="h-3.5 w-3.5"
            style={{ color: mode === 'image' ? 'var(--wm-accent)' : undefined }}
          />
          <span>Image</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'video'}
          disabled={isBusy}
          onClick={() => onModeChange('video')}
          className="wm-btn h-7 rounded-lg px-3 text-xs"
          style={{
            backgroundColor: mode === 'video' ? 'var(--wm-surface-active)' : 'transparent',
            color: mode === 'video' ? 'var(--wm-text)' : 'var(--wm-text-muted)',
            borderColor: mode === 'video' ? 'var(--wm-border-ui)' : 'transparent',
          }}
        >
          <VideoIcon
            className="h-3.5 w-3.5"
            style={{ color: mode === 'video' ? 'var(--wm-accent)' : undefined }}
          />
          <span>Video</span>
        </button>
      </nav>

      {/* Right: engine badge + new upload */}
      <div className="flex shrink-0 items-center justify-end gap-2.5">
        <div
          className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium md:inline-flex"
          style={{
            backgroundColor: engineReady ? 'var(--wm-success-soft)' : 'var(--wm-surface)',
            borderColor: engineReady ? 'rgba(52, 211, 153, 0.3)' : 'var(--wm-border-strong)',
            color: engineReady ? '#a7f3d0' : 'var(--wm-text-muted)',
          }}
          aria-live="polite"
        >
          {showSpinner ? (
            <SpinnerIcon className="h-3 w-3 text-[var(--wm-accent)]" />
          ) : engineReady ? (
            <CheckIcon className="h-3 w-3 text-[var(--wm-success)]" />
          ) : (
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: 'var(--wm-text-dim)' }}
              aria-hidden="true"
            />
          )}
          <span>{statusLabel}</span>
        </div>

        {hasMedia && (
          <button
            type="button"
            className="wm-btn wm-btn-secondary h-8 px-3 text-xs"
            onClick={onUploadNew}
            disabled={isBusy}
          >
            <UploadIcon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Upload New</span>
            <span className="sm:hidden">New</span>
          </button>
        )}
      </div>
    </header>
  )
}
