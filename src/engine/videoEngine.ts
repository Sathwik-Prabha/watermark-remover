import { FFmpeg } from '@ffmpeg/ffmpeg'
import { fetchFile } from '@ffmpeg/util'
import coreUrl from '@ffmpeg/core?url'
import type { ProgressUpdate, VideoBox, VideoRemoveRequest, VideoWatermarkEngine } from '../types/engine'
import { H264_ARGS, clearAIFrames, prepareAIFrames } from './videoFrames'

const WASM_URL = import.meta.env.VITE_FFMPEG_WASM_URL ||
  'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.13.0/dist/esm/ffmpeg-core.wasm'
const MP4_AUDIO = new Set(['aac', 'mp3', 'alac', 'ac3', 'eac3', 'opus'])

type OnProgress = (update: ProgressUpdate) => void

interface ProbeStream {
  codec_type: string
  codec_name?: string
  width?: number
  height?: number
  avg_frame_rate?: string
  r_frame_rate?: string
  time_base?: string
  sample_aspect_ratio?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { rotation?: number }[]
}

interface ProbeResult {
  streams: ProbeStream[]
  format?: { start_time?: string }
}

function buildFilter(request: VideoRemoveRequest, frameWidth: number, frameHeight: number) {
  const { boxes, startTimeSec: start, endTimeSec: end } = request
  const conditions: string[] = []
  if (start !== undefined) conditions.push(`gte(t,${start})`)
  if (end !== undefined) conditions.push(`lt(t,${end})`)
  const enable = conditions.length ? `:enable='${conditions.join('*')}'` : ''
  const filters = boxes.map((box) => {
    // delogo samples a one-pixel band outside each rectangle.
    const x = Math.max(1, Math.min(frameWidth - 2, Math.floor(box.x)))
    const y = Math.max(1, Math.min(frameHeight - 2, Math.floor(box.y)))
    const right = Math.max(x + 1, Math.min(frameWidth - 1, Math.ceil(box.x + box.width)))
    const bottom = Math.max(y + 1, Math.min(frameHeight - 1, Math.ceil(box.y + box.height)))
    return `delogo=x=${x}:y=${y}:w=${right - x}:h=${bottom - y}${enable}`
  })
  if (frameWidth % 2 || frameHeight % 2) {
    filters.push(`pad=${frameWidth + frameWidth % 2}:${frameHeight + frameHeight % 2}:0:0`)
  }
  return filters.join(',')
}

function validate(request: VideoRemoveRequest) {
  const { boxes, startTimeSec: start, endTimeSec: end } = request
  const validBox = ({ x, y, width, height }: VideoBox) =>
    [x, y, width, height].every(Number.isFinite) &&
    Number.isFinite(x + width) && Number.isFinite(y + height) &&
    width > 0 && height > 0
  if (boxes.length === 0 || !boxes.every(validBox)) {
    throw new Error('Provide at least one finite video box with positive dimensions.')
  }
  if ((start !== undefined && (!Number.isFinite(start) || start < 0)) ||
      (end !== undefined && (!Number.isFinite(end) || end <= (start ?? 0)))) {
    throw new Error('Provide a nonnegative start time and an end time after it.')
  }
}

