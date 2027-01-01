import type { FFmpeg } from '@ffmpeg/ffmpeg'
import type { ProgressUpdate, VideoRemoveRequest } from '../types/engine'
import { inpaintEngine } from './inpaintEngine'

export const H264_ARGS = ['-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast', '-pix_fmt', 'yuv420p']

const FRAME_DIR = 'ai-frames'
const FRAME_PROBE = FRAME_DIR + '/frames.json'
const SEGMENT_LIST = FRAME_DIR + '/segments.ffconcat'
const RAW_PATTERN = FRAME_DIR + '/raw-%d.png'
const CLEAN_PATTERN = FRAME_DIR + '/clean-%d.png'

interface FrameStream {
  width: number
  height: number
  avg_frame_rate?: string
  r_frame_rate?: string
  time_base?: string
  sample_aspect_ratio?: string
  side_data_list?: { rotation?: number }[]
}

type Progress = (update: ProgressUpdate) => void
type Run = (args: string[], failure: string) => Promise<void>

function ratio(value?: string) {
  if (!value || !/^\d+\/\d+$/.test(value)) return undefined
  const [num, den] = value.split('/').map(Number)
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || num <= 0 || den <= 0) return undefined
  return { num, den, value }
}

function videoMask(request: VideoRemoveRequest, width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('Could not create the video mask canvas.')
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, width, height)
  if (request.maskCanvas) {
    // Exact pixel mask from auto-detect/manual refine; untouched pixels stay crisp.
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(request.maskCanvas, 0, 0, width, height)
    return canvas
  }
  ctx.fillStyle = '#fff'
  for (const box of request.boxes) {
    const x = Math.max(0, Math.floor(box.x))
    const y = Math.max(0, Math.floor(box.y))
    const right = Math.min(width, Math.ceil(box.x + box.width))
    const bottom = Math.min(height, Math.ceil(box.y + box.height))
    if (right > x && bottom > y) ctx.fillRect(x, y, right - x, bottom - y)
  }
  return canvas
}

function pngBytes(data: Awaited<ReturnType<FFmpeg['readFile']>>) {
  if (typeof data === 'string') throw new Error('FFmpeg did not return a PNG frame.')
  return data.buffer instanceof ArrayBuffer
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : Uint8Array.from(data)
}

export async function clearAIFrames(ffmpeg: FFmpeg) {
  const entries = await ffmpeg.listDir(FRAME_DIR).catch(() => [])
  await Promise.allSettled(entries.filter((entry) => !entry.isDir).map((entry) =>
    ffmpeg.deleteFile(`${FRAME_DIR}/${entry.name}`),
  ))
  await ffmpeg.deleteDir(FRAME_DIR).catch(() => undefined)
}

