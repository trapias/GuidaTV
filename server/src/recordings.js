import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { readdir, rename, rm, statfs, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mediaInfo, remuxMp4 } from './ffmpeg.js'
import { guideCandidates, guideChange, titleKey } from './recording-guide.js'
import { MovieWishes } from './movie-wishes.js'
import { TelegramNotifications } from './telegram.js'
import { captureDynamic, fileSize, runRecording } from './recording-capture.js'
import { encodeMovieMetadata, movieMetadata, moviePoster } from './vsmeta.js'

const MIN_FREE = 1024 ** 3
const RETRY_MS = 60000
const ARCHIVE_CACHE_MS = 10000
const GUIDE_CHECK_LEAD = 15 * 60000
export const archivedName = row => row.partial ? row.filename.replace(/(\.(?:mp4|ts))$/, ' - parziale$1') : row.filename
const earlyStopReason = (row, at) => at < row.end ? 'Fermata prima della fine prevista del programma' : null

const archiveNamePart = (value, limit) =>
  Array.from(value.replace(/[^\p{L}\p{N}() -]+/gu, ' ').trim().replace(/ +/g, ' ')).slice(0, limit).join('').trim()

function archiveName(title, channel, start, id) {
  const date = new Date(start).toLocaleString('sv-SE', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).replace(':', '-')
  return `${date} - ${archiveNamePart(channel, 42)} - ${archiveNamePart(title, 42)} [${id.slice(0, 8)}].mp4`
}

