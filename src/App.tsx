import { useCallback, useEffect, useRef, useState } from 'react'
import { inpaintEngine } from './engine/inpaintEngine'
import type { EngineStatus, ProgressUpdate } from './types/engine'
import { Header } from './components/Header'
import { MaskEditor } from './components/MaskEditor'
import { ProcessingOverlay } from './components/ProcessingOverlay'
import { ResultView } from './components/ResultView'
import { UploadView } from './components/UploadView'
import { loadValidatedImage } from './ui/format'
import type { LoadedImage } from './ui/format'
import './ui/styles.css'

type AppView = 'upload' | 'edit' | 'result'

interface CompletedResult {
  blob: Blob
  url: string
  durationMs: number
}

const IDLE_PROGRESS: ProgressUpdate = {
  status: 'idle',
  progress: 0,
  message: '',
}

export default function App() {
  const [view, setView] = useState<AppView>('upload')
  const [image, setImage] = useState<LoadedImage | null>(null)
  const [result, setResult] = useState<CompletedResult | null>(null)
  const [isDecoding, setIsDecoding] = useState(false)
  const [engineStatus, setEngineStatus] = useState<EngineStatus>('idle')
  const [modelReady, setModelReady] = useState(false)
  const [progress, setProgress] = useState<ProgressUpdate>(IDLE_PROGRESS)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const imageUrlRef = useRef<string | null>(null)
  const resultUrlRef = useRef<string | null>(null)
  const timerRef = useRef<number | null>(null)
  const startedAtRef = useRef<number>(0)

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const startTimer = useCallback(() => {
    stopTimer()
    startedAtRef.current = performance.now()
    setElapsedMs(0)
    timerRef.current = window.setInterval(() => {
      setElapsedMs(performance.now() - startedAtRef.current)
    }, 100)
  }, [stopTimer])

  const revokeResultUrl = useCallback(() => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current)
      resultUrlRef.current = null
    }
  }, [])

  const revokeImageUrl = useCallback(() => {
    if (imageUrlRef.current) {
      URL.revokeObjectURL(imageUrlRef.current)
      imageUrlRef.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      stopTimer()
      revokeResultUrl()
      revokeImageUrl()
    }
  }, [stopTimer, revokeResultUrl, revokeImageUrl])

  const handleFileSelected = useCallback(
    async (file: File) => {
      setError(null)
      setIsDecoding(true)
      try {
        const loaded = await loadValidatedImage(file)
        revokeResultUrl()
        revokeImageUrl()
        imageUrlRef.current = loaded.previewUrl
        setResult(null)
        setImage(loaded)
        setEngineStatus('idle')
        setProgress(IDLE_PROGRESS)
        setView('edit')
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load image.')
      } finally {
        setIsDecoding(false)
      }
    },
    [revokeImageUrl, revokeResultUrl],
  )

  const handleRemoveWatermark = useCallback(
    async (maskCanvas: HTMLCanvasElement, featherPx: number) => {
      if (!image) return
      setError(null)
      setEngineStatus('loading-model')
      setProgress({
        status: 'loading-model',
        progress: 0.02,
        message: 'Starting inpainting engine…',
      })
      startTimer()

      try {
        const output = await inpaintEngine.removeWatermark(
          {
            originalImage: image.file,
            maskCanvas,
            featherPx,
          },
          (update) => {
            setProgress(update)
            setEngineStatus(update.status)
            if (update.status === 'processing' || update.status === 'done') {
              setModelReady(true)
            }
          },
        )

        stopTimer()
        revokeResultUrl()
        const cleanedUrl = URL.createObjectURL(output.cleanedBlob)
        resultUrlRef.current = cleanedUrl
        setResult({
          blob: output.cleanedBlob,
          url: cleanedUrl,
          durationMs: output.durationMs,
        })
        setModelReady(true)
        setEngineStatus('done')
        setProgress({
          status: 'done',
          progress: 1,
          message: 'Image ready',
        })
        setView('result')
      } catch (err) {
        stopTimer()
        const message =
          err instanceof Error
            ? err.message
            : 'An unexpected error occurred while removing the watermark.'
        setEngineStatus('error')
        setProgress({
          status: 'error',
          progress: 0,
          message,
        })
        setError(message)
      }
    },
    [image, startTimer, stopTimer, revokeResultUrl],
  )

  const handleEditMaskAgain = useCallback(() => {
    setError(null)
    setView('edit')
  }, [])

  const handleUploadNew = useCallback(() => {
    stopTimer()
    revokeResultUrl()
    revokeImageUrl()
    setError(null)
    setResult(null)
    setImage(null)
    setEngineStatus('idle')
    setProgress(IDLE_PROGRESS)
    setView('upload')
  }, [stopTimer, revokeResultUrl, revokeImageUrl])

  const isBusy = engineStatus === 'loading-model' || engineStatus === 'processing'

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[var(--wm-bg)] text-[var(--wm-text)]">
      <Header
        status={engineStatus}
        modelReady={modelReady}
        hasImage={image !== null}
        isBusy={isBusy}
        onUploadNew={handleUploadNew}
      />

      {view === 'upload' && (
        <UploadView
          onFileSelected={handleFileSelected}
          isLoading={isDecoding}
          error={error}
          onDismissError={() => setError(null)}
        />
      )}

      {image && (
        <main
          className={view === 'edit' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
          aria-hidden={view !== 'edit'}
        >
          <MaskEditor
            image={image}
            isBusy={isBusy}
            error={error}
            onDismissError={() => setError(null)}
            onSubmit={handleRemoveWatermark}
            onActiveChange={view === 'edit'}
          />
        </main>
      )}

      {view === 'result' && image && result && (
        <main className="flex min-h-0 flex-1 flex-col">
          <ResultView
            image={image}
            cleanedBlob={result.blob}
            cleanedUrl={result.url}
            durationMs={result.durationMs}
            onEditMaskAgain={handleEditMaskAgain}
            onUploadNew={handleUploadNew}
          />
        </main>
      )}

      {isBusy && <ProcessingOverlay update={progress} elapsedMs={elapsedMs} />}
    </div>
  )
}
