import { spawn } from 'node:child_process'
import { mkdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { recordingStream, streamInputArgs } from './ffmpeg.js'

export async function fileSize(path) {
  try { return (await stat(path)).size } catch (error) {
    if (error.code === 'ENOENT') return 0
    throw error
  }
}

export async function runRecording(stream, path, signal, onSpawn) {
  const selected = await recordingStream(stream, signal)
  const choices = selected.program == null ? [stream] : [selected, stream]
  let exit = { code: null, started: false }
  for (const choice of choices) {
    if (signal.aborted) break
    const child = spawn('ffmpeg', [...streamInputArgs(choice), '-y', path], { stdio: 'ignore' })
    onSpawn(child)
    exit = await new Promise(resolve => {
      child.once('error', () => resolve({ code: null, started: false }))
      child.once('close', (code, signal) => resolve({ code, signal, started: true }))
    })
    onSpawn(null)
    if (choice === choices.at(-1) || signal.aborted || !exit.started || await fileSize(path)) break
  }
  return exit
}

export function captureDynamic(row, source, directory) {
  const abort = new AbortController()
  let child, killTimer, stoppedAt, failure, reason, timer
  let finished = false
  let hasMedia = false
  let forcedStop = false
  const stop = (error, at) => {
    if (abort.signal.aborted) return false
    if (error) reason = error
    stoppedAt = at
    abort.abort()
    if (child?.kill('SIGINT')) {
      killTimer = setTimeout(() => { forcedStop = child?.kill('SIGKILL') === true }, 5000)
    }
    return true
  }
  const extend = until => {
    if (abort.signal.aborted || finished) return false
    row.captureTo = until
    clearTimeout(timer)
    timer = setTimeout(stop, Math.max(0, until - Date.now()))
    return true
  }
  extend(row.captureTo)
  const done = (async () => {
    await mkdir(directory, { recursive: true })
    let retry = 10000
    for (let attempt = 0; !abort.signal.aborted && Date.now() < row.captureTo; attempt++) {
      const path = join(directory, `${attempt}.ts`)
      let stream
      try {
        stream = await source.resolve(abort.signal)
        if (attempt && stream.hls) stream = { ...stream, liveStartIndex: -1 }
      } catch (error) {
        if (!abort.signal.aborted) failure = error.message
      }
      if (abort.signal.aborted) break
      if (stream) {
        const processStarted = Date.now()
        const { code, signal, started } = await runRecording(stream, path, abort.signal, ff => {
          child = ff
          if (ff && !hasMedia && Date.now() > row.start + 5000) reason ||= 'Registrazione avviata dopo l’inizio'
        })
        clearTimeout(killTimer)
        child = null
        const bytes = await fileSize(path)
        if (bytes) hasMedia = true
        else await unlink(path).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (abort.signal.aborted) {
          if (started && code !== 0 && code !== 255 && !(forcedStop && signal === 'SIGKILL')) reason ||= 'Lo stream si è interrotto'
          break
        }
        failure = bytes ? 'Lo stream si è interrotto' : `Nessun video ricevuto da ${row.channelName || row.channel}`
        if (bytes && Date.now() - processStarted >= 60000) retry = 10000
      }
      if (Date.now() >= row.start && Date.now() < row.end) reason ||= failure
      if (Date.now() >= row.end && !hasMedia) break
      const remaining = row.captureTo - Date.now()
      if (remaining <= 5000) break
      try { await delay(Math.min(retry, remaining), undefined, { signal: abort.signal }) } catch (error) {
        if (!abort.signal.aborted) throw error
      }
      retry = Math.min(retry * 2, 60000)
    }
    return { stoppedAt, reason, failure }
  })().finally(() => { finished = true; clearTimeout(timer); clearTimeout(killTimer) })
  return { stop, done, extend }
}
