import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { timingSafeEqual } from 'node:crypto'
import { readFile, statfs } from 'node:fs/promises'
import { extname, join, normalize } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { Store } from './store.js'
import { loadLcn } from './lcn.js'
import { livePlaylist, loadPlaylist, matchStreams, singleM3u } from './streams.js'
import { selectXmltvChannels } from './xmltv.js'
import { streamInputArgs } from './ffmpeg.js'
import { archivedName, Recordings } from './recordings.js'
import { playerSession, recordingMedia } from './recording-player.js'
import { SmbArchive } from './smb.js'
import { resolveTv8 } from './sky-live.js'
import { raiChannels, resolveRai } from './rai.js'
import { createTmdb } from './tmdb.js'
import { createPrimeVideo } from './prime-video.js'
import { telegramConfig } from './telegram.js'
import { createJellyfin } from './jellyfin.js'

const PORT = Number(process.env.PORT || 8080)
const EPG_URL = process.env.EPG_URL || 'http://epg:3000/guide.xml'
const EPG_REFRESH_URL = process.env.EPG_REFRESH_URL
const DATA_DIR = process.env.DATA_DIR || '/data'
const REFRESH_MIN = Number(process.env.REFRESH_MIN || 20)
const tmdb = createTmdb({ credential: (process.env.TMDB_API_KEY || '').trim(), cacheFile: join(DATA_DIR, 'tmdb.json') })
const primeVideo = createPrimeVideo()
const jellyfin = createJellyfin({
  url: process.env.JELLYFIN_URL, apiUrl: process.env.JELLYFIN_API_URL, apiKey: process.env.JELLYFIN_API_KEY,
  tvPath: process.env.JELLYFIN_TV_PATH, moviePath: process.env.JELLYFIN_MOVIE_PATH, libraryId: process.env.JELLYFIN_LIBRARY_ID,
})
const PUBLIC_DIR = process.env.PUBLIC_DIR || fileURLToPath(new URL('../public', import.meta.url))

const STREAMS_SOURCE = process.env.STREAMS_M3U || '' // URL o file; default /data/streams.m3u
const store = new Store({ epgUrl: EPG_URL, dataDir: DATA_DIR, lcn: await loadLcn(DATA_DIR) })
const recordingShare = process.env.RECORDINGS_SMB
const movieShare = process.env.RECORDINGS_MOVIE_SMB
const makeArchive = share => new SmbArchive({
  share,
  ip: process.env.RECORDINGS_SMB_IP,
  tailscaleHost: process.env.RECORDINGS_SMB_TAILSCALE_HOST,
  credentials: process.env.RECORDINGS_SMB_CREDENTIALS || '/run/guidatv/smb.credentials',
})
const recordingSources = new Map()
if (process.env.RECORDINGS_TV8 === '1') recordingSources.set('tv8', { resolve: resolveTv8 })
if (process.env.RECORDINGS_RAI === '1') {
  for (const channel of raiChannels) recordingSources.set(channel, { resolve: signal => resolveRai(channel, signal) })
}
const validPadding = value => /^\d+$/.test(value ?? '') && Number(value) <= 60
const padding = (value, fallback) => {
  const minutes = Number(value ?? fallback)
  return (Number.isInteger(minutes) && minutes >= 0 && minutes <= 60 ? minutes : fallback) * 60000
}
const recordings = recordingShare && new Recordings({
  directory: join(DATA_DIR, 'recordings'),
  store,
  archive: makeArchive(recordingShare),
  movieArchive: movieShare && movieShare !== recordingShare ? makeArchive(movieShare) : undefined,
  before: padding(process.env.RECORDINGS_BEFORE_MIN, 2),
  after: padding(process.env.RECORDINGS_AFTER_MIN, 10),
  limit: /^[1-8]$/.test(process.env.RECORDINGS_MAX_CONCURRENT) ? Number(process.env.RECORDINGS_MAX_CONCURRENT) : 2,
  sources: recordingSources,
  videoStationMetadata: process.env.RECORDINGS_VSMETA === '1',
  autoGuide: process.env.RECORDINGS_AUTO_GUIDE !== '0',
  telegram: telegramConfig({ token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID,
    threadId: process.env.TELEGRAM_THREAD_ID, replyUserId: process.env.TELEGRAM_REPLY_USER_ID }),
})
let playback
if (recordings && process.env.RECORDINGS_BROWSER === '1') {
  try {
    const password = (await readFile(process.env.RECORDINGS_BROWSER_PASSWORD_FILE || '/run/guidatv/browser.password', 'utf8')).trim()
    if (!password) throw new Error('password vuota')
    playback = playerSession(password)
  } catch { console.warn('Player disattivato: browser.password deve essere leggibile e non vuoto') }
}

