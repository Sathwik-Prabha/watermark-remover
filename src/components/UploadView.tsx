import { useCallback, useId, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import { ACCEPT_ATTRIBUTE, formatBytes, formatDimensions } from '../ui/format'
import type { LoadedImage } from '../ui/format'
import { AlertIcon, ImageIcon, ShieldIcon, SpinnerIcon, UploadIcon } from './Icons'

interface UploadViewProps {
  onFileSelected: (file: File) => void
  isLoading: boolean
  error: string | null
  onDismissError: () => void
  lastImageInfo?: Pick<LoadedImage, 'name' | 'width' | 'height' | 'sizeBytes'> | null
}

export function UploadView({
  onFileSelected,
  isLoading,
  error,
  onDismissError,
  lastImageInfo,
}: UploadViewProps) {
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [isDragging, setIsDragging] = useState(false)
  const dragDepthRef = useRef(0)

  const handleFileChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0]
      if (file) onFileSelected(file)
      // Allow selecting the same file again after clearing.
      event.target.value = ''
    },
    [onFileSelected],
  )

  const handleDragEnter = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current += 1
    setIsDragging(true)
  }, [])

  const handleDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
  }, [])

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setIsDragging(false)
  }, [])

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault()
      event.stopPropagation()
      dragDepthRef.current = 0
      setIsDragging(false)
      const file = event.dataTransfer.files?.[0]
      if (file) onFileSelected(file)
    },
    [onFileSelected],
  )

  const openPicker = useCallback(() => {
    if (!isLoading) inputRef.current?.click()
  }, [isLoading])

  return (
    <main className="wm-stage wm-scroll flex flex-1 flex-col overflow-y-auto px-4 py-6 sm:px-6">
      <div className="mx-auto my-auto w-full max-w-2xl">
        <div className="mb-5 text-center">
          <h2 className="text-balance text-2xl font-semibold tracking-tight text-[var(--wm-text)] sm:text-[28px]">
            Remove watermarks cleanly, right on your device
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-balance text-sm leading-relaxed text-[var(--wm-text-muted)]">
            Paint over logos, dates, or watermarks and let the browser-native MI-GAN v2 model
            reconstruct the pixels at original resolution.
          </p>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm"
            style={{
              backgroundColor: 'var(--wm-danger-soft)',
              borderColor: 'var(--wm-danger-border)',
              color: '#fecaca',
            }}
          >
            <div className="flex items-start gap-2.5">
              <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--wm-danger)]" />
              <span>{error}</span>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="wm-btn wm-btn-ghost -my-1 -mr-2 px-2 py-1 text-xs text-[#fecaca]"
              aria-label="Dismiss error"
            >
              Dismiss
            </button>
          </div>
        )}

        <div
          className="wm-dropzone relative flex cursor-pointer flex-col items-center justify-center rounded-2xl px-6 py-10 text-center sm:px-10 sm:py-12"
          data-dragging={isDragging ? 'true' : 'false'}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          onClick={openPicker}
        >
          <input
            ref={inputRef}
            id={inputId}
            type="file"
            accept={ACCEPT_ATTRIBUTE}
            onChange={handleFileChange}
            disabled={isLoading}
            className="sr-only"
            aria-label="Upload PNG, JPG, or WebP image"
          />

          <div
            className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border"
            style={{
              backgroundColor: isDragging
                ? 'rgba(45, 212, 191, 0.18)'
                : 'var(--wm-surface-elevated)',
              borderColor: isDragging ? 'var(--wm-accent)' : 'var(--wm-border-strong)',
              color: isDragging ? 'var(--wm-accent)' : 'var(--wm-text)',
            }}
          >
            {isLoading ? (
              <SpinnerIcon className="h-5 w-5 text-[var(--wm-accent)]" />
            ) : isDragging ? (
              <ImageIcon className="h-5 w-5" />
            ) : (
              <UploadIcon className="h-5 w-5" />
            )}
          </div>

          <p className="text-base font-medium text-[var(--wm-text)]">
            {isLoading
              ? 'Decoding image…'
              : isDragging
                ? 'Drop your image to open the editor'
                : 'Drag and drop an image here'}
          </p>
          <p className="mt-1 text-sm text-[var(--wm-text-muted)]">
            or click to browse from your device
          </p>

          <button
            type="button"
            className="wm-btn wm-btn-primary mt-5 h-10 px-5 text-sm"
            disabled={isLoading}
            onClick={(event) => {
              event.stopPropagation()
              openPicker()
            }}
          >
            <UploadIcon className="h-4 w-4" />
            <span>Choose Image</span>
          </button>

          <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-xs text-[var(--wm-text-muted)]">
            <span className="font-medium text-[var(--wm-text)]">PNG</span>
            <span aria-hidden="true" className="text-[var(--wm-text-dim)]">
              •
            </span>
            <span className="font-medium text-[var(--wm-text)]">JPG</span>
            <span aria-hidden="true" className="text-[var(--wm-text-dim)]">
              •
            </span>
            <span className="font-medium text-[var(--wm-text)]">WebP</span>
            <span aria-hidden="true" className="text-[var(--wm-text-dim)]">
              ·
            </span>
            <span>Exact pixel dimensions preserved</span>
          </div>
        </div>

        {lastImageInfo && (
          <div
            className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-xs text-[var(--wm-text-muted)]"
            style={{
              backgroundColor: 'var(--wm-surface)',
              borderColor: 'var(--wm-border)',
            }}
          >
            <span className="truncate font-medium text-[var(--wm-text)]">{lastImageInfo.name}</span>
            <span className="tabular-nums">
              {formatDimensions(lastImageInfo.width, lastImageInfo.height)} px ·{' '}
              {formatBytes(lastImageInfo.sizeBytes)}
            </span>
          </div>
        )}

        <div className="mt-6 grid grid-cols-1 gap-4 border-t pt-5 text-xs text-[var(--wm-text-muted)] sm:grid-cols-3" style={{ borderColor: 'var(--wm-border)' }}>
          <div className="flex items-start gap-2.5">
            <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--wm-accent)]" />
            <div>
              <p className="font-medium text-[var(--wm-text)]">100% private</p>
              <p className="mt-0.5 leading-relaxed">
                Images stay in browser memory. Nothing is sent to a server.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <ImageIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--wm-accent)]" />
            <div>
              <p className="font-medium text-[var(--wm-text)]">Full resolution</p>
              <p className="mt-0.5 leading-relaxed">
                Exports match original width × height and file format.
              </p>
            </div>
          </div>
          <div className="flex items-start gap-2.5">
            <UploadIcon className="mt-0.5 h-4 w-4 shrink-0 text-[var(--wm-accent)]" />
            <div>
              <p className="font-medium text-[var(--wm-text)]">Cached MI-GAN v2</p>
              <p className="mt-0.5 leading-relaxed">
                First run downloads the ONNX model and caches it locally.
              </p>
            </div>
          </div>
        </div>
      </div>
    </main>
  )
}
