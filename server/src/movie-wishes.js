import { randomUUID } from 'node:crypto'

const textKey = text => String(text || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const keys = values => [...new Set(values.map(textKey).filter(Boolean))]
const withoutArticle = title => title.replace(/^(?:il|lo|la|i|gli|le|l) /, '')
const active = job => ['scheduled', 'recording', 'waiting'].includes(job.status)
const airingKey = (channel, start) => JSON.stringify([channel, start])
const directingCredit = description => /(?:^|[.!?;\n]\s*)regia(?:\s+di\s+|\s*:\s*)([^;\n]+)(?:;\s*([^;\n]+))?/i.exec(description || '')

function releaseYear(programme, credit = directingCredit(programme.desc)) {
  if (programme.releaseYear) return programme.releaseYear
  // Gli anni citati nella trama non sono metadati del film.
  const year = /(?:^|[.\n;]\s*)(?:anno(?: di (?:uscita|produzione))?\s*:\s*|film (?:del|di produzione)\s+)((?:18|19|20|21)\d{2})\b/i.exec(programme.desc || '')
  // Alcune emittenti chiudono la descrizione con «Regia di …; USA 2005».
  const countryYear = /^[A-Z]{2,3}(?:\s*[/,]\s*[A-Z]{2,3})*\s+((?:18|19|20|21)\d{2})(?=\s*(?:[.,]|$))/.exec(credit?.[2] || '')
  return Number(year?.[1] || countryYear?.[1]) || null
}

function matchMovie(wish, programme) {
  if (programme.type && programme.type !== 'movie') return null
  const title = textKey(programme.t)
  const exact = wish.titles.includes(title)
  const core = withoutArticle(title)
  const missingArticle = title === core && wish.titles.some(wanted => withoutArticle(wanted) === core)
  if (!exact && !missingArticle) return null
  const credit = directingCredit(programme.desc)
  const year = releaseYear(programme, credit)
  if (wish.year && year && wish.year !== year) return null
  const directors = keys((credit?.[1] || '').split(/(?<!\b\p{Lu})\.\s/u, 1)[0].split(/,|\s+[&e]\s+/i))
  const directingMatch = directors.some(name => wish.directors.includes(name))
  const confirmed = programme.type === 'movie' && Boolean(wish.year && wish.year === year || directingMatch)
  return { year, automatic: confirmed || exact && programme.type === 'movie' && Boolean(wish.titleOnly) }
}

export class MovieWishes {
  constructor(recordings) {
    this.recordings = recordings
    this.db = recordings.db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS movie_wishes (
        id TEXT PRIMARY KEY, identity TEXT NOT NULL UNIQUE, title TEXT NOT NULL, year INTEGER, tmdbId INTEGER,
        titles TEXT NOT NULL, directors TEXT NOT NULL, poster TEXT, titleOnly INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS movie_wish_skips (
        wishId TEXT NOT NULL, channel TEXT NOT NULL, start INTEGER NOT NULL, PRIMARY KEY(wishId, channel, start)
      );
      CREATE INDEX IF NOT EXISTS recordings_movie_wish ON recordings(movieWishId) WHERE movieWishId IS NOT NULL;
    `)
    const completed = this.db.prepare(`
      SELECT id FROM movie_wishes WHERE EXISTS (
        SELECT 1 FROM recordings WHERE movieWishId = movie_wishes.id AND status = 'saved' AND partial = 0
      )
    `).all()
    for (const { id } of completed) this.remove(id)
  }

  add({ id: tmdbId = null, title, year = null, original, aliases = [], directors = [], poster = null }, titleOnly) {
    const titleKey = textKey(title)
    if (!titleKey) return null
    const identity = tmdbId ? `tmdb:${tmdbId}` : `title:${titleKey}:${year ?? ''}`
    return this.db.prepare(`
      INSERT INTO movie_wishes (id, identity, title, year, tmdbId, titles, directors, poster, titleOnly)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(identity) DO UPDATE SET titleOnly = excluded.titleOnly RETURNING id
    `).get(randomUUID(), identity, title, year, tmdbId, JSON.stringify(keys([title, original, ...aliases])),
      JSON.stringify(keys(directors)), poster, Number(titleOnly))
  }

  remove(id) {
    const removed = this.db.prepare('DELETE FROM movie_wishes WHERE id = ? RETURNING id').get(id)
    if (removed) this.db.prepare('DELETE FROM movie_wish_skips WHERE wishId = ?').run(id)
    return Boolean(removed)
  }

  skip(wishId, channel, start) {
    this.db.prepare(`INSERT OR IGNORE INTO movie_wish_skips
      SELECT id, ?, ? FROM movie_wishes WHERE id = ?`).run(channel, start, wishId)
  }

  wishes() {
    return this.db.prepare('SELECT * FROM movie_wishes ORDER BY rowid').all().map(wish => ({
      ...wish, titles: JSON.parse(wish.titles), directors: JSON.parse(wish.directors),
    }))
  }

  airings(wishes, now) {
    const wanted = new Set(wishes.flatMap(wish => wish.titles.map(withoutArticle)))
    const byTitle = new Map()
    if (!wanted.size) return byTitle
    for (const [channel, { name, programmes }] of this.recordings.store?.channels || []) {
      if (!this.recordings.source(channel)) continue
      for (const programme of programmes) {
        if (programme.s <= now) continue
        const title = withoutArticle(textKey(programme.t))
        if (!wanted.has(title)) continue
        const candidates = byTitle.get(title) || []
        candidates.push({ channel, name, programme })
        byTitle.set(title, candidates)
      }
    }
    return byTitle
  }

  state(wish, byTitle) {
    const jobs = this.db.prepare('SELECT * FROM recordings WHERE movieWishId = ? ORDER BY start DESC').all(wish.id)
    const job = jobs.find(active)
    if (job) return { job, candidates: [] }
    const skipped = new Set(this.db.prepare('SELECT channel, start FROM movie_wish_skips WHERE wishId = ?').all(wish.id)
      .map(row => airingKey(row.channel, row.start)))
    const titleKeys = new Set(wish.titles.map(withoutArticle))
    const candidates = [...titleKeys].flatMap(title => byTitle.get(title) || []).flatMap(airing => {
      const { channel, programme } = airing
      if (skipped.has(airingKey(channel, programme.s))) return []
      const match = matchMovie(wish, programme)
      if (!match) return []
      const existing = this.recordings.get(channel, programme.s)
      if (existing && (existing.movieWishId || existing.kind !== 'guide' || !active(existing) ||
          textKey(existing.title) !== textKey(programme.t) ||
          existing.captureFrom > programme.s || existing.captureTo < programme.e)) return []
      return [{ ...airing, ...match, existing }]
    }).sort((a, b) => a.programme.s - b.programme.s || a.name.localeCompare(b.name, 'it'))
    return { candidates, lastAttempt: jobs[0] }
  }

  book(wish, { channel, name, programme, existing }) {
    if (existing) {
      return this.db.prepare('UPDATE recordings SET movieWishId = ? WHERE id = ? AND movieWishId IS NULL RETURNING id')
        .get(wish.id, existing.id)
    }
    return this.recordings.add(channel, name, { ...programme, type: 'movie',
      releaseYear: wish.year || releaseYear(programme),
    }, { movieWishId: wish.id })
  }

  sync(now = Date.now()) {
    const wishes = this.wishes()
    const byTitle = this.airings(wishes, now)
    for (const wish of wishes) {
      const { candidates } = this.state(wish, byTitle)
      const chosen = candidates.find(candidate => candidate.automatic &&
        (candidate.existing || !this.recordings.conflicts(candidate.programme, this.recordings, { now }).length))
      if (chosen) this.book(wish, chosen)
    }
  }

  list(now = Date.now()) {
    const wishes = this.wishes()
    const byTitle = this.airings(wishes, now)
    return wishes.map(wish => {
      const { job, candidates, lastAttempt } = this.state(wish, byTitle)
      return { id: wish.id, title: wish.title, year: wish.year, tmdbId: wish.tmdbId, poster: wish.poster,
        status: job?.status || (candidates.length ? 'review' : 'searching'),
        ...(job && { start: job.start, channelName: job.channelName }),
        ...(lastAttempt && { lastAttempt: lastAttempt.partial ? 'partial' : lastAttempt.status }),
        candidates: candidates.slice(0, 5).map(({ channel, name, programme, year, existing }) => ({
          channel, name, s: programme.s, e: programme.e, title: programme.t, year,
          description: (programme.desc || '').slice(0, 450),
          conflict: !existing && this.recordings.conflicts(programme, this.recordings, { now }).length > 0,
        })),
      }
    })
  }

  reviewAlerts(now = Date.now()) {
    return this.list(now).flatMap(wish => {
      const airing = wish.candidates.find(candidate => !candidate.conflict)
      if (!airing) return []
      return [{
        id: `movie-review:${wish.id}:${airing.channel}:${airing.s}`, kind: 'movie-review',
        title: wish.title, year: wish.year, channelName: airing.name, start: airing.s, end: airing.e,
        action: { kind: 'movie', id: wish.id, channel: airing.channel, start: airing.s, end: airing.e },
      }]
    })
  }

  confirm(id, channel, start, end, now = Date.now()) {
    const wish = this.wishes().find(entry => entry.id === id)
    if (!wish) return null
    const { candidates } = this.state(wish, this.airings([wish], now))
    const candidate = candidates.find(({ channel: c, programme }) => c === channel && programme.s === start && programme.e === end)
    if (!candidate) return null
    if (!candidate.existing && this.recordings.conflicts(candidate.programme, this.recordings, { now }).length) {
      return { conflict: true }
    }
    return this.book(wish, candidate)
  }

  decline(id, channel, start, end, now = Date.now()) {
    const wish = this.wishes().find(entry => entry.id === id)
    if (!wish) return false
    const { candidates } = this.state(wish, this.airings([wish], now))
    if (!candidates.some(airing => airing.channel === channel && airing.programme.s === start && airing.programme.e === end)) return false
    this.skip(id, channel, start)
    this.sync(now)
    return true
  }

  replaced(job) {
    const wish = this.wishes().find(entry => entry.id === job.movieWishId)
    const store = this.recordings.store
    if (!wish || store?.lastError) return false
    const current = store?.channels?.get(job.channel)?.programmes.find(p => p.s <= job.start && job.start < p.e)
    return Boolean(current && !matchMovie(wish, current))
  }
}
