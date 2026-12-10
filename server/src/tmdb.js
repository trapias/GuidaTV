import { readFile, rename, writeFile } from 'node:fs/promises'

const API = 'https://api.themoviedb.org/3/'
const WEB = 'https://www.themoviedb.org/search/movie'
const MAX_PAGE = 1024 * 1024
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
const decode = text => text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex, dec, name) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : ENTITIES[name.toLowerCase()] ?? all)
const CARD = /<a [^>]*data-media-type="movie"[^>]*href="\/movie\/(\d+)[^"]*"[^>]*><h2[^>]*><span>([^<]*)<\/span>(?:<span[^>]*>\s*\(([^<]*)\)<\/span>)?<\/h2><\/a><span class="release_date[^"]*">([^<]*)<\/span>/g
const MISS_TTL = 7 * 86400000
const MAX_ENTRIES = 5000

const key = text => String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const lookupKey = (title, year) => `${key(title)}|${year || 0}`

// Senza credenziali legge la pagina di ricerca pubblica; con una chiave API v3 o un token v4 (JWT) usa l'API.
export function createTmdb({ credential = '', cacheFile, fetchImpl = fetch, now = Date.now } = {}) {
  const bearer = credential.includes('.')
  const cache = new Map()
  const pending = new Map()
  let loaded, saving = Promise.resolve()

  const load = () => loaded ||= (async () => {
    if (!cacheFile) return
    try { for (const [k, v] of Object.entries(JSON.parse(await readFile(cacheFile, 'utf8')))) cache.set(k, v) } catch { /* nessuna cache */ }
  })()
  const save = () => {
    if (!cacheFile) return
    saving = saving.then(async () => {
      try {
        await writeFile(cacheFile + '.tmp', JSON.stringify(Object.fromEntries(cache)))
        await rename(cacheFile + '.tmp', cacheFile)
      } catch { /* la cache è solo un'ottimizzazione */ }
    })
  }

  // Solo corrispondenze esatte del titolo (e dell'anno, con tolleranza di uno, se noto): meglio nessun link che quello di un altro film.
  const pick = (candidates, title, year) => {
    const wanted = key(title)
    return candidates.find(c => (!year || !c.year || Math.abs(c.year - year) <= 1) && (key(c.title) === wanted || key(c.original) === wanted))
  }
  const link = hit => hit ? `https://www.themoviedb.org/movie/${hit.id}` : null

  async function requestApi(path, params) {
    const url = new URL(path, API)
    url.search = new URLSearchParams({ language: 'it-IT', ...params })
    if (!bearer) url.searchParams.set('api_key', credential)
    const response = await fetchImpl(url, {
      headers: bearer ? { Authorization: `Bearer ${credential}` } : {}, signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`TMDB: HTTP ${response.status}`) }
    return response.json()
  }

  const movie = data => ({
    id: data.id, title: data.title, original: data.original_title,
    year: Number(/^\d{4}/.exec(data.release_date)?.[0]) || null,
    poster: /^\/[\w-]+\.(?:jpg|png)$/i.test(data.poster_path || '') ? `https://image.tmdb.org/t/p/w92${data.poster_path}` : null,
  })
  async function findMovies(title) {
    const { results = [] } = await requestApi('search/movie', { query: title })
    return results.filter(r => Number.isSafeInteger(r.id) && r.id > 0 && r.title).map(movie)
  }
  async function searchApi(title, year) {
    return link(pick(await findMovies(title), title, year))
  }

  async function searchWeb(title, year) {
    const url = new URL(WEB)
    url.searchParams.set('query', title)
    url.searchParams.set('language', 'it-IT')
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': 'GuidaTV' }, // TMDB rifiuta gli User-Agent che imitano un browser
      signal: AbortSignal.timeout(8000),
    })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`TMDB: HTTP ${response.status}`) }
    const page = (await response.text()).slice(0, MAX_PAGE)
    const candidates = [...page.matchAll(CARD)].map(m => ({
      id: Number(m[1]), title: decode(m[2]), original: decode(m[3] || ''), year: Number(/(\d{4})\s*$/.exec(decode(m[4]))?.[1]) || null }))
    return link(pick(candidates, title, year))
  }
  const search = credential ? searchApi : searchWeb

  return {
    searchable: Boolean(credential),
    async cachedId(title, year) {
      await load()
      const url = cache.get(lookupKey(title, year))?.url
      return /^https:\/\/www\.themoviedb\.org\/movie\/(\d+)$/.exec(url || '')?.[1] || null
    },
    async searchMovies(query) {
      if (!credential) return []
      const title = String(query || '').trim().slice(0, 200)
      return title.length >= 2 ? (await findMovies(title)).slice(0, 10) : []
    },
    async movieDetails(id) {
      if (!credential || !Number.isSafeInteger(id) || id <= 0) return null
      const data = await requestApi(`movie/${id}`, { append_to_response: 'credits,alternative_titles' })
      if (data.id !== id || !data.title) return null
      return { ...movie(data),
        aliases: (data.alternative_titles?.titles || []).filter(item => item.iso_3166_1 === 'IT').map(item => item.title),
        directors: (data.credits?.crew || []).filter(person => person.job === 'Director').map(person => person.name),
      }
    },
    async lookup(title, year) {
      title = String(title || '').trim().slice(0, 200)
      year = /^(?:18|19|20|21)\d{2}$/.test(year) ? Number(year) : 0
      if (!title) return null
      await load()
      const id = lookupKey(title, year)
      const hit = cache.get(id)
      if (hit && (hit.url || now() - hit.at < MISS_TTL)) return hit.url
      if (pending.has(id)) return pending.get(id)
      const request = search(title, year).then(url => {
        if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value)
        cache.set(id, { url, at: now() })
        save()
        return url
      }).finally(() => pending.delete(id))
      pending.set(id, request)
      return request
    },
  }
}