// Stream con audio/video su tracce HLS separate (Mediaset): VLC li desincronizza, quindi li uniamo
// in un unico MPEG-TS senza ricodificare (-c copy). Un ffmpeg per spettatore, chiuso alla disconnessione.
const MAX_MUX = Number(process.env.MAX_MUX || 4)
let muxing = 0
const playUrl = (req, id, s) => (s.mux || s.resolve ? `http://${req.headers.host}/api/live/${encodeURIComponent(id)}.ts` : s.url)
function liveSource(id) {
  const stream = store.streams.get(id)
  return stream && !stream.web ? stream : recordingSources.get(id)
}

function liveChannels(selected) {
  return store.listChannels().flatMap(channel => {
    const stream = liveSource(channel.id)
    if (!stream || (selected && !selected.has(channel.id))) return []
    return [{ ...channel, stream }]
  })
}

async function liveMux(id, req, res) {
  const source = liveSource(id)
  if (!source) return json(res, { error: 'nessuno stream' }, 404)
  if (req.method === 'HEAD') return res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' }).end()
  if (muxing >= MAX_MUX) return json(res, { error: 'troppi stream attivi' }, 503)
  muxing++
  const abort = new AbortController()
  let ff
  const end = () => {
    if (abort.signal.aborted) return
    abort.abort()
    muxing--
    ff?.kill('SIGKILL')
  }
  res.on('close', end)
  let stream
  try { stream = source.resolve ? await source.resolve(abort.signal) : source }
  catch { if (!abort.signal.aborted) json(res, { error: 'Diretta non disponibile' }, 502); end(); return }
  if (abort.signal.aborted) return
  ff = spawn('ffmpeg', [...streamInputArgs(stream), 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] })
  ff.stderr.on('data', d => console.warn(`ffmpeg ${id}: ${String(d).trim().slice(0, 300)}`))
  ff.on('error', e => { console.error('ffmpeg non avviabile:', e.message); end(); if (!res.headersSent) json(res, { error: 'ffmpeg non disponibile' }, 502); else res.destroy() })
  ff.on('close', () => { end(); res.end() })
  res.writeHead(200, { 'content-type': 'video/mp2t', 'cache-control': 'no-store' })
  ff.stdout.pipe(res)
}

async function loadStreams() {
  try {
    const entries = await loadPlaylist(STREAMS_SOURCE, DATA_DIR)
    store.streams = matchStreams(entries, store.channels.keys())
    if (entries.length) console.info(`stream: ${store.streams.size} canali associati (${entries.length} voci)`)
  } catch (e) { console.warn(`playlist stream non caricata: ${e.message}`) }
}
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
}