export async function prepareAIFrames(
  ffmpeg: FFmpeg,
  input: string,
  request: VideoRemoveRequest,
  stream: FrameStream,
  inputStart: number,
  run: Run,
  report: Progress,
): Promise<string[]> {
  const { width, height } = stream
  const fps = ratio(stream.avg_frame_rate) ?? ratio(stream.r_frame_rate)
  const timeBase = ratio(stream.time_base)
  if (!fps || !timeBase) throw new Error('Could not read the original video frame rate and time base.')
  const tick = timeBase.num / timeBase.den

  report({ status: 'processing', progress: 0.06, message: 'Reading video frame timing' })
  await ffmpeg.createDir(FRAME_DIR)
  const probeExit = await ffmpeg.ffprobe([
    '-v', 'error', '-select_streams', 'V:0', '-show_frames',
    '-show_entries', 'frame=best_effort_timestamp', '-of', 'json', '-o', FRAME_PROBE, input,
  ])
  if (probeExit !== 0) throw new Error('FFmpeg could not read the video frame timestamps.')
  const { frames } = JSON.parse(await ffmpeg.readFile(FRAME_PROBE, 'utf8') as string) as {
    frames?: { best_effort_timestamp?: number }[]
  }
  const timestamps = frames?.map(({ best_effort_timestamp }) => Number(best_effort_timestamp)) ?? []
  if (!timestamps.length || timestamps.some((pts) => !Number.isSafeInteger(pts))) {
    throw new Error('The video has no usable frame timestamps.')
  }
  await ffmpeg.deleteFile(FRAME_PROBE)

  const seconds = (pts: number) => pts * tick - inputStart
  const selected = timestamps.map((pts) => {
    const time = seconds(pts)
    return (request.startTimeSec === undefined || time >= request.startTimeSec) &&
      (request.endTimeSec === undefined || time < request.endTimeSec)
  })
  const total = selected.filter(Boolean).length
  const maskCanvas = videoMask(request, width, height)
  const model = request.method === 'ai-lama' ? 'lama' : 'migan'
  const displayName = model === 'lama' ? 'LaMa' : 'MI-GAN'
  const rawFrame = (number: number) => `${FRAME_DIR}/raw-${number}.png`
  const cleanFrame = (number: number) => `${FRAME_DIR}/clean-${number}.png`

  // Keep a bounded batch of RGB PNGs in MEMFS and retain only compressed H.264 between batches.
  const batchSize = Math.max(1, Math.min(24, Math.floor(64 * 1024 ** 2 / (width * height * 3))))
  const manifest = ['ffconcat version 1.0']
  const microseconds = (count: number) => Math.round(count * fps.den * 1_000_000 / fps.num)
  let completed = 0
  report({ status: 'processing', progress: 0.1, message: 'Extracting video frames' })

  for (let start = 0; start < timestamps.length; start += batchSize) {
    const count = Math.min(batchSize, timestamps.length - start)
    // Seek before the batch's first frame, then trim on the original integer PTS.
    const seek = start > 0 ? (seconds(timestamps[start - 1]) + seconds(timestamps[start])) / 2 : 0
    await run([
      '-v', 'error', '-copyts', ...(seek > 0 ? ['-ss', seek.toFixed(6)] : []),
      '-noautorotate', '-i', input, '-map', '0:V:0',
      '-vf', `trim=start_pts=${timestamps[start]}`, '-frames:v', String(count),
      '-fps_mode', 'passthrough', '-c:v', 'png', '-pix_fmt', 'rgb24', '-start_number', '0', RAW_PATTERN,
    ], 'FFmpeg could not extract the PNG frames.')

    for (let frame = 0; frame < count; frame++) {
      const raw = rawFrame(frame)
      const cleaned = cleanFrame(frame)
      if (!selected[start + frame]) {
        await ffmpeg.rename(raw, cleaned)
        continue
      }

      const png = pngBytes(await ffmpeg.readFile(raw))
      const { cleanedBlob, backend } = await inpaintEngine.removeWatermark({
        originalImage: new Blob([png], { type: 'image/png' }),
        maskCanvas,
        featherPx: request.maskCanvas ? 0 : 4,
        model,
      }, (update) => {
        if (completed === 0 && update.status === 'loading-model') {
          report({ ...update, progress: 0.1 + 0.1 * update.progress })
        }
      })
      await ffmpeg.writeFile(cleaned, new Uint8Array(await cleanedBlob.arrayBuffer()))
      await ffmpeg.deleteFile(raw)
      completed++
      report({
        status: 'processing',
        progress: 0.2 + 0.65 * completed / total,
        message: `Inpainting frame ${completed} / ${total} (${displayName} · ${backend ?? 'no inference'})`,
      })
    }

    const segment = `segment-${start}.mp4`
    const filters = []
    if (width % 2 || height % 2) filters.push('pad=ceil(iw/2)*2:ceil(ih/2)*2')
    const aspect = ratio(stream.sample_aspect_ratio?.replace(':', '/'))
    if (aspect) filters.push(`setsar=${aspect.value}`)
    await run([
      '-v', 'error', '-framerate', fps.value, '-start_number', '0', '-i', CLEAN_PATTERN,
      ...(filters.length ? ['-vf', filters.join(',')] : []),
      '-an', ...H264_ARGS, '-video_track_timescale', String(fps.num), `${FRAME_DIR}/${segment}`,
    ], 'FFmpeg could not encode the cleaned frames.')
    await Promise.all(Array.from({ length: count }, (_, frame) => ffmpeg.deleteFile(cleanFrame(frame))))

    // Use cumulative rational timing so FFconcat does not accumulate duration rounding per batch.
    const duration = (microseconds(start + count) - microseconds(start)) / 1_000_000
    manifest.push(`file '${segment}'`, `duration ${duration.toFixed(6)}`)
  }

  await ffmpeg.writeFile(SEGMENT_LIST, manifest.join('\n') + '\n')
  const offset = seconds(timestamps[0])
  const rotation = stream.side_data_list?.find((data) => Number.isFinite(data.rotation))?.rotation
  return [
    ...(offset > 0 ? ['-itsoffset', offset.toFixed(6)] : []),
    ...(rotation ? ['-display_rotation:v:0', String(rotation)] : []),
    '-f', 'concat', '-i', SEGMENT_LIST, '-i', input, '-map', '0:v:0', '-map', '1:a?',
    '-c:v', 'copy', '-c:a', 'copy', '-shortest',
  ]
}
