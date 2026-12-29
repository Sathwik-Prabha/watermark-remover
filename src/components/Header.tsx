import type { EngineStatus } from '../types/engine'
import { CheckIcon, LogoMark, ShieldIcon, SpinnerIcon, UploadIcon } from './Icons'

interface HeaderProps {
  status: EngineStatus
  modelReady: boolean
  hasImage: boolean
  isBusy: boolean
  onUploadNew: () => void
}

export function Header({ status, modelReady, hasImage, isBusy, onUploadNew }: HeaderProps) {
  const engineLabel =
    status === 'loading-model'
      ? 'Loading model'
      : status === 'processing'
        ? 'Processing'
        : modelReady
          ? 'MI-GAN Ready'
          : 'On-demand model'

  const showSpinner = status === 'loading-model' || status === 'processing'

  return (
    <header
      className="flex h-14 shrink-0 items-center justify-between gap-4 border-b px-4 sm:px-6"
      style={{
        backgroundColor: 'var(--wm-bg-subtle)',
        borderColor: 'var(--wm-border)',
      }}
    >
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
            Image Watermark Remover
          </h1>
          <p className="hidden items-center gap-1.5 text-[11px] text-[var(--wm-text-muted)] sm:flex">
            <ShieldIcon className="h-3 w-3 shrink-0 text-[var(--wm-accent)]" />
            <span>Runs locally in your browser · No uploads</span>
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        <div
          className="hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium md:inline-flex"
          style={{
            backgroundColor: modelReady ? 'var(--wm-success-soft)' : 'var(--wm-surface)',
            borderColor: modelReady ? 'rgba(52, 211, 153, 0.3)' : 'var(--wm-border-strong)',
            color: modelReady ? '#a7f3d0' : 'var(--wm-text-muted)',
          }}
          aria-live="polite"
        >
          {showSpinner ? (
            <SpinnerIcon className="h-3 w-3 text-[var(--wm-accent)]" />
          ) : modelReady ? (
            <CheckIcon className="h-3 w-3 text-[var(--wm-success)]" />
          ) : (
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: 'var(--wm-text-dim)' }}
              aria-hidden="true"
            />
          )}
          <span>{engineLabel}</span>
        </div>

        {hasImage && (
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
