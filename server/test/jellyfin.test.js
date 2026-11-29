import assert from 'node:assert/strict'
import test from 'node:test'
import { createJellyfin } from '../src/jellyfin.js'

test('Jellyfin collega solo il file salvato, verificato sul NAS e indicizzato nella cartella configurata', async () => {
  const id = '0123456789abcdef0123456789abcdef'
  let requests = 0
  const jellyfin = createJellyfin({
    url: 'https://media.example.test/jellyfin', apiUrl: 'http://jellyfin:8096',
    apiKey: 'test', moviePath: '/media/Film',
    fetchImpl: async (url, options) => {
      requests++
      assert.equal(url.origin, 'http://jellyfin:8096')
      assert.equal(url.pathname, '/Items')
      assert.equal(url.searchParams.get('Fields'), 'Path')
      assert.equal(options.headers['X-Emby-Token'], 'test')
      return Response.json({ Items: [
        { Id: id, Path: '/media/Film/Città - parziale.mp4' },
        { Id: id, Path: '/media/Altro/Altro.mp4' },
      ] })
    },
  })
  const saved = { status: 'saved', archiveVerified: true, archiveTarget: 'movie' }
  const rows = [
    { ...saved, filename: 'Città - parziale.mp4' },
    { ...saved, filename: 'Altro.mp4' },
    { ...saved, filename: 'Città - parziale.mp4', archiveVerified: false },
  ]
  const [first, ...rest] = await jellyfin.links(rows, row => row.filename)
  assert.equal(first.jellyfinUrl, `https://media.example.test/jellyfin/web/#/details?id=${id}`)
  assert.deepEqual(rest, rows.slice(1))
  await jellyfin.links(rows, row => row.filename)
  assert.equal(requests, 1)
})
