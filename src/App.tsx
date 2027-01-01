import { useCallback, useEffect, useRef, useState } from 'react'
import { inpaintEngine } from './engine/inpaintEngine'
import { videoEngine } from './engine/videoEngine'
import type { EngineStatus, ProgressUpdate, VideoBox, VideoRemovalMethod } from './types/engine'
import { Header } from './components/Header'
import type { AppMode } from './components/Header'
import { MaskEditor } from './components/MaskEditor'
import { ProcessingOverlay } from './components/ProcessingOverlay'
import { ResultView } from './components/ResultView'
import { UploadView } from './components/UploadView'
import { VideoBoxEditor } from './components/VideoBoxEditor'
import { VideoResultView } from './components/VideoResultView'
import { VideoUploadView } from './components/VideoUploadView'
import { loadValidatedImage, loadValidatedVideo } from './ui/format'
import type { LoadedImage, LoadedVideo } from './ui/format'
import './ui/styles.css'

type StageView = 'upload' | 'edit' | 'result'
type ImageModel = 'migan' | 'lama'

interface CompletedImageResult {
  blob: Blob
  url: string
  durationMs: number
}

interface CompletedVideoResult {
  blob: Blob
  url: string
  mimeType: string
  durationMs: number
}

const IDLE_PROGRESS: ProgressUpdate = {
  status: 'idle',
  progress: 0,
  message: '',
}