const json = (res, data, status = 200, cache = 'no-cache') => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': cache })
  res.end(JSON.stringify(data))
}
const num = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : d)
function sameOrigin(req) {
  const origin = URL.parse(req.headers.origin || '')
  return origin && ['http:', 'https:'].includes(origin.protocol) && origin.host === req.headers.host &&
    (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
}

const media = playback && recordingMedia(recordings, playback.authenticated, json)
function playerApi(req, res) {
  if (!playback) return json(res, { error: 'Player disattivato' }, 404, 'no-store')
  if (req.method === 'GET') return json(res, { authenticated: playback.authenticated(req) }, 200, 'no-store')
  if (req.method !== 'POST') return json(res, { error: 'Metodo non consentito' }, 405, 'no-store')
  if (!sameOrigin(req)) return json(res, { error: 'Richiesta da un’altra origine' }, 403, 'no-store')
  const { status, cookie } = playback.login(req)
  if (!cookie) return json(res, { error: status === 429 ? 'Troppi tentativi. Attendi un minuto.' : 'Password errata' }, status, 'no-store')
  res.setHeader('Set-Cookie', cookie)
  return json(res, { authenticated: true }, 200, 'no-store')
}

let nasCheck, nasCheckResult
async function setupApi(req, res) {
  if (!['GET', 'POST'].includes(req.method)) return json(res, { error: 'Metodo non consentito' }, 405, 'no-store')
  if (req.method === 'POST' && !sameOrigin(req)) return json(res, { error: 'Richiesta da un’altra origine' }, 403, 'no-store')
  if (req.method === 'POST' && recordings && (!nasCheckResult || Date.now() - nasCheckResult.at > 15000)) {
    nasCheck ||= Promise.allSettled([recordings.archive, recordings.movieArchive].filter(Boolean)
      .map(archive => archive.checkWrite(recordings.directory, recordings.abort.signal)))
      .then(results => { nasCheckResult = { ok: results.every(result => result.status === 'fulfilled'), at: Date.now() } })
      .finally(() => { nasCheck = null })
    await nasCheck
  }
  const disk = recordings && await statfs(recordings.directory).catch(() => null)
  const channels = recordings ? store.listChannels().filter(ch => recordings.source(ch.id)).map(({ name, lcn }) => ({ name, lcn })) : []
  const { ok, lastError, loadedAt, channels: guideChannels } = store.health()
  return json(res, {
    guide: { ok: ok && !lastError, loadedAt, channels: guideChannels, refreshEnabled: Boolean(EPG_REFRESH_URL) },
    recording: Boolean(recordings), nas: nasCheckResult ?? null, freeBytes: disk ? disk.bavail * disk.bsize : null,
    player: Boolean(playback), playerConfigured: process.env.RECORDINGS_BROWSER === '1',
    telegram: Boolean(recordings?.telegram), telegramReplies: Boolean(recordings?.telegram?.replyUserId),
    jellyfin: Boolean(jellyfin), channels,
  }, 200, 'no-store')
}

let epgRefresh = { status: 'idle' }
let pendingRefresh
function epgRefreshApi(req, res) {
  if (!EPG_REFRESH_URL) return json(res, { error: 'Aggiornamento manuale della guida non configurato' }, 404)
  if (req.method === 'GET') return json(res, epgRefresh, 200, 'no-store')
  if (req.method !== 'POST') return json(res, { error: 'Metodo non consentito' }, 405)
  if (!sameOrigin(req)) return json(res, { error: 'Richiesta da un’altra origine' }, 403)
  startGuideRefresh()
  return json(res, epgRefresh, 202, 'no-store')
}

function startGuideRefresh() {
  if (!pendingRefresh) {
    const startedAt = Date.now()
    epgRefresh = { status: 'running', startedAt }
    pendingRefresh = requestEpgRefresh(progress => {
      epgRefresh = { status: 'running', startedAt, progress }
    }).then(updated => {
      epgRefresh = { status: 'complete', updated, startedAt }
      return true
    }).catch(error => {
      console.warn('Aggiornamento manuale EPG:', error.message)
      epgRefresh = { status: 'error', startedAt, error: 'Aggiornamento della guida non riuscito. Rimane disponibile l’ultima guida valida.' }
      return false
    }).finally(() => { pendingRefresh = null })
  }
  return pendingRefresh
}

async function requestEpgRefresh(onProgress) {
  const deadline = AbortSignal.timeout(16 * 60000)
  const workerRequest = async method => {
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(10000)])
    const response = await fetch(EPG_REFRESH_URL, { method, signal })
    if (!response.ok) throw new Error(`Servizio EPG HTTP ${response.status}`)
    return response.json()
  }
  let job = await workerRequest('POST')
  while (job.status === 'running') {
    onProgress(job.progress)
    await delay(2000, undefined, { signal: deadline })
    job = await workerRequest('GET')
  }
  if (job.status !== 'complete') throw new Error('Il servizio EPG non ha prodotto una nuova guida')
  const updated = await reloadGuide()
  if (store.lastError) throw new Error(store.lastError)
  return updated
}

function publicRecording({ movieMetadata, ...row }) {
  let movie
  try { movie = movieMetadata && JSON.parse(movieMetadata) } catch { /* metadati non leggibili */ }
  return movie?.title ? { ...row, movie: { title: movie.title, year: movie.year || null } } : row
}

