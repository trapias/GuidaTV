const TTL = 60000
const PAGE_SIZE = 250
const pathKey = value => value.normalize('NFC').replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()

function baseUrl(value) {
  const url = URL.parse(value || '')
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return null
  if (!url.pathname.endsWith('/')) url.pathname += '/'
  return url
}

export function createJellyfin({ url, apiUrl, apiKey, tvPath, moviePath, libraryId, fetchImpl = fetch, now = Date.now } = {}) {
  const web = baseUrl(url)
  const api = apiUrl ? baseUrl(apiUrl) : web
  const roots = { tv: tvPath && pathKey(tvPath), movie: moviePath && pathKey(moviePath) }
  if (!web || !api || !apiKey || (!roots.tv && !roots.movie)) return null
  let files, pending, retryAt = 0
  async function index() {
    const found = new Map()
    const signal = AbortSignal.timeout(6000)
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const endpoint = new URL('Items', api)
      endpoint.search = new URLSearchParams({
        Recursive: 'true', Fields: 'Path', MediaTypes: 'Video', EnableTotalRecordCount: 'false',
        Limit: String(PAGE_SIZE), StartIndex: String(offset), ...(libraryId && { ParentId: libraryId }),
      })
      const response = await fetchImpl(endpoint, { headers: { 'X-Emby-Token': apiKey }, signal, redirect: 'error' })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error('Jellyfin non disponibile')
      }
      const { Items } = await response.json()
      if (!Array.isArray(Items)) throw new Error('Libreria Jellyfin non leggibile')
      for (const item of Items) {
        if (typeof item?.Path !== 'string' || !/^[a-f0-9]{32}$/i.test(item.Id || '')) continue
        const path = pathKey(item.Path)
        if (Object.values(roots).some(root => root && path.startsWith(root + '/'))) found.set(path, item.Id)
      }
      if (Items.length < PAGE_SIZE) return found
    }
  }
  return {
    async links(rows, archivedName) {
      const available = new Set(rows.filter(row => row.status === 'saved' && row.archiveVerified && roots[row.archiveTarget || 'tv']))
      if (!available.size) return rows
      if (now() >= retryAt) {
        pending ||= index().then(result => { files = result }).catch(() => { files = null })
          .finally(() => { pending = null; retryAt = now() + TTL })
        await pending
      }
      return rows.map(row => {
        if (!available.has(row)) return row
        const root = roots[row.archiveTarget || 'tv']
        const id = files?.get(`${root}/${pathKey(archivedName(row))}`)
        return id ? { ...row, jellyfinUrl: new URL(`web/#/details?id=${id}`, web).href } : row
      })
    },
  }
}