export default function App() {
  const [mode, setMode] = useState<AppMode>('image')

  // Image workflow state
  const [imageView, setImageView] = useState<StageView>('upload')
  const [image, setImage] = useState<LoadedImage | null>(null)
  const [imageResult, setImageResult] = useState<CompletedImageResult | null>(null)
  const [isDecodingImage, setIsDecodingImage] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const [activeImageModel, setActiveImageModel] = useState<ImageModel>('migan')
  const [lastReadyImageModel, setLastReadyImageModel] = useState<ImageModel | null>(null)

  // Video workflow state
  const [videoView, setVideoView] = useState<StageView>('upload')
  const [video, setVideo] = useState<LoadedVideo | null>(null)
  const [videoResult, setVideoResult] = useState<CompletedVideoResult | null>(null)
  const [isDecodingVideo, setIsDecodingVideo] = useState(false)
  const [videoError, setVideoError] = useState<string | null>(null)
  const [activeVideoMethod, setActiveVideoMethod] = useState<VideoRemovalMethod>('ai-migan')
  const [ffmpegReady, setFfmpegReady] = useState(false)

  // Shared processing progress state
  const [engineStatus, setEngineStatus] = useState<EngineStatus>('idle')
  const [processingMode, setProcessingMode] = useState<AppMode>('image')
  const [progress, setProgress] = useState<ProgressUpdate>(IDLE_PROGRESS)
  const [elapsedMs, setElapsedMs] = useState(0)

  const imageUrlRef = useRef<string | null>(null)
  const imageResultUrlRef = useRef<string | null>(null)
  const videoUrlRef = useRef<string | null>(null)
  const videoResultUrlRef = useRef<string | null>(null)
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

  const revokeUrl = useCallback((ref: { current: string | null }) => {
    if (ref.current) {
      URL.revokeObjectURL(ref.current)
      ref.current = null
    }
  }, [])

  useEffect(() => {
    return () => {
      stopTimer()
      revokeUrl(imageResultUrlRef)
      revokeUrl(imageUrlRef)
      revokeUrl(videoResultUrlRef)
      revokeUrl(videoUrlRef)
    }
  }, [stopTimer, revokeUrl])

  // Image handlers
  const handleImageSelected = useCallback(
    async (file: File) => {
      setImageError(null)
      setIsDecodingImage(true)
      try {
        const loaded = await loadValidatedImage(file)
        revokeUrl(imageResultUrlRef)
        revokeUrl(imageUrlRef)
        imageUrlRef.current = loaded.previewUrl
        setImageResult(null)
        setImage(loaded)
        setEngineStatus('idle')
        setProgress(IDLE_PROGRESS)
        setImageView('edit')
      } catch (err) {
        setImageError(err instanceof Error ? err.message : 'Failed to load image.')
      } finally {
        setIsDecodingImage(false)
      }
    },
    [revokeUrl],
  )

  const handleRemoveImageWatermark = useCallback(
    async (maskCanvas: HTMLCanvasElement, featherPx: number, model: ImageModel) => {
      if (!image) return
      setImageError(null)
      setActiveImageModel(model)
      setProcessingMode('image')
      setEngineStatus('loading-model')
      setProgress({
        status: 'loading-model',
        progress: 0.02,
        message: model === 'lama' ? 'Preparing LaMa (~208 MB)…' : 'Starting MI-GAN v2 engine…',
      })
      startTimer()

      try {
        const output = await inpaintEngine.removeWatermark(
          {
            originalImage: image.file,
            maskCanvas,
            featherPx,
            model,
          },
          (update) => {
            setProgress(update)
            setEngineStatus(update.status)
            if (update.status === 'processing' || update.status === 'done') {
              setLastReadyImageModel(model)
            }
          },
        )

        stopTimer()
        revokeUrl(imageResultUrlRef)
        const cleanedUrl = URL.createObjectURL(output.cleanedBlob)
        imageResultUrlRef.current = cleanedUrl
        setImageResult({
          blob: output.cleanedBlob,
          url: cleanedUrl,
          durationMs: output.durationMs,
        })
        setLastReadyImageModel(model)
        setEngineStatus('done')
        setProgress({
          status: 'done',
          progress: 1,
          message: 'Image ready',
        })
        setImageView('result')
      } catch (err) {
        stopTimer()
        const message =
          err instanceof Error
            ? err.message
            : 'An unexpected error occurred while removing the watermark.'
        setEngineStatus('error')
        setProgress({ status: 'error', progress: 0, message })
        setImageError(message)
      }
    },
    [image, startTimer, stopTimer, revokeUrl],
  )

  const handleUploadNewImage = useCallback(() => {
    stopTimer()
    revokeUrl(imageResultUrlRef)
    revokeUrl(imageUrlRef)
    setImageError(null)
    setImageResult(null)
    setImage(null)
    setEngineStatus('idle')
    setProgress(IDLE_PROGRESS)
    setImageView('upload')
  }, [stopTimer, revokeUrl])

  // Video handlers
  const handleVideoSelected = useCallback(
    async (file: File) => {
      setVideoError(null)
      setIsDecodingVideo(true)
      try {
        const loaded = await loadValidatedVideo(file)
        revokeUrl(videoResultUrlRef)
        revokeUrl(videoUrlRef)
        videoUrlRef.current = loaded.previewUrl
        setVideoResult(null)
        setVideo(loaded)
        setEngineStatus('idle')
        setProgress(IDLE_PROGRESS)
        setVideoView('edit')
      } catch (err) {
        setVideoError(err instanceof Error ? err.message : 'Failed to load video.')
      } finally {
        setIsDecodingVideo(false)
      }
    },
    [revokeUrl],
  )

  const handleRemoveVideoWatermark = useCallback(
    async (
      boxes: VideoBox[],
      method: VideoRemovalMethod,
      startTimeSec?: number,
      endTimeSec?: number,
      maskCanvas?: HTMLCanvasElement,
    ) => {
      if (!video) return
      setVideoError(null)
      setActiveVideoMethod(method)
      setProcessingMode('video')
      setEngineStatus('loading-model')
      setProgress({
        status: 'loading-model',
        progress: 0.02,
        message:
          method === 'ai-lama'
            ? 'Loading FFmpeg & preparing AI Ultra (LaMa)…'
            : method === 'ai-migan'
              ? 'Loading FFmpeg & preparing AI Clean (MI-GAN)…'
              : 'Loading FFmpeg…',
      })
      startTimer()

      try {
        const output = await videoEngine.removeWatermark(
          {
            videoFile: video.file,
            boxes,
            maskCanvas,
            startTimeSec,
            endTimeSec,
            method,
          },
          (update) => {
            setProgress(update)
            setEngineStatus(update.status)
            if (update.status === 'processing' || update.status === 'done') {
              setFfmpegReady(true)
            }
          },
        )

        stopTimer()
        revokeUrl(videoResultUrlRef)
        const cleanedUrl = URL.createObjectURL(output.cleanedBlob)
        videoResultUrlRef.current = cleanedUrl
        setVideoResult({
          blob: output.cleanedBlob,
          url: cleanedUrl,
          mimeType: output.mimeType,
          durationMs: output.durationMs,
        })
        setFfmpegReady(true)
        setEngineStatus('done')
        setProgress({
          status: 'done',
          progress: 1,
          message: 'Video ready',
        })
        setVideoView('result')
      } catch (err) {
        stopTimer()
        const message =
          err instanceof Error
            ? err.message
            : 'An unexpected error occurred while processing the video.'
        setEngineStatus('error')
        setProgress({ status: 'error', progress: 0, message })
        setVideoError(message)
      }
    },
    [video, startTimer, stopTimer, revokeUrl],
  )

  const handleUploadNewVideo = useCallback(() => {
    stopTimer()
    revokeUrl(videoResultUrlRef)
    revokeUrl(videoUrlRef)
    setVideoError(null)
    setVideoResult(null)
    setVideo(null)
    setEngineStatus('idle')
    setProgress(IDLE_PROGRESS)
    setVideoView('upload')
  }, [stopTimer, revokeUrl])

  const isBusy = engineStatus === 'loading-model' || engineStatus === 'processing'

  const headerReady = mode === 'video' ? ffmpegReady : lastReadyImageModel !== null
  const headerStatusLabel =
    engineStatus === 'loading-model'
      ? processingMode === 'video'
        ? 'Loading FFmpeg'
        : 'Loading model'
      : engineStatus === 'processing'
        ? 'Processing'
        : mode === 'video'
          ? ffmpegReady
            ? 'FFmpeg Ready'
            : 'On-demand FFmpeg'
          : lastReadyImageModel === 'lama'
            ? 'LaMa Ready'
            : lastReadyImageModel === 'migan'
              ? 'MI-GAN Ready'
              : 'On-demand model'

  return (
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-[var(--wm-bg)] text-[var(--wm-text)]">
      <Header
        mode={mode}
        onModeChange={setMode}
        status={engineStatus}
        statusLabel={headerStatusLabel}
        engineReady={headerReady}
        hasMedia={mode === 'image' ? image !== null : video !== null}
        isBusy={isBusy}
        onUploadNew={mode === 'image' ? handleUploadNewImage : handleUploadNewVideo}
      />

      {/* Image Mode */}
      {mode === 'image' && imageView === 'upload' && (
        <UploadView
          onFileSelected={handleImageSelected}
          isLoading={isDecodingImage}
          error={imageError}
          onDismissError={() => setImageError(null)}
        />
      )}

      {image && (
        <main
          className={mode === 'image' && imageView === 'edit' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
          aria-hidden={!(mode === 'image' && imageView === 'edit')}
        >
          <MaskEditor
            image={image}
            isBusy={isBusy}
            error={imageError}
            onDismissError={() => setImageError(null)}
            onSubmit={handleRemoveImageWatermark}
            onActiveChange={mode === 'image' && imageView === 'edit'}
          />
        </main>
      )}

      {mode === 'image' && imageView === 'result' && image && imageResult && (
        <main className="flex min-h-0 flex-1 flex-col">
          <ResultView
            image={image}
            cleanedBlob={imageResult.blob}
            cleanedUrl={imageResult.url}
            durationMs={imageResult.durationMs}
            onEditMaskAgain={() => {
              setImageError(null)
              setImageView('edit')
            }}
            onUploadNew={handleUploadNewImage}
          />
        </main>
      )}

      {/* Video Mode */}
      {mode === 'video' && videoView === 'upload' && (
        <VideoUploadView
          onFileSelected={handleVideoSelected}
          isLoading={isDecodingVideo}
          error={videoError}
          onDismissError={() => setVideoError(null)}
        />
      )}

      {video && (
        <main
          className={mode === 'video' && videoView === 'edit' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
          aria-hidden={!(mode === 'video' && videoView === 'edit')}
        >
          <VideoBoxEditor
            video={video}
            isBusy={isBusy}
            error={videoError}
            onDismissError={() => setVideoError(null)}
            onSubmit={handleRemoveVideoWatermark}
            isActive={mode === 'video' && videoView === 'edit'}
          />
        </main>
      )}

      {mode === 'video' && videoView === 'result' && video && videoResult && (
        <main className="flex min-h-0 flex-1 flex-col">
          <VideoResultView
            video={video}
            cleanedBlob={videoResult.blob}
            cleanedUrl={videoResult.url}
            mimeType={videoResult.mimeType}
            durationMs={videoResult.durationMs}
            onEditBoxesAgain={() => {
              setVideoError(null)
              setVideoView('edit')
            }}
            onUploadNew={handleUploadNewVideo}
          />
        </main>
      )}

      {isBusy && (
        <ProcessingOverlay
          update={progress}
          elapsedMs={elapsedMs}
          mode={processingMode}
          imageModel={activeImageModel}
          videoMethod={activeVideoMethod}
        />
      )}
    </div>
  )
}