async function movieWishApi(q, res, method) {
  const wishes = recordings.movies
  if (method === 'DELETE') {
    return wishes.remove(q.get('id') || '') ? json(res, { ok: true }) :
      json(res, { error: 'Film non trovato nella lista' }, 404)
  }
  if (method !== 'POST') return json(res, { error: 'Metodo non consentito' }, 405)
  if (q.has('id')) {
    const job = wishes.confirm(q.get('id'), q.get('c'), num(q.get('s'), NaN), num(q.get('e'), NaN))
    if (job?.conflict) return json(res, { error: 'Questa messa in onda si sovrappone a troppi impegni' }, 409)
    return job ? json(res, { id: job.id }, 201, 'no-store') :
      json(res, { error: 'La proposta è cambiata. Aggiorna la lista e ricontrolla il palinsesto' }, 409)
  }
  let movie
  if (q.has('tmdb')) {
    const id = num(q.get('tmdb'), NaN)
    if (!tmdb.searchable || !Number.isSafeInteger(id) || id <= 0) {
      return json(res, { error: 'Scegli un film TMDB o inserisci il titolo a mano' }, 400)
    }
    try { movie = await tmdb.movieDetails(id) } catch { return json(res, { error: 'Dettagli TMDB non disponibili' }, 502) }
    if (!movie) return json(res, { error: 'Film non trovato su TMDB' }, 404)
  } else {
    const title = q.get('title')?.trim()
    const year = q.get('year')
    if (!title || title.length > 200 || (year && !/^(?:18|19|20|21)\d{2}$/.test(year))) {
      return json(res, { error: 'Inserisci un titolo e, se lo conosci, l’anno di uscita' }, 400)
    }
    movie = { title, year: year ? Number(year) : null }
  }
  const wish = wishes.add(movie, q.get('titleOnly') === '1')
  if (!wish) return json(res, { error: 'Inserisci un titolo con lettere o numeri' }, 400)
  wishes.sync()
  return json(res, wish, 201, 'no-store')
}

