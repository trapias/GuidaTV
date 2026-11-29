import { execFile } from 'node:child_process'
import { unlink, writeFile } from 'node:fs/promises'
import { dirname, relative } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const MAX_MANIFEST_BYTES = 512 * 1024
const STREAM_TAG = '#EXT-X-STREAM-INF:'

export function bestHlsProgram(manifest) {
  if (!manifest.startsWith('#EXTM3U')) return null
  let best = null
  let attributes, program = 0
  for (const raw of manifest.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith(STREAM_TAG)) attributes = line.slice(STREAM_TAG.length)
    if (!attributes || !line || line.startsWith('#')) continue
    const index = program++
    const resolution = /(?:^|,)RESOLUTION=(\d+)x(\d+)(?:,|$)/i.exec(attributes)
    const bandwidth = Number(/(?:^|,)BANDWIDTH=(\d+)(?:,|$)/i.exec(attributes)?.[1]) || 0
    attributes = undefined
    if (!resolution) continue
    const pixels = Number(resolution[1]) * Number(resolution[2])
    if (pixels && (!best || pixels > best.pixels || pixels === best.pixels && bandwidth > best.bandwidth)) {
      best = { index, pixels, bandwidth }
    }
  }
  return best?.index ?? null
}

export async function recordingStream(stream, signal, fetchImpl = fetch) {
  const url = URL.parse(stream.url)
  if (!url || !['http:', 'https:'].includes(url.protocol) || (!stream.hls && !/\.m3u8$/i.test(url.pathname))) return stream
  const timeout = AbortSignal.timeout(2500)
  const ua = stream.ua || 'GuidaTV'
  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': ua, ...(stream.referrer && { Referer: stream.referrer }) },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      return stream
    }
    let manifest = '', size = 0
    const decoder = new TextDecoder()
    for await (const chunk of response.body) {
      size += chunk.byteLength
      if (size > MAX_MANIFEST_BYTES) return stream
      manifest += decoder.decode(chunk, { stream: true })
    }
    const program = bestHlsProgram(manifest + decoder.decode())
    return program === null ? stream : { ...stream, ua, program }
  } catch { return stream }
}

export function streamInputArgs(stream) {
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-fflags', '+genpts', '-rw_timeout', '15000000',
    '-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '5']
  if (stream.ua) args.push('-user_agent', stream.ua)
  if (stream.referrer) args.push('-referer', stream.referrer)
  if (stream.liveStartIndex != null) args.push('-live_start_index', String(stream.liveStartIndex))
  const input = stream.program == null ? '0' : `0:p:${stream.program}`
  return [...args, '-i', stream.url, '-map', `${input}:v:0`, '-map', `${input}:a:0`, '-c', 'copy', '-f', 'mpegts']
}

export async function remuxMp4(inputs, output, signal) {
  const list = inputs.length > 1 ? `${output}.ffconcat` : null
  try {
    if (list) {
      await writeFile(list, inputs.map(input => `file ${relative(dirname(list), input)}\n`).join(''))
    }
    const mux = codecs => exec('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
      ...(list ? ['-f', 'concat', '-safe', '1', '-i', list] : ['-i', inputs[0]]),
      '-map', '0:v:0', '-map', '0:a:0', ...codecs, '-movflags', '+faststart', '-f', 'mp4', output,
    ], { signal })
    return await mux(['-c', 'copy']).catch(error => {
      if (signal?.aborted || !/\[aac_adtstoasc\b/.test(error.stderr)) throw error
      return mux(['-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-abort_on', 'empty_output_stream'])
    })
  } finally {
    if (list) await unlink(list).catch(() => {})
  }
}

export async function mediaInfo(path) {
  try {
    const { stdout } = await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'format=duration:stream=width,height,avg_frame_rate,codec_name',
      '-of', 'json', path], { timeout: 5000 })
    const { format, streams } = JSON.parse(stdout)
    const seconds = Number(format?.duration)
    const video = streams?.[0]
    const [num, den] = (video?.avg_frame_rate || '').split('/').map(Number)
    const fps = Math.round(num / den * 100) / 100
    const codec = { h264: 'H.264', hevc: 'H.265', av1: 'AV1', mpeg2video: 'MPEG-2' }[video?.codec_name] || video?.codec_name
    const quality = video?.width && video?.height ? [
      `${video.width}×${video.height}`,
      Number.isFinite(fps) && fps > 0 ? `${fps} fps` : '',
      codec,
    ].filter(Boolean).join(' · ') : null
    return { durationMs: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null, quality }
  } catch { return {} }
}
