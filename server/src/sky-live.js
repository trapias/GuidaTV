const SKY_LIVE = 'https://video.sky.it/api/v1/getLivestream'
const CDN = 'https://hlslive-web-gcdn-skycdn-it.akamaized.net'

export const resolveTv8 = signal => resolveSkyLive(7, '/TACT/11223/tv8web/master.m3u8', 'TV8', signal)
export const resolveCielo = signal => resolveSkyLive(2, '/TACT/11219/cieloweb/master.m3u8', 'Cielo', signal)

async function resolveSkyLive(id, path, channel, signal) {
  const timeout = AbortSignal.timeout(8000)
  const endpoint = new URL(SKY_LIVE)
  endpoint.search = new URLSearchParams({ id, isMobile: false })
  let data
  try {
    const response = await fetch(endpoint, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: 'error' })
    if (!response.ok) throw new Error(String(response.status))
    data = await response.json()
  } catch {
    throw new Error(`Impossibile ottenere la diretta ${channel} da Sky`)
  }
  const url = URL.parse(data?.streaming_url || '')
  if (data?.currentStatus !== 1 || url?.origin !== CDN || url.username || url.password ||
    url.pathname !== path || !url.searchParams.get('hdnts')) {
    throw new Error(`Diretta ${channel} non disponibile`)
  }
  return { url: url.href, hls: true }
}
