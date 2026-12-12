import { test } from 'node:test'
import assert from 'node:assert/strict'
import { livePlaylist, parseM3u, matchStreams, singleM3u } from '../src/streams.js'
import { loadLcn } from '../src/lcn.js'
import { raiLiveStream, raiRelinker } from '../src/rai.js'

test('la playlist TV esporta ID XMLTV, numeri canale e URL riproducibili', () => {
  const playlist = livePlaylist([
    { id: 'rete4', name: 'Rete 4', lcn: 4, stream: { mux: true, ua: 'solo sul server' } },
    { id: '20mediaset', name: '20 Mediaset', lcn: 20, stream: { ua: 'player' } },
  ], id => `http://river.test/api/live/${id}.ts`)
  const items = parseM3u(playlist)
  assert.deepEqual(items.map(item => [item.attrs['tvg-id'], item.attrs['tvg-chno'], item.ua]), [
    ['rete4', '4', ''], ['20mediaset', '20', 'player'],
  ])
})

const M3U = `#EXTM3U
#EXTINF:-1 tvg-id="Rai1.it@HD" http-user-agent="UA/1",Rai 1 HD (1080p)
http://a/rai1.m3u8
#EXTINF:-1 tvg-id="Rai1.it@SD",Rai 1 bis
http://a/dup.m3u8
#EXTINF:-1 tvg-id="20.it@SD",20 [Geo-blocked]
#EXTVLCOPT:http-referrer=http://r/
https://a/20.m3u8
#EXTINF:-1,La7d (720p)
https://a/la7d.m3u8
#EXTINF:-1,Sconosciuto
https://a/x.m3u8
#EXTINF:-1,Senza url
`

test('la sorgente Rai usa il relinker ufficiale e accetta solo HLS live firmati senza licenza DRM', () => {
  const source = 'https://mediapolis.rai.it/relinker/relinkerServlet.htm?cont=42'
  assert.equal(raiRelinker(source).href, source + '&output=64')
  assert.equal(raiRelinker(source.replace('mediapolis.rai.it', 'mediapolis.rai.it.example.test')), null)
  const url = 'https://raiuno1-live.akamaized.net/hls/live/test/playlist.m3u8?hdnea=signature'
  const xml = `<Mediapolis><url type="content"><![CDATA[${url}]]></url>
    <is_live>Y</is_live><license_url><![CDATA[{}]]></license_url></Mediapolis>`
  assert.deepEqual(raiLiveStream(xml), { url, hls: true })
  assert.equal(raiLiveStream(xml.replace('?hdnea=signature', '')), null)
  assert.equal(raiLiveStream(xml.replace('{}', '{"widevine":"licenza"}')), null)
  assert.equal(raiLiveStream(xml.replace('>Y<', '>N<')), null)
  assert.equal(raiLiveStream(xml.replace('raiuno1-live.akamaized.net', 'example.test')), null)
})

test('parseM3u legge attributi, opzioni VLC e scarta voci senza URL', () => {
  const e = parseM3u(M3U)
  assert.equal(e.length, 5)
  assert.equal(e[0].ua, 'UA/1')
  assert.equal(e[2].referrer, 'http://r/')
})

test('matchStreams associa per tvg-id/nome, alias, prima voce vince', () => {
  const m = matchStreams(parseM3u(M3U), ['rai1', '20mediaset', 'la7d'])
  assert.equal(m.get('rai1').url, 'http://a/rai1.m3u8')
  assert.equal(m.get('20mediaset').url, 'https://a/20.m3u8')
  assert.equal(m.get('la7d').url, 'https://a/la7d.m3u8')
  assert.equal(m.size, 3)
})

test('singleM3u è una playlist valida con opzioni e senza injection di righe', () => {
  const t = singleM3u('Rai\n#EXTINF x', { url: 'http://a/b.m3u8', ua: 'UA', referrer: '' })
  assert.match(t, /^#EXTM3U\r\n#EXTINF:-1,Rai #EXTINF x\r\n#EXTVLCOPT:http-user-agent=UA\r\nhttp:\/\/a\/b\.m3u8\r\n$/)
})

test('loadLcn: predefiniti presenti, file mancante ok', async () => {
  const m = await loadLcn('/nonexistent')
  assert.equal(m.rai1, 1); assert.equal(m.nove, 9); assert.ok(!('_nota' in m))
})

test('voci web="1": link ufficiale, non uno stream', () => {
  const m = matchStreams(parseM3u('#EXTM3U\n#EXTINF:-1 tvg-id="rai1" web="1",Rai 1\nhttps://www.raiplay.it/dirette/rai1\n'), ['rai1'])
  assert.equal(m.get('rai1').web, true)
})

test('la voce ufficiale di Cielo risolve la diretta da Sky e rifiuta un’altra origine', async t => {
  const playlist = `#EXTM3U
#EXTINF:-1 tvg-id="cielo" resolve="cielo",Cielo
https://www.cielotv.it/streaming
`
  const channel = matchStreams(parseM3u(playlist), ['cielo']).get('cielo')
  const url = 'https://hlslive-web-gcdn-skycdn-it.akamaized.net/TACT/11219/cieloweb/master.m3u8?hdnts=test'
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ currentStatus: 1, streaming_url: url }))

  assert.deepEqual(await channel.resolve(), { url, hls: true })
  assert.equal(fetchMock.mock.calls[0].arguments[0].href, 'https://video.sky.it/api/v1/getLivestream?id=2&isMobile=false')
  fetchMock.mock.mockImplementation(async () => Response.json({ currentStatus: 1, streaming_url: url.replace('https://hlslive-web-gcdn-skycdn-it.akamaized.net', 'https://example.test') }))
  await assert.rejects(channel.resolve(), /Diretta Cielo non disponibile/)
  assert.equal(matchStreams(parseM3u(playlist.replace('resolve="cielo"', 'web="1"')), ['cielo']).get('cielo').resolve, undefined)
})