async function recordingApi(q, res, req, liveTvBackend = false) {
  if (!recordings) return json(res, { error: 'Registrazioni disattivate' }, 404)
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (liveTvBackend && q.get('view') !== 'series') {
      return json(res, recordings.list().filter(row => ['scheduled', 'recording', 'waiting'].includes(row.status))
        .map(({ id, channel, title, kind, start, end, captureFrom, captureTo, seriesId, status }) =>
          ({ id, channel, title, kind, start, end, captureFrom, captureTo, seriesId, status })), 200, 'no-store')
    }
    if (q.get('view') === 'series') return json(res, recordings.listSeries(), 200, 'no-store')
    if (q.get('view') === 'movies') return json(res, { movies: recordings.movies.list(), tmdb: tmdb.searchable }, 200, 'no-store')
    if (q.get('view') === 'tmdb') {
      try { return json(res, await tmdb.searchMovies(q.get('q')), 200, 'no-store') }
      catch { return json(res, { error: 'Ricerca TMDB non disponibile' }, 502) }
    }
    if (q.get('view') === 'outcomes') {
      return json(res, [...recordings.reviewAlerts(), ...recordings.outcomes()].map(({ id, kind }) => ({ id, kind })), 200, 'no-store')
    }
    const visible = await recordings.visible(recordings.list(), req.headers.host, req.socket.remoteAddress)
    const rows = jellyfin ? await jellyfin.links(visible, archivedName) : visible
    return json(res, rows.map(publicRecording).map(row => {
      if (row.status !== 'scheduled') return row
      const guideChanges = recordings.guideReviews(row).map(({ programme: { s, e }, covered }) => ({ s, e, covered }))
      return { ...row, guideChanges, guideChange: guideChanges.length === 1 ? guideChanges[0] : null }
    }), 200, 'no-store')
  }
  if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return json(res, { error: 'Metodo non consentito' }, 405)
  if (!liveTvBackend && !sameOrigin(req)) {
    return json(res, { error: 'Richiesta da un’altra origine' }, 403)
  }
  if (q.get('action') === 'movie') return movieWishApi(q, res, req.method)
  if (req.method === 'DELETE') {
    if (q.get('action') === 'series') {
      return recordings.unfollow(q.get('id') || '') ? json(res, { ok: true }) : json(res, { error: 'Serie non seguita' }, 404)
    }
    if (!recordings.remove(q.get('id') || '')) return json(res, { error: 'Registrazione non annullabile' }, 409)
    recordings.movies.sync()
    return json(res, { ok: true })
  }
  if (req.method === 'POST' && q.get('action') === 'stop') {
    return recordings.finish(q.get('id') || '') ? json(res, { ok: true }, 202) :
      json(res, { error: 'La registrazione non è in corso' }, 409)
  }
  if (req.method === 'POST' && q.get('action') === 'extend') {
    const minutes = Number(q.get('minutes'))
    if (![15, 30].includes(minutes)) return json(res, { error: 'Scegli 15 o 30 minuti' }, 400)
    const { updated, conflicts, tooLong } = recordings.extendCapture(q.get('id'), num(q.get('until'), 0), minutes, q.get('confirm'))
    if (conflicts) return json(res, { error: 'Le registrazioni si sovrappongono', conflicts, limit: recordings.limit }, 409, 'no-store')
    if (tooLong) return json(res, { error: 'La cattura può durare al massimo 25 ore' }, 409)
    return updated ? json(res, publicRecording(updated), 200, 'no-store') :
      json(res, { error: 'La registrazione è cambiata o sta terminando. Controlla l’orario aggiornato.' }, 409)
  }
  if (req.method === 'PATCH' && q.get('action') === 'watch') {
    if (!EPG_REFRESH_URL || !['0', '1'].includes(q.get('enabled'))) {
      return json(res, { error: 'Controllo del palinsesto non disponibile' }, 400)
    }
    const updated = recordings.watchGuide(q.get('id'), q.get('enabled') === '1')
    return updated ? json(res, publicRecording(updated), 200, 'no-store') :
      json(res, { error: 'Attiva il ricontrollo quando mancano almeno 15 minuti all’inizio della cattura' }, 409)
  }
  const editing = req.method === 'PATCH'
  const scheduled = editing ? recordings.getById(q.get('id') || '') : null
  if (editing && !scheduled) return json(res, { error: 'Registrazione non trovata' }, 404)
  if (scheduled && scheduled.status !== 'scheduled') {
    return json(res, { error: 'Puoi modificare solo le registrazioni programmate' }, 409)
  }
  const id = scheduled?.channel ?? q.get('c')
  const start = scheduled?.start ?? num(q.get('s'), NaN)
  const manual = q.get('action') === 'manual'
  const followSeries = req.method === 'POST' && q.get('action') === 'series'
  if (scheduled && manual !== (scheduled.kind === 'manual')) {
    return json(res, { error: 'Tipo di registrazione non valido' }, 400)
  }
  const now = Date.now()
  let programme
  let moving = false
  if (manual) {
    const s = num(q.get('s'), NaN)
    const e = num(q.get('e'), NaN)
    const t = q.get('title')?.trim() || 'Registrazione manuale'
    if (!Number.isSafeInteger(s) || !Number.isSafeInteger(e) || s < now - 60000 || s > now + 365 * 86400000 ||
      e <= now || e <= s || e - s > 86400000 || t.length > 120) {
      return json(res, { error: 'Scegli un intervallo da adesso al prossimo anno, con durata massima di 24 ore' }, 400)
    }
    programme = { s, e, t }
    moving = editing
  } else if (scheduled) {
    programme = { s: scheduled.start, e: scheduled.end, t: scheduled.title }
    if (q.has('guideStart') || q.has('guideEnd')) {
      const start = num(q.get('guideStart'), NaN)
      const end = num(q.get('guideEnd'), NaN)
      const candidate = recordings.guideReviews(scheduled, now).find(({ programme: { s, e } }) => s === start && e === end)
      if (!candidate) {
        return json(res, { error: 'La proposta del palinsesto è cambiata. Riapri Registrazioni per aggiornarla' }, 409)
      }
      programme = { ...programme, s: start, e: end }
      moving = true
    }
  } else {
    programme = store.programme(id, start)
  }
  if (!programme) return json(res, { error: 'Programma non trovato' }, 404)
  if (!scheduled && (!store.channels.has(id) || !recordings.source(id))) {
    return json(res, { error: 'Il canale non ha uno stream registrabile' }, 409)
  }
  if (followSeries) {
    const rule = recordings.follow(id, store.channels.get(id).name, programme.t)
    recordings.syncSeries(now)
    return json(res, rule, 201, 'no-store')
  }
  if (programme.e <= now) return json(res, { error: 'Il programma è già terminato' }, 409)
  const before = q.get('before')
  const after = q.get('after')
  if ([before, after].some(value => value !== null && !validPadding(value))) {
    return json(res, { error: 'I margini devono essere minuti interi da 0 a 60' }, 400)
  }
  const existing = !editing && recordings.get(id, programme.s)
  if (existing) return manual ? json(res, { error: 'Esiste già una prenotazione per questo canale e orario' }, 409) :
    json(res, publicRecording(existing), 201, 'no-store')
  const defaults = scheduled ? {
    before: scheduled.start - scheduled.captureFrom,
    after: scheduled.captureTo - scheduled.end,
  } : recordings
  const margins = manual ? { before: 0, after: 0 } : {
    before: before === null ? defaults.before : Number(before) * 60000,
    after: after === null ? defaults.after : Number(after) * 60000,
  }
  const conflicts = recordings.conflicts(programme, margins, { now, excludeId: scheduled?.id })
  if (conflicts.length && q.get('confirm') !== conflicts.map(job => job.id).sort().join(',')) {
    return json(res, { error: 'Le registrazioni si sovrappongono', conflicts, limit: recordings.limit }, 409, 'no-store')
  }
  if (scheduled) {
    const updated = moving ? recordings.move(scheduled, programme, margins, now) : recordings.reschedule(scheduled.id, margins, now)
    return updated ? json(res, publicRecording(updated), 200, 'no-store') : json(res, { error: 'Registrazione non modificabile. Verifica le prenotazioni sul canale' }, 409)
  }
  const added = recordings.add(id, store.channels.get(id).name, programme, { ...margins, kind: manual ? 'manual' : 'guide' })
  return json(res, publicRecording(added), 201, 'no-store')
}

