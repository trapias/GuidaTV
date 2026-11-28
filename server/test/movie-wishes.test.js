import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Recordings } from '../src/recordings.js'

const HOUR = 3600000
const now = Date.now()
const film = (t, hour, metadata = {}) => ({
  t, type: 'movie', s: now + hour * HOUR, e: now + (hour + 1) * HOUR, ...metadata,
})

async function fixture(programmes, run) {
  const directory = await mkdtemp(join(tmpdir(), 'guidatv-wishes-'))
  const store = {
    streams: new Map([['iris', { url: 'local' }], ['rai4', { web: true }]]),
    channels: new Map([['iris', { name: 'Iris', programmes }], ['rai4', { name: 'Rai 4', programmes }]]),
  }
  const options = { directory, store, limit: 1, before: 0, after: 0 }
  let queue = new Recordings(options)
  const reopen = async () => {
    await queue.stop()
    queue = new Recordings(options)
    return queue
  }
  try { await run(queue, reopen) } finally {
    await queue.stop()
    await rm(directory, { recursive: true, force: true })
  }
}

test('sceglie una replica senza conflitti, ignora gli omonimi e continua dopo una cattura parziale', async () => {
  const original = film('La città', 3, { desc: 'Regia: Ada Rossi. Una storia.' })
  const replica = film('The City', 5, { releaseYear: 2021 })
  const next = film('L’altra città', 7, { desc: 'Una storia. Regia di A. Rossi; ITA 2021' })
  await fixture([film('La città', 1, { releaseYear: 1984 }), original, replica, next], async (first, reopen) => {
    first.add('canale5', 'Canale 5', film('Altro', 3))
    const { id } = first.movies.add({ id: 123, title: 'La città', original: 'The City', year: 2021,
      aliases: ['L’altra città'], directors: ['Ada Rossi'] }, false)
    assert.equal(first.movies.add({ id: 123, title: 'La città', year: 2021 }, false).id, id)
    first.movies.sync(now)
    const job = first.get('iris', replica.s)
    assert.equal(job.movieWishId, id)
    assert.equal(first.get('iris', now + HOUR), null)
    const queue = await reopen()
    assert.equal(queue.movies.list(now)[0].status, 'scheduled')
    queue.movies.sync(now)
    assert.equal(queue.list().length, 2)
    queue.update(job.id, 'saved', 'Cattura incompleta', 1)
    const newJob = queue.get('iris', next.s)
    assert.equal(newJob.movieWishId, id)
    queue.update(newJob.id, 'saved')
    queue.movies.sync(now)
    assert.deepEqual(queue.movies.list(now), [])
    assert.equal(queue.getById(newJob.id).status, 'saved')
    assert.equal(queue.list().length, 3)
    assert.notEqual(queue.movies.add({ id: 123, title: 'La città', year: 2021 }, false).id, id)
  })
})

test('richiede conferma senza un secondo dato e ricorda il passaggio saltato', async () => {
  const film1 = film('Ombre', 1, { desc: 'La storia è ambientata nel 2021.' })
  const film2 = film('Ombre', 2)
  await fixture([film1, film2, film('Ombre', 3, { type: 'series' })], async queue => {
    const { id } = queue.movies.add({ title: 'Ombre', year: 2021 }, false)
    queue.movies.sync(now)
    assert.deepEqual(queue.list(), [])
    assert.deepEqual(queue.movies.list(now)[0].candidates.map(c => [c.channel, c.s, c.year]),
      [['iris', film1.s, null], ['iris', film2.s, null]])
    assert.equal(queue.movies.confirm(id, 'iris', film1.s, film1.e + 1000, now), null)
    const job = queue.movies.confirm(id, 'iris', film1.s, film1.e, now)
    assert.equal(job.movieWishId, id)
    assert.equal(queue.remove(job.id), true)
    assert.equal(queue.movies.confirm(id, 'iris', film1.s, film1.e, now), null)
    queue.movies.add({ title: 'Ombre', year: 2021 }, true)
    queue.movies.sync(now)
    assert.equal(queue.get('iris', film2.s).movieWishId, id)
    film2.releaseYear = 1984
    assert.equal(queue.movies.replaced(queue.get('iris', film2.s)), true)
  })
})

test('riconosce un articolo iniziale omesso e chiede conferma se la versione resta incerta', async () => {
  const airing = film('Vedova inconsolabile ringrazia quanti la consolarono', 1)
  const title = 'La vedova inconsolabile ringrazia quanti la consolarono'
  await fixture([airing, film('Le vedova inconsolabile ringrazia quanti la consolarono', 2)], async queue => {
    const { id } = queue.movies.add({ title, year: 1973, aliases: [airing.t] }, false)
    queue.movies.sync(now)
    assert.deepEqual(queue.movies.list(now)[0].candidates.map(c => c.s), [airing.s])
    assert.equal(queue.movies.list(now)[0].status, 'review')
    const job = queue.movies.confirm(id, 'iris', airing.s, airing.e, now)
    assert.equal(job.movieWishId, id)
    assert.equal(queue.movies.replaced(job), false)
  })
})

test('una variante senza articolo richiede una conferma dell’identità anche con la spunta per il titolo esatto', async () => {
  const airing = film('Terra', 1)
  await fixture([airing], async queue => {
    queue.movies.add({ title: 'La terra', year: 1948 }, true)
    queue.movies.sync(now)
    assert.equal(queue.movies.list(now)[0].status, 'review')
    airing.releaseYear = 1948
    queue.movies.sync(now)
    assert.equal(queue.movies.list(now)[0].status, 'scheduled')
  })
})
