import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { bestHlsProgram, recordingStream, remuxMp4, streamInputArgs } from '../src/ffmpeg.js'
import { runRecording } from '../src/recording-capture.js'

const manifest = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=64000
audio.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1024x576
576.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,AUDIO="ita"
1080-low.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="ita"
1080-high.m3u8
`

test('sceglie la risoluzione massima e usa audio e video dello stesso programma HLS', async () => {
  const stream = { url: 'https://example.test/live.m3u8?firma=1', ua: 'Player', referrer: 'https://example.test/', liveStartIndex: -1 }
  assert.equal(bestHlsProgram(manifest), 3)
  assert.equal(bestHlsProgram('#EXTM3U\n#EXTINF:6,\nsegment.ts'), null)
  const selected = await recordingStream(stream, undefined, async (url, options) => {
    assert.equal(url.href, stream.url)
    assert.deepEqual(options.headers, { 'User-Agent': 'Player', Referer: stream.referrer })
    return new Response(manifest)
  })
  const args = streamInputArgs(selected)
  assert.deepEqual(args.slice(args.indexOf('-map')), ['-map', '0:p:3:v:0', '-map', '0:p:3:a:0', '-c', 'copy', '-f', 'mpegts'])
  assert.equal(args[args.indexOf('-live_start_index') + 1], '-1')
  assert.equal(await recordingStream(stream, undefined, async () => new Response('', { status: 403 })), stream)
})

test('ripiega sulle tracce predefinite se la variante migliore non produce un file', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'guidatv-quality-'))
  const server = createServer((_, res) => res.end(manifest)).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const previousPath = process.env.PATH
  t.after(async () => {
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    server.close()
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(join(directory, 'ffmpeg'), `#!/bin/sh
case "$*" in
  *'0:p:3:v:0'*) exit 1 ;;
  *'0:v:0'*) for output do :; done; printf 'fallback' > "$output" ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
  process.env.PATH = `${directory}:${previousPath || '/usr/bin:/bin'}`
  const output = join(directory, 'recording.ts')
  const result = await runRecording({ url: `http://127.0.0.1:${server.address().port}/live.m3u8` },
    output, new AbortController().signal, () => {})
  assert.equal(result.code, 0)
  assert.equal(await readFile(output, 'utf8'), 'fallback')
})

test('ritenta un errore ADTS ricodificando solo l’audio', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'guidatv-ffmpeg-'))
  const previousPath = process.env.PATH
  t.after(async () => {
    if (previousPath === undefined) delete process.env.PATH
    else process.env.PATH = previousPath
    await rm(directory, { recursive: true, force: true })
  })
  await writeFile(join(directory, 'ffmpeg'), `#!/bin/sh
case "$*" in
  *broken.ts*'-c copy'*) printf '[aac_adtstoasc @ 0x1] Error parsing ADTS frame header!\\n' >&2; exit 1 ;;
  *broken.ts*'-c:v copy -c:a aac'*) result='audio ricodificato' ;;
  *valid.ts*'-c copy'*) result='copia diretta' ;;
  *other.ts*'-c copy'*) printf 'Errore video\\n' >&2; exit 1 ;;
  *) exit 2 ;;
esac
for output do :; done
printf '%s' "$result" > "$output"
`, { mode: 0o700 })
  process.env.PATH = `${directory}:${previousPath || '/usr/bin:/bin'}`
  const output = join(directory, 'recording.mp4')
  await remuxMp4(['valid.ts'], output)
  assert.equal(await readFile(output, 'utf8'), 'copia diretta')
  await remuxMp4(['broken.ts'], output)
  assert.equal(await readFile(output, 'utf8'), 'audio ricodificato')
  await assert.rejects(remuxMp4(['other.ts'], output), /Errore video/)
})