const liveTvToken = process.env.LIVETV_BACKEND_TOKEN || ''
async function liveTvBackend(url, req, res) {
  if (!liveTvToken) return json(res, { error: 'Integrazione Jellyfin disattivata' }, 404, 'no-store')
  const expected = Buffer.from(`Bearer ${liveTvToken}`)
  const received = Buffer.from(req.headers.authorization || '')
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return json(res, { error: 'Autenticazione richiesta' }, 401, 'no-store')
  }
  const q = url.searchParams
  const read = req.method === 'GET' || req.method === 'HEAD'
  switch (url.pathname.slice('/api/livetv/backend/'.length)) {
    case 'channels':
      if (read) return json(res, liveChannels().map(({ id, name, lcn, logo }) => ({ id, name, lcn, logo })), 200, 'no-store')
      break
    case 'programmes': {
      if (!read) break
      const { programmes = [] } = store.channels.get(q.get('c')) || {}
      const from = num(q.get('from'), Date.now())
      const to = num(q.get('to'), from + 4 * 86400000)
      return json(res, await Promise.all(programmes.filter(p => p.e > from && p.s < to)
        .map(async ({ s, e, t, sub, episode, cat, type, releaseYear, desc, img }) => ({
          s, e, t, sub, episode, cat, type, releaseYear, desc, img,
          tmdbId: type === 'movie' ? await tmdb.cachedId(t, releaseYear) : null,
        }))), 200, 'no-store')
    }
    case 'defaults':
      if (read && recordings) return json(res, { before: recordings.before / 1000, after: recordings.after / 1000 }, 200, 'no-store')
      break
    case 'wishes':
      if (!recordings) break
      if (read) return json(res, recordings.movies.list(), 200, 'no-store')
      if (req.method === 'POST' || req.method === 'DELETE') return movieWishApi(q, res, req.method)
      break
    case 'wish-search':
      if (read && recordings) {
        try { return json(res, { enabled: tmdb.searchable, results: await tmdb.searchMovies(q.get('q')) }, 200, 'no-store') }
        catch { return json(res, { error: 'Ricerca TMDB non disponibile' }, 502, 'no-store') }
      }
      break
    case 'wish-match':
      if (read) {
        try { return json(res, { url: await tmdb.lookup(q.get('title'), q.get('year')) }, 200, 'no-store') }
        catch { return json(res, { url: null }, 200, 'no-store') }
      }
      break
    case 'timers':
      if ((q.has('view') && q.get('view') !== 'series') ||
          (q.has('action') && !['series', 'manual'].includes(q.get('action')))) break
      return recordingApi(q, res, req, true)
  }
  return json(res, { error: 'Operazione Jellyfin non disponibile' }, 400, 'no-store')
}