export class Recordings {
  constructor({ directory, store, archive, movieArchive, before, after, limit = 2, sources = new Map(),
    videoStationMetadata = false, autoGuide = true, telegram, log = console }) {
    this.directory = directory
    this.store = store
    this.archive = archive
    this.movieArchive = movieArchive
    this.archiveChecks = new Map()
    this.videoChecks = new Map()
    this.before = before
    this.after = after
    this.limit = limit
    this.sources = sources
    this.videoStationMetadata = videoStationMetadata
    this.autoGuide = autoGuide
    this.log = log
    this.active = new Map()
    this.abort = new AbortController()
    mkdirSync(directory, { recursive: true })
    this.db = new DatabaseSync(join(directory, 'jobs.sqlite'))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS recordings (
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, channelName TEXT NOT NULL, title TEXT NOT NULL,
        start INTEGER NOT NULL, end INTEGER NOT NULL, captureFrom INTEGER NOT NULL, captureTo INTEGER NOT NULL,
        filename TEXT NOT NULL, status TEXT NOT NULL, partial INTEGER NOT NULL DEFAULT 0, error TEXT,
        UNIQUE(channel, start)
      );
      UPDATE recordings SET filename = substr(filename, 1, length(filename) - 3) || '.mp4'
      WHERE status IN ('scheduled', 'recording', 'waiting') AND filename LIKE '%.ts';
      CREATE TABLE IF NOT EXISTS series_rules (
        id TEXT PRIMARY KEY, channel TEXT NOT NULL, channelName TEXT NOT NULL,
        title TEXT NOT NULL, titleKey TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
        UNIQUE(channel, titleKey)
      );
      CREATE TABLE IF NOT EXISTS series_skips (
        ruleId TEXT NOT NULL, start INTEGER NOT NULL, episode TEXT,
        PRIMARY KEY(ruleId, start)
      );
      CREATE TABLE IF NOT EXISTS guide_skips (
        jobId TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL,
        PRIMARY KEY(jobId, start, end)
      );
    `)
    const columns = this.db.prepare('PRAGMA table_info(recordings)').all().map(column => column.name)
    const additions = {
      stoppedAt: 'INTEGER', uploadAfter: 'INTEGER NOT NULL DEFAULT 0',
      kind: "TEXT NOT NULL DEFAULT 'guide'", subtitle: 'TEXT', episode: 'TEXT', seriesId: 'TEXT',
      durationMs: 'INTEGER', bytes: 'INTEGER', outcomeAt: 'INTEGER', movieMetadata: 'TEXT', videoQuality: 'TEXT',
      watchGuide: 'INTEGER NOT NULL DEFAULT 0', guideCheckedAt: 'INTEGER', archiveTarget: 'TEXT', movieWishId: 'TEXT',
    }
    for (const [name, type] of Object.entries(additions)) {
      if (!columns.includes(name)) this.db.exec(`ALTER TABLE recordings ADD COLUMN ${name} ${type}`)
    }
    this.movies = new MovieWishes(this)
    this.telegram = telegram && new TelegramNotifications(this.db, { ...telegram, log, signal: this.abort.signal })
  }

  list() {
    return this.db.prepare('SELECT * FROM recordings ORDER BY start DESC').all()
  }

  source(channel) {
    const stream = this.store.streams?.get(channel)
    return stream && !stream.web ? stream : this.sources.get(channel)
  }

  archiveFor(row) {
    return row.archiveTarget === 'movie' ? this.movieArchive : this.archive
  }

  verifyArchive(archive) {
    if (!archive) return Promise.resolve({ verified: false })
    let check = this.archiveChecks.get(archive)
    if (!check || Date.now() >= check.expires) {
      check = { expires: Infinity, files: check?.files }
      check.result = archive.files(this.directory, this.abort.signal).then(files => {
        check.files = files
        return { files, verified: true }
      }).catch(() => ({ files: check.files, verified: false }))
        .finally(() => { check.expires = Date.now() + ARCHIVE_CACHE_MS })
      this.archiveChecks.set(archive, check)
    }
    return check.result
  }

  async visible(rows, requestHost, remoteAddress) {
    const verifiedRows = await Promise.all(rows.map(async row => {
      if (row.status === 'recording' && !row.videoQuality) {
        const videoQuality = await this.currentVideoQuality(row.id)
        return [videoQuality ? { ...row, videoQuality } : row]
      }
      if (row.status !== 'saved') return [row]
      const archive = this.archiveFor(row)
      const { files, verified } = await this.verifyArchive(archive)
      const filename = archivedName(row)
      if (files && !files.has(filename.toLowerCase())) return []
      return [{ ...row, archiveVerified: verified, playUrl: verified ? archive.url(filename, requestHost, remoteAddress) : null }]
    }))
    return verifiedRows.flat()
  }

  get(channel, start) {
    return this.db.prepare('SELECT * FROM recordings WHERE channel = ? AND start = ?').get(channel, start) || null
  }

  getById(id) {
    return this.db.prepare('SELECT * FROM recordings WHERE id = ?').get(id) || null
  }

  change(row, now = Date.now()) {
    return guideChange(row, this.store?.channels?.get(row.channel)?.programmes, now)
  }

  guideReviews(row, now = Date.now()) {
    const candidates = guideCandidates(row, this.store?.channels?.get(row.channel)?.programmes, now)
    if (!candidates.length) return []
    const skipped = this.db.prepare('SELECT 1 FROM guide_skips WHERE jobId = ? AND start = ? AND end = ?')
    return candidates.filter(({ s, e }) => !skipped.get(row.id, s, e)).map(programme => ({
      programme, covered: programme.s >= row.captureFrom && programme.e <= row.captureTo,
      unique: candidates.length === 1,
    }))
  }

  // Conserva i margini della singola prenotazione quando cambia il palinsesto.
  guideMoves(row, now) {
    if (row.status !== 'scheduled' || row.captureFrom <= now || !this.source(row.channel)) return []
    const before = row.start - row.captureFrom
    const after = row.captureTo - row.end
    let recordedYear
    try { recordedYear = row.movieMetadata && JSON.parse(row.movieMetadata).year } catch { /* metadati non leggibili */ }
    const margins = { before, after }
    return this.guideReviews(row, now).flatMap(({ programme, covered, unique }) => {
      if (covered || programme.s - before <= now) return []
      const existing = this.get(row.channel, programme.s)
      if (existing && existing.id !== row.id) return []
      if (recordedYear && programme.releaseYear && recordedYear !== programme.releaseYear) return []
      const certain = unique && (!row.episode || row.episode === programme.episode) &&
        (!row.subtitle || titleKey(row.subtitle) === titleKey(programme.sub || ''))
      const conflicts = this.conflicts(programme, margins, { now, excludeId: row.id })
      return [{ programme, margins, conflicts, certain }]
    })
  }

  syncGuideMoves(now = Date.now()) {
    if (!this.autoGuide || !this.store?.programme || this.store.lastError) return
    for (const row of this.db.prepare("SELECT * FROM recordings WHERE status = 'scheduled' AND kind = 'guide' ORDER BY captureFrom").all()) {
      const move = this.guideMoves(row, now)[0]
      if (move?.certain && !move.conflicts.length) this.move(row, move.programme, move.margins, now)
    }
  }

  reviewAlerts(now = Date.now()) {
    const movies = this.movies.reviewAlerts(now)
    if (!this.store?.programme || this.store.lastError) return movies
    return [...movies, ...this.db.prepare("SELECT * FROM recordings WHERE status = 'scheduled' AND kind = 'guide'").all().flatMap(row => this.guideMoves(row, now).map(move => {
      const { s, e } = move.programme
      return { id: `guide:${row.id}:${row.start}:${row.end}:${s}:${e}`, kind: 'guide', title: row.title, channelName: row.channelName, start: s,
        conflictTitles: move.conflicts.map(job => job.title),
        action: { kind: 'guide', id: row.id, originalStart: row.start, originalEnd: row.end,
          start: s, end: e, conflicts: move.conflicts.map(job => job.id).sort() },
      }
    }))]
  }

  answerReview(action, accept, now = Date.now()) {
    if (action.kind === 'movie') {
      if (!accept) return this.movies.decline(action.id, action.channel, action.start, action.end, now)
        ? 'Passaggio saltato. Il film resta in lista.' : 'Proposta scaduta o già gestita.'
      const booked = this.movies.confirm(action.id, action.channel, action.start, action.end, now)
      return booked?.conflict ? 'Ora c’è un conflitto. La prenotazione resta da confermare.' :
        booked ? 'Registrazione programmata.' : 'Proposta scaduta o già gestita.'
    }
    const row = this.getById(action.id)
    const move = row && row.start === action.originalStart && row.end === action.originalEnd &&
      this.guideMoves(row, now).find(({ programme }) => programme.s === action.start && programme.e === action.end)
    if (!move) return 'Proposta scaduta o già gestita.'
    if (!accept) {
      this.db.prepare('INSERT OR IGNORE INTO guide_skips (jobId, start, end) VALUES (?, ?, ?)')
        .run(action.id, action.start, action.end)
      return 'Prenotazione mantenuta all’orario originale.'
    }
    if (move.conflicts.map(job => job.id).sort().join(',') !== action.conflicts.join(',')) {
      return 'I conflitti sono cambiati. Ricontrolla la proposta.'
    }
    return this.move(row, move.programme, move.margins, now) ? 'Prenotazione aggiornata.' : 'Proposta scaduta o già gestita.'
  }

  watchGuide(id, enabled, now = Date.now()) {
    return this.db.prepare(`
      UPDATE recordings SET watchGuide = ?, guideCheckedAt = CASE WHEN watchGuide = ? THEN guideCheckedAt ELSE NULL END
      WHERE id = ? AND status = 'scheduled' AND kind = 'guide' AND captureFrom > ?
      RETURNING *
    `).get(Number(enabled), Number(enabled), id, enabled ? now + GUIDE_CHECK_LEAD : now) || null
  }

  pendingGuideChecks(now = Date.now()) {
    return this.db.prepare(`
      SELECT id, start, captureFrom FROM recordings WHERE status = 'scheduled' AND watchGuide = 1 AND guideCheckedAt IS NULL
      AND captureFrom BETWEEN ? AND ?
    `).all(now + GUIDE_CHECK_LEAD, now + 90 * 60000)
  }

  markGuideChecked(jobs, at) {
    const update = this.db.prepare(`
      UPDATE recordings SET guideCheckedAt = ? WHERE id = ? AND start = ? AND captureFrom = ?
      AND status = 'scheduled' AND watchGuide = 1
    `)
    for (const { id, start, captureFrom } of jobs) update.run(at, id, start, captureFrom)
  }

  listSeries() {
    return this.db.prepare('SELECT * FROM series_rules WHERE enabled = 1 ORDER BY title COLLATE NOCASE').all()
  }

  seriesFor(channel, title) {
    return this.db.prepare('SELECT * FROM series_rules WHERE channel = ? AND titleKey = ?').get(channel, titleKey(title))
  }

  follow(channel, channelName, title) {
    return this.db.prepare(`
      INSERT INTO series_rules (id, channel, channelName, title, titleKey) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (channel, titleKey) DO UPDATE SET enabled = 1 RETURNING *
    `).get(randomUUID(), channel, channelName, title, titleKey(title))
  }

  unfollow(id) {
    return this.db.prepare('UPDATE series_rules SET enabled = 0 WHERE id = ? AND enabled = 1').run(id).changes > 0
  }

  syncSeries(now = Date.now()) {
    for (const rule of this.listSeries()) {
      const channel = this.store.channels?.get(rule.channel)
      if (!channel || !this.source(rule.channel)) continue
      const jobs = this.db.prepare("SELECT * FROM recordings WHERE channel = ? AND kind = 'guide'").all(rule.channel)
        .filter(job => titleKey(job.title) === rule.titleKey)
      const skips = this.db.prepare('SELECT start, episode FROM series_skips WHERE ruleId = ?').all(rule.id)
      const occupied = new Set([...jobs, ...skips].map(row => row.start))
      const episodes = new Set([...jobs.filter(job => job.status !== 'failed'), ...skips].map(row => row.episode).filter(Boolean))
      for (const job of jobs) {
        const change = this.change(job, now)
        if (change) occupied.add(change.s)
      }
      for (const p of channel.programmes) {
        if (p.s < now || titleKey(p.t) !== rule.titleKey || occupied.has(p.s) || (p.episode && episodes.has(p.episode))) continue
        const created = this.add(rule.channel, channel.name, p, { seriesId: rule.id })
        if (created.seriesId === rule.id && p.episode) episodes.add(p.episode)
      }
    }
  }

  outcomes(now = Date.now()) {
    return this.db.prepare(`
      SELECT id, outcomeAt FROM recordings WHERE outcomeAt >= ? ORDER BY outcomeAt DESC, id LIMIT 100
    `).all(now - 30 * 86400000)
  }

  conflicts(programme, { before, after }, { now = Date.now(), excludeId = '' } = {}) {
    const from = Math.max(now, programme.s - before)
    const to = programme.e + after
    if (from >= to) return []
    const jobs = this.db.prepare(`
      SELECT id, title, channelName, captureFrom, captureTo FROM recordings
      WHERE status IN ('scheduled', 'recording') AND stoppedAt IS NULL AND captureFrom < ? AND captureTo > ?
        AND (status = 'recording' OR end > ?) AND id <> ?
    `).all(to, from, now, excludeId)
    const events = jobs.flatMap(job => [
      { time: Math.max(from, job.captureFrom), start: 1, job },
      { time: Math.min(to, job.captureTo), start: 0, job },
    ]).sort((a, b) => a.time - b.time || a.start - b.start)
    const overlapping = new Set()
    const conflicts = new Set()
    for (const { start, job } of events) {
      if (start) {
        overlapping.add(job)
        if (overlapping.size >= this.limit) {
          for (const overlap of overlapping) conflicts.add(overlap)
        }
      } else {
        overlapping.delete(job)
      }
    }
    return [...conflicts].sort((a, b) => a.captureFrom - b.captureFrom)
  }

  add(channel, name, programme, { before = this.before, after = this.after, kind = 'guide', seriesId = null, movieWishId = null } = {}) {
    const id = randomUUID()
    const metadata = kind === 'guide' && movieMetadata(programme)
    this.db.prepare(`
      INSERT INTO recordings (id, channel, channelName, title, start, end, captureFrom, captureTo, filename, status,
        kind, subtitle, episode, seriesId, movieMetadata, movieWishId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel, start) DO NOTHING
    `).run(id, channel, name, programme.t, programme.s, programme.e, programme.s - before,
      programme.e + after, archiveName(programme.t, name, programme.s, id), kind, programme.sub || null,
      programme.episode || null, seriesId, metadata ? JSON.stringify(metadata) : null, movieWishId)
    return this.get(channel, programme.s)
  }

  reschedule(id, { before, after }, now = Date.now()) {
    return this.db.prepare(`
      UPDATE recordings SET captureFrom = start - ?, captureTo = end + ?
      WHERE id = ? AND status = 'scheduled' AND end > ?
      RETURNING *
    `).get(before, after, id, now) || null
  }

  move(row, programme, { before, after }, now) {
    return this.db.prepare(`
      UPDATE recordings SET start = ?, end = ?, title = ?, captureFrom = ?, captureTo = ?, filename = ?, guideCheckedAt = NULL
      WHERE id = ? AND status = 'scheduled' AND end > ? AND NOT EXISTS (
        SELECT 1 FROM recordings r WHERE r.channel = recordings.channel AND r.start = ? AND r.id <> recordings.id
      ) RETURNING *
    `).get(programme.s, programme.e, programme.t, programme.s - before, programme.e + after,
      archiveName(programme.t, row.channelName, programme.s, row.id), row.id, now, programme.s) || null
  }

  remove(id) {
    const row = this.getById(id)
    if (!row || !['scheduled', 'failed'].includes(row.status)) return false
    const rule = row.kind === 'guide' && this.seriesFor(row.channel, row.title)
    this.db.exec('BEGIN')
    try {
      if (row.movieWishId) {
        this.movies.skip(row.movieWishId, row.channel, row.start)
        const change = this.change(row)
        if (change) this.movies.skip(row.movieWishId, row.channel, change.s)
      }
      if (rule && row.status === 'scheduled') {
        const skip = this.db.prepare('INSERT OR IGNORE INTO series_skips VALUES (?, ?, ?)')
        skip.run(rule.id, row.start, row.episode)
        const change = this.change(row)
        if (change) skip.run(rule.id, change.s, row.episode)
      }
      this.db.prepare('DELETE FROM recordings WHERE id = ?').run(id)
      this.db.exec('COMMIT')
      return true
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }

  finish(id) {
    const row = this.db.prepare('SELECT stoppedAt FROM recordings WHERE id = ?').get(id)
    if (row?.stoppedAt != null) return true
    const at = Date.now()
    if (!this.active.get(id)?.stop(null, at)) return false
    this.db.prepare('UPDATE recordings SET stoppedAt = ? WHERE id = ?').run(at, id)
    return true
  }

  extendCapture(id, previousEnd, minutes, confirm, now = Date.now()) {
    const row = this.getById(id)
    const capture = this.active.get(id)
    if (!capture || row?.status !== 'recording' || row.stoppedAt != null || row.captureTo <= now ||
      row.captureTo !== previousEnd) return {}
    const until = row.captureTo + minutes * 60000
    if (until - row.captureFrom > 25 * 3600000) return { tooLong: true }
    const conflicts = this.conflicts({ s: row.captureTo, e: until }, { before: 0, after: 0 }, { now, excludeId: row.id })
    if (conflicts.length && confirm !== conflicts.map(job => job.id).sort().join(',')) return { conflicts }
    if (!capture.extend(until)) return {}
    const updated = this.db.prepare('UPDATE recordings SET captureTo = ? WHERE id = ? RETURNING *').get(until, id)
    return { updated }
  }

  update(id, status, error = null, partial = 0) {
    if (status !== 'recording') this.videoChecks.delete(id)
    const uploadAfter = status === 'waiting' ? Date.now() : 0
    const outcomeAt = status === 'saved' || status === 'failed' ? Date.now() : null
    const query = this.db.prepare(`
      UPDATE recordings SET status = ?, error = ?, partial = ?, uploadAfter = ?, outcomeAt = ? WHERE id = ?
      RETURNING id, title, channelName, partial, filename, archiveTarget, movieWishId, videoQuality
    `)
    const finalize = status === 'saved' && (this.telegram || !partial)
    if (finalize) this.db.exec('BEGIN')
    let row
    try {
      row = query.get(status, error, partial, uploadAfter, outcomeAt, id)
      if (finalize) {
        if (row) {
          if (row.movieWishId && !row.partial) this.movies.remove(row.movieWishId)
          this.telegram?.saved(row, archivedName(row))
        }
        this.db.exec('COMMIT')
      }
    } catch (err) {
      if (finalize) this.db.exec('ROLLBACK')
      throw err
    }
    if (outcomeAt && row?.movieWishId) {
      try { this.movies.sync() } catch (err) { this.log.warn('Film da registrare:', err.message) }
    }
  }

  async measure(id, path, bytes) {
    const { durationMs = null, quality = null } = await mediaInfo(path)
    this.db.prepare(`
      UPDATE recordings SET bytes = ?, durationMs = COALESCE(?, durationMs), videoQuality = COALESCE(?, videoQuality) WHERE id = ?
    `).run(bytes, durationMs, quality, id)
  }

  currentVideoQuality(id) {
    const previous = this.videoChecks.get(id)
    if (previous && Date.now() < previous.until) return previous.result
    const result = (async () => {
      const files = await this.captureFiles(id)
      const latest = files.findLast(file => file.bytes >= 128 * 1024)
      if (!latest) return null
      const { quality } = await mediaInfo(latest.path)
      if (quality && !this.abort.signal.aborted) {
        this.db.prepare("UPDATE recordings SET videoQuality = ? WHERE id = ? AND status = 'recording'").run(quality, id)
      }
      return quality
    })().catch(() => null)
    this.videoChecks.set(id, { until: Date.now() + 15000, result })
    return result
  }

  localName(id) { return `${id}.ts` }

  rememberMovie(row) {
    if (row.movieMetadata || row.kind !== 'guide') return row.movieMetadata
    const change = this.change({ ...row, status: 'scheduled' }, row.start - 1)
    const programme = this.store?.programme?.(row.channel, change?.s ?? row.start)
    if (!programme || titleKey(programme.t) !== titleKey(row.title)) return null
    const info = movieMetadata(programme)
    if (!info) return null
    const metadata = JSON.stringify(info)
    this.db.prepare('UPDATE recordings SET movieMetadata = ? WHERE id = ?').run(metadata, row.id)
    return metadata
  }

  async reserveArchive(row) {
    if (row.archiveTarget) return row
    const metadata = this.movieArchive && this.rememberMovie(row)
    let filename = row.filename
    if (metadata) {
      const { title, year } = JSON.parse(metadata)
      const name = archiveNamePart(title, 48)
      if (name) {
        const stem = year ? `${name} (${year})` : name
        const candidate = archivedName({ ...row, filename: `${stem}.mp4` })
        const paths = [candidate, `${candidate}.part`, `${candidate}.vsmeta`, `${candidate}.vsmeta.part`]
        const sizes = await Promise.all(paths.map(path => this.movieArchive.fileSize(this.directory, path, this.abort.signal)))
        filename = sizes.every(size => size === null) ? `${stem}.mp4` : `${stem} [${row.id.slice(0, 8)}].mp4`
      }
    }
    const target = metadata ? 'movie' : 'tv'
    this.db.prepare('UPDATE recordings SET archiveTarget = ?, filename = ? WHERE id = ?')
      .run(target, filename, row.id)
    return { ...row, archiveTarget: target, filename, movieMetadata: metadata || row.movieMetadata }
  }

  async prepareMovieSidecar(row) {
    if (!this.videoStationMetadata) return null
    const metadata = this.rememberMovie(row)
    if (!metadata) return null
    const name = `${row.id}.vsmeta`
    const path = join(this.directory, name)
    if (!(await fileSize(path))) {
      const info = JSON.parse(metadata)
      const poster = await moviePoster(info.image, this.abort.signal)
      const temporary = `${path}.part`
      try {
        await writeFile(temporary, encodeMovieMetadata(info, poster))
        await rename(temporary, path)
      } finally { await this.clean(temporary) }
    }
    return name
  }

  partsDirectory(id) { return join(this.directory, `${id}.parts`) }

  async captureFiles(id) {
    const directory = this.partsDirectory(id)
    const parts = await readdir(directory).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const paths = [join(this.directory, this.localName(id)), ...parts.filter(name => /^\d+\.ts$/.test(name))
      .sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).map(name => join(directory, name))]
    const files = await Promise.all(paths.map(async path => ({ path, bytes: await fileSize(path) })))
    return files.filter(file => file.bytes > 0)
  }

  async measureCapture(id, files) {
    if (files.length === 1) return this.measure(id, files[0].path, files[0].bytes)
    this.db.prepare('UPDATE recordings SET bytes = ? WHERE id = ?').run(files.reduce((sum, file) => sum + file.bytes, 0), id)
  }

  async cleanCapture(id) {
    await this.clean(join(this.directory, this.localName(id)))
    await rm(this.partsDirectory(id), { recursive: true, force: true })
      .catch(error => this.log.warn('Pulizia parti registrazione:', error.message))
  }

  async start() {
    for (const row of this.list()) {
      if (row.status === 'saved') {
        await this.cleanCapture(row.id)
        await this.clean(join(this.directory, `${row.id}.mp4`))
        await this.clean(join(this.directory, `${row.id}.vsmeta`))
      }
      if (row.status !== 'recording') continue
      const files = await this.captureFiles(row.id)
      if (files.length) {
        await this.measureCapture(row.id, files)
        const reason = row.stoppedAt == null ? 'Registrazione interrotta dal riavvio' : row.error || earlyStopReason(row, row.stoppedAt)
        this.update(row.id, 'waiting', reason, reason ? 1 : 0)
      } else if (row.stoppedAt != null) this.update(row.id, 'failed', 'Nessun video ricevuto')
      else this.update(row.id, 'scheduled')
    }
    this.timer = setInterval(() => this.tick(), 2000)
    this.telegram?.start(() => this.reviewAlerts(), (action, accept) => this.answerReview(action, accept))
    this.tick()
  }

  tick() {
    if (this.abort.signal.aborted || this.ticking) return
    this.ticking = this.processQueue().catch(err => this.log.error('Coda registrazioni:', err.message))
      .finally(() => { this.ticking = null })
  }

  async processQueue() {
    const space = await statfs(this.directory)
    if (this.abort.signal.aborted) return
    const diskFull = space.bavail * space.bsize < MIN_FREE
    if (diskFull) {
      for (const capture of this.active.values()) capture.stop('Spazio locale insufficiente')
    }

    const now = Date.now()
    const due = this.db.prepare("SELECT * FROM recordings WHERE status = 'scheduled' AND captureFrom <= ? ORDER BY captureFrom").all(now)
    for (const row of due) {
      if (row.end <= now) {
        this.update(row.id, 'failed', 'Il programma è terminato prima dell’avvio')
        continue
      }
      const stream = this.source(row.channel)
      if (!diskFull && stream && this.active.size < this.limit) {
        if (row.movieWishId && this.movies.replaced(row)) {
          this.update(row.id, 'failed', 'Il palinsesto ora indica un programma diverso')
          continue
        }
        if (this.videoStationMetadata || this.movieArchive) this.rememberMovie(row)
        if (stream.resolve) this.captureResolved(row, stream)
        else this.capture(row, stream)
      }
    }

    if (this.upload) return
    const row = this.db.prepare(`
      SELECT * FROM recordings WHERE status = 'waiting' AND uploadAfter <= ?
      ORDER BY uploadAfter, start LIMIT 1
    `).get(now)
    if (row) {
      this.upload = this.publish(row).catch(err => {
        this.log.error('Trasferimento registrazione:', err.message)
        this.retryUpload(row, 'Trasferimento non riuscito, nuovo tentativo in attesa')
      })
        .finally(() => { this.upload = null })
    }
  }

  captureResolved(row, source) {
    this.update(row.id, 'recording')
    const { stop, done, extend } = captureDynamic(row, source, this.partsDirectory(row.id))
    const settled = done.catch(error => {
      this.log.error('Cattura registrazione:', error.message)
      return { reason: 'Cattura interrotta' }
    }).then(async ({ stoppedAt, reason, failure }) => {
      const files = await this.captureFiles(row.id)
      if (!files.length) {
        this.update(row.id, 'failed', failure || reason || 'Nessun video ricevuto')
        await this.cleanCapture(row.id)
        return
      }
      if (stoppedAt != null) reason ||= earlyStopReason(row, stoppedAt)
      await this.measureCapture(row.id, files)
      this.update(row.id, 'waiting', reason, reason ? 1 : 0)
    }).catch(error => this.log.error('Chiusura registrazione:', error.message))
      .finally(() => this.active.delete(row.id))
    this.active.set(row.id, { stop, done: settled, extend })
  }

  capture(row, stream) {
    const path = join(this.directory, this.localName(row.id))
    const abort = new AbortController()
    let reason = Date.now() > row.start + 5000 ? 'Registrazione avviata dopo l’inizio' : null
    this.update(row.id, 'recording', reason)
    let ff, stoppedAt, finished = false
    let killTimer, timer
    const stop = (error, at) => {
      if (abort.signal.aborted || finished || (ff && !ff.kill('SIGINT'))) return false
      if (error) reason = error
      stoppedAt = at
      abort.abort()
      if (ff) killTimer = setTimeout(() => ff?.kill('SIGKILL'), 5000)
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
    const done = runRecording(stream, path, abort.signal, child => {
      ff = child
      if (child && Date.now() > row.start + 5000) reason ||= 'Registrazione avviata dopo l’inizio'
    }).then(async ({ code, started }) => {
      finished = true
      clearTimeout(timer)
      clearTimeout(killTimer)
      if (!started && !abort.signal.aborted) reason ||= 'Impossibile avviare FFmpeg'
      const bytes = await fileSize(path)
      if (!bytes) {
        this.update(row.id, 'failed', reason || 'Nessun video ricevuto')
        await this.clean(path)
      } else {
        if (stoppedAt != null) reason ||= earlyStopReason(row, stoppedAt)
        if ((stoppedAt == null && Date.now() < row.captureTo - 5000) || (code !== 0 && code !== 255)) {
          reason ||= 'Lo stream si è interrotto'
        }
        await this.measure(row.id, path, bytes)
        this.update(row.id, 'waiting', reason, reason ? 1 : 0)
      }
    }).catch(err => this.log.error('Chiusura registrazione:', err.message))
      .finally(() => this.active.delete(row.id))
    this.active.set(row.id, { stop, done, extend })
  }

  async publish(row) {
    const localName = `${row.id}.mp4`
    const mp4 = join(this.directory, localName)
    if (!await fileSize(mp4)) {
      const files = await this.captureFiles(row.id)
      const size = files.reduce((sum, file) => sum + file.bytes, 0)
      if (!size) return this.update(row.id, 'failed', 'Il file locale è assente o vuoto')
      const space = await statfs(this.directory)
      if (space.bavail * space.bsize < MIN_FREE + size) {
        return this.retryUpload(row, 'Spazio locale insufficiente per preparare il file MP4')
      }
      const temporary = `${mp4}.part`
      try {
        await remuxMp4(files.map(file => file.path), temporary, this.abort.signal)
        if (!await fileSize(temporary)) throw new Error('File MP4 vuoto')
        await rename(temporary, mp4)
      } catch (err) {
        await this.clean(temporary)
        if (!this.abort.signal.aborted) this.log.warn('Preparazione MP4:', err.message)
        return this.retryUpload(row, 'Preparazione MP4 non riuscita, copia locale conservata')
      }
    }
    const mp4Bytes = await fileSize(mp4)
    if (row.bytes !== mp4Bytes || row.durationMs == null || row.videoQuality == null) await this.measure(row.id, mp4, mp4Bytes)

    let archive, filename
    try {
      row = await this.reserveArchive(row)
      archive = this.archiveFor(row)
      filename = archivedName(row)
      const sidecar = await this.prepareMovieSidecar(row)
      await archive.publish(this.directory, localName, filename, this.abort.signal, sidecar)
    } catch (error) {
      if (!this.abort.signal.aborted) {
        const output = `${error.stderr || ''}\n${error.stdout || ''}`
        const status = output.match(/\bNT_STATUS_[A-Z0-9_]+\b/)?.[0]
        const reason = status || error.code || error.signal || error.message
        this.log.warn('Trasferimento NAS:', row.id, reason)
      }
      return this.retryUpload(row, 'Trasferimento al NAS non riuscito, nuovo tentativo in attesa')
    }
    // Attendi l'eventuale verifica iniziata prima del trasferimento e invalida il suo risultato.
    const check = this.archiveChecks.get(archive)
    await check?.result
    check?.files?.add(filename.toLowerCase())
    if (check && this.archiveChecks.get(archive) === check) check.expires = 0
    this.update(row.id, 'saved', row.partial ? row.error : null, row.partial)
    await this.cleanCapture(row.id)
    await this.clean(mp4)
    await this.clean(join(this.directory, `${row.id}.vsmeta`))
  }

  retryUpload(row, message) {
    if (this.abort.signal.aborted) return
    this.db.prepare("UPDATE recordings SET uploadAfter = ?, error = ? WHERE id = ? AND status = 'waiting'")
      .run(Date.now() + RETRY_MS, row.partial && row.error ? row.error : message, row.id)
  }

  async clean(path) {
    try { await unlink(path) } catch (err) { if (err.code !== 'ENOENT') this.log.warn('Pulizia registrazione:', err.message) }
  }

  async stop() {
    clearInterval(this.timer)
    this.abort.abort()
    for (const capture of this.active.values()) capture.stop('Registrazione interrotta dal riavvio')
    await Promise.allSettled([this.telegram?.stop(), this.ticking, this.upload, ...[...this.archiveChecks.values()].map(check => check.result),
      ...[...this.videoChecks.values()].map(check => check.result),
      ...[...this.active.values()].map(capture => capture.done)])
    this.db.close()
  }
}