export const videoEngine: VideoWatermarkEngine = (() => {
  const ffmpeg = new FFmpeg()
  let queue = Promise.resolve()

  function enqueue<T>(job: () => Promise<T>, onProgress?: OnProgress) {
    const result = queue.then(job).catch((error: unknown) => {
      const failure = error instanceof Error ? error : new Error(String(error))
      onProgress?.({ status: 'error', progress: 0, message: failure.message })
      throw failure
    })
    queue = result.then(() => undefined, () => undefined)
    return result
  }

  async function load(onProgress?: OnProgress) {
    if (ffmpeg.loaded) return
    onProgress?.({ status: 'loading-model', progress: 0, message: 'Loading FFmpeg' })
    try {
      await ffmpeg.load({
        coreURL: new URL(coreUrl, document.baseURI).href,
        wasmURL: new URL(WASM_URL, document.baseURI).href,
        threads: 1,
      })
    } catch (error) {
      ffmpeg.terminate()
      throw error
    }
  }

  return {
    init(onProgress) {
      return enqueue(async () => {
        await load(onProgress)
        onProgress?.({ status: 'idle', progress: 1, message: 'FFmpeg is ready' })
      }, onProgress)
    },

    removeWatermark(request, onProgress) {
      return enqueue(async () => {
        const started = performance.now()
        validate(request)
        await load(onProgress)
        const useAI = request.method !== 'delogo'
        const input = 'input-video'
        const metadata = 'metadata.json'
        let output = 'output.mp4'
        const encodeStart = useAI ? 0.87 : 0.1
        const encodeMessage = useAI ? 'Assembling video and audio' : 'Encoding video'
        let lastProgress = encodeStart
        const logs: string[] = []
        function onLog({ message }: { message: string }) {
          if (message.trim()) logs.push(message.trim())
          if (logs.length > 6) logs.shift()
        }
        function onEncode({ progress }: { progress: number }) {
          const next = encodeStart + (0.96 - encodeStart) * Math.max(0, Math.min(1, progress))
          if (!(next > lastProgress)) return
          lastProgress = next
          onProgress?.({ status: 'processing', progress: next, message: encodeMessage })
        }
        async function run(args: string[], failure: string) {
          logs.length = 0
          const exit = await ffmpeg.exec(args)
          if (exit !== 0) throw new Error(logs.join('\n') || `${failure} (exit ${exit})`)
        }

        ffmpeg.on('log', onLog)
        try {
          onProgress?.({ status: 'processing', progress: 0.03, message: 'Reading the video' })
          await ffmpeg.writeFile(input, await fetchFile(request.videoFile))
          const probeExit = await ffmpeg.ffprobe([
            '-v', 'error', '-show_entries',
            'stream=codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,time_base,sample_aspect_ratio' +
              ':stream_disposition=attached_pic:stream_side_data=rotation:format=start_time',
            '-of', 'json', '-o', metadata, input,
          ])
          if (probeExit !== 0) throw new Error(logs.join('\n') || 'FFmpeg could not read this video.')
          const probe = JSON.parse(await ffmpeg.readFile(metadata, 'utf8') as string) as ProbeResult
          const video = probe.streams.find((stream) =>
            stream.codec_type === 'video' && !stream.disposition?.attached_pic)
          const width = video?.width ?? 0
          const height = video?.height ?? 0
          if (!video || width < 3 || height < 3) throw new Error('The file has no video large enough to process.')

          const audio = probe.streams.filter((stream) => stream.codec_type === 'audio')
          const mp4 = audio.every((stream) => MP4_AUDIO.has(stream.codec_name ?? ''))
          const mimeType = mp4 ? 'video/mp4' : 'video/x-matroska'
          output = mp4 ? 'output.mp4' : 'output.mkv'

          const startTime = Number(probe.format?.start_time)
          const args = useAI ? await prepareAIFrames(
            ffmpeg, input, request, { ...video, width, height }, Number.isFinite(startTime) ? startTime : 0,
            run, (update) => onProgress?.(update),
          ) : [
            '-noautorotate', '-i', input, '-map', '0:V:0', '-vf', buildFilter(request, width, height),
            ...H264_ARGS, ...(audio.length ? ['-map', '0:a', '-c:a', 'copy'] : ['-an']),
          ]
          onProgress?.({ status: 'processing', progress: lastProgress, message: encodeMessage })
          ffmpeg.on('progress', onEncode)
          await run([
            '-v', 'error', '-stats', ...args,
            ...(mp4 ? ['-movflags', '+faststart'] : []),
            output,
          ], 'FFmpeg could not write the output video.')
          onProgress?.({ status: 'processing', progress: 0.97, message: 'Preparing the download' })
          const data = await ffmpeg.readFile(output)
          if (typeof data === 'string' || !data.byteLength) throw new Error('FFmpeg produced no video data.')
          const bytes = data.buffer instanceof ArrayBuffer
            ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
            : Uint8Array.from(data)
          const cleanedBlob = new Blob([bytes], { type: mimeType })
          onProgress?.({ status: 'done', progress: 1, message: 'Video ready' })
          return { cleanedBlob, durationMs: performance.now() - started, mimeType }
        } finally {
          ffmpeg.off('log', onLog)
          ffmpeg.off('progress', onEncode)
          await Promise.allSettled([input, metadata, output].map((file) => ffmpeg.deleteFile(file)))
          if (useAI) await clearAIFrames(ffmpeg)
        }
      }, onProgress)
    },
  }
})()