async function api(url, res, req) {
  const q = url.searchParams
  switch (url.pathname) {
    case '/api/health': return json(res, { ...store.health(), recordingEnabled: Boolean(recordings),
      epgRefreshEnabled: Boolean(EPG_REFRESH_URL), browserPlayer: Boolean(playback) })
    case '/api/channels': return json(res, store.listChannels().map(channel => ({
      ...channel, recordable: Boolean(recordings && recordings.source(channel.id)),
    })))
    case '/api/live': return json(res, { error: 'usa /api/live/<id>.ts' }, 404)
    case '/api/livetv/plugin/manifest.json':
    case '/api/livetv/plugin/GuidaTV.zip': {
      const filename = url.pathname.endsWith('.json') ? 'manifest.json' : 'GuidaTV.zip'
      const type = filename === 'manifest.json' ? 'application/json' : 'application/zip'
      try {
        const body = await readFile(join(DATA_DIR, 'jellyfin-plugin', filename))
        return res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' }).end(body)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        return json(res, { error: 'Catalogo locale non configurato' }, 404)
      }
    }
    case '/api/livetv/channels.m3u':
    case '/api/livetv/guide.xml': {
      const selected = q.has('channels') ? new Set(q.get('channels').split(',').map(id => id.trim())) : null
      const channels = liveChannels(selected)
      if (!store.loadedAt || !store.streams.size) return json(res, { error: 'Guida o dirette in caricamento' }, 503)
      const playlist = url.pathname.endsWith('.m3u')
      const type = playlist ? 'audio/x-mpegurl' : 'application/xml'
      const body = playlist
        ? livePlaylist(channels, (id, stream) => playUrl(req, id, stream))
        : selectXmltvChannels(store.xml, new Set(channels.map(channel => channel.id)))
      res.writeHead(200, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-cache' })
      return res.end(body)
    }
    case '/api/stream': { // per i player con schema URL personalizzato
      const s = store.streams.get(q.get('c'))
      return s && !s.web ? json(res, { url: playUrl(req, q.get('c'), s), name: store.channels.get(q.get('c')).name }) : json(res, { error: 'nessuno stream' }, 404)
    }
    case '/api/play.m3u': { // un click: il sistema apre il file con il player associato (VLC)
      const id = q.get('c'), s = store.streams.get(id)
      if (!s || s.web) return json(res, { error: 'nessuno stream' }, 404)
      const name = store.channels.get(id).name
      res.writeHead(200, { 'content-type': 'audio/x-mpegurl; charset=utf-8', 'content-disposition': `attachment; filename="${id}.m3u"`, 'cache-control': 'no-store' })
      return res.end(singleM3u(name, s, playUrl(req, id, s)))
    }
    case '/api/now': return json(res, store.now(num(q.get('at'), Date.now())))
    case '/api/prime-video': return json(res, await primeVideo(), 200, 'no-store')
    case '/api/schedule': {
      const from = num(q.get('from'), Date.now()), to = num(q.get('to'), from + 86400000)
      if (to - from > 4 * 86400000) return json(res, { error: 'intervallo troppo ampio' }, 400)
      const ids = q.get('channels') ? new Set(q.get('channels').split(',')) : null
      return json(res, store.schedule(from, to, ids))
    }
    case '/api/programme': {
      const p = store.programme(q.get('c'), num(q.get('s'), NaN))
      if (!p) return json(res, { error: 'non trovato' }, 404)
      const job = recordings && recordings.get(q.get('c'), p.s)
      const [recording = null] = job ? await recordings.visible([job], req.headers.host, req.socket.remoteAddress) : []
      const recordingMargins = recordings ? { before: recordings.before / 60000, after: recordings.after / 60000 } : undefined
      const series = recordings ? recordings.seriesFor(q.get('c'), p.t) : null
      return json(res, { ...p, recording: recording && publicRecording(recording), recordingMargins, followingSeries: Boolean(series?.enabled) })
    }
    case '/api/movie-link': {
      try { return json(res, { url: await tmdb.lookup(q.get('title'), q.get('year')) }) } catch { return json(res, {}) }
    }
    case '/api/search': return json(res, store.search(q.get('q') || '', num(q.get('from'), Date.now())))
    default: return json(res, { error: 'non trovato' }, 404)
  }
}

async function serveStatic(pathname, res) {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '') || 'index.html'
  if (rel.startsWith('..')) { res.writeHead(403); return res.end() }
  try {
    const file = join(PUBLIC_DIR, rel)
    const body = await readFile(file)
    res.writeHead(200, {
      'content-type': MIME[extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache', // app su LAN: rivalida sempre, così gli aggiornamenti arrivano subito sui telefoni
    })
    res.end(body)
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('404')
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x')
    if (url.pathname.startsWith('/api/livetv/backend/')) return await liveTvBackend(url, req, res)
    if (url.pathname === '/api/recordings') return await recordingApi(url.searchParams, res, req)
    if (url.pathname === '/api/epg/refresh') return epgRefreshApi(req, res)
    if (url.pathname === '/api/setup') return await setupApi(req, res)
    if (url.pathname === '/api/recordings/player') return playerApi(req, res)
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end() }
    if (url.pathname === '/api/recordings/media') return media ? await media(url.searchParams.get('id'), req, res) :
      json(res, { error: 'Player disattivato' }, 404, 'no-store')
    if (url.pathname.startsWith('/api/')) {
      const m = /^\/api\/live\/([^/]+)\.ts$/.exec(url.pathname)
      if (m) return await liveMux(decodeURIComponent(m[1]), req, res)
      return await api(url, res, req)
    }
    return await serveStatic(url.pathname, res)
  } catch (e) {
    console.error(e)
    if (!res.headersSent) json(res, { error: 'errore interno' }, 500)
  }
})

await store.loadCache()
if (recordings) await recordings.start()
server.listen(PORT, () => console.log(`GuidaTV in ascolto su :${PORT}`))

// L'epg può metterci minuti ad essere pronto al primo avvio: ritenta spesso finché non c'è una guida.
let loops = 0
let shuttingDown = false
let guideQueue = Promise.resolve()
function reloadGuide(refreshStreams = false) {
  const operation = guideQueue.then(async () => {
    const updated = await store.refresh()
    if (refreshStreams || !store.streams.size) await loadStreams()
    if (!shuttingDown && recordings) {
      try { recordings.syncGuideMoves() } catch (err) { console.warn('Orari delle registrazioni:', err.message) }
      try { recordings.syncSeries() } catch (err) { console.warn('Prenotazione serie:', err.message) }
      try { recordings.movies.sync() } catch (err) { console.warn('Film da registrare:', err.message) }
    }
    return updated
  })
  guideQueue = operation.catch(() => {})
  return operation
}
const loop = async () => {
  await reloadGuide(loops++ % 18 === 0) // ricarica gli stream ~ogni 6h
  if (shuttingDown) return
  setTimeout(loop, (store.channels.size ? REFRESH_MIN : 1) * 60000)
}
loop()
let nextGuideCheck = 0
const guideWatchTimer = recordings && EPG_REFRESH_URL && setInterval(async () => {
  const now = Date.now()
  if (now < nextGuideCheck) return
  const jobs = recordings.pendingGuideChecks(now)
  if (!jobs.length) return
  nextGuideCheck = now + 30 * 60000
  try {
    if (await startGuideRefresh() && !shuttingDown) recordings.markGuideChecked(jobs, Date.now())
  } catch (error) {
    if (!shuttingDown) console.warn('Controllo delle prenotazioni:', error.message)
  }
}, 60000)
async function shutdown() {
  shuttingDown = true
  clearInterval(guideWatchTimer)
  server.close()
  if (recordings) await recordings.stop()
  process.exit(0)
}
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, shutdown)
