import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Recordings } from '../src/recordings.js'
import { TelegramNotifications, telegramConfig } from '../src/telegram.js'

const destination = { token: '123:test-token', chatId: '-100123', thread: 42 }
const review = {
  id: 'movie-review:abc:rete4:100', title: 'Un film', year: 1973, channelName: 'Rete 4',
  start: Date.parse('2026-11-29T03:06:00Z'),
}

test('Telegram è facoltativo e usa token e chat, con topic solo se impostato', () => {
  assert.equal(telegramConfig(), null)
  assert.equal(telegramConfig({ token: '123' }), null)
  assert.equal(telegramConfig({ token: destination.token, chatId: destination.chatId, threadId: '0' }), null)
  assert.deepEqual(telegramConfig({ token: destination.token, chatId: destination.chatId, threadId: '42' }), destination)
  assert.equal(telegramConfig({ token: destination.token, chatId: '@canale' }).thread, 0)
})

test('rispetta il tempo di ritentativo, scarta gli avvisi superati e invia una volta sola', async () => {
  const db = new DatabaseSync(':memory:')
  const initial = Date.parse('2026-11-28T18:00:00Z')
  let now = initial
  const requests = []
  const settings = { ...destination, now: () => now, log: { warn() {} }, fetchImpl: async (url, request) => {
    requests.push({ url, method: request.method, body: JSON.parse(request.body) })
    return requests.length === 1
      ? Response.json({ ok: false, parameters: { retry_after: 90 } }, { status: 429 })
      : Response.json({ ok: true })
  } }
  try {
    let telegram = new TelegramNotifications(db, settings)
    telegram.syncReviews([review])
    await telegram.flush()
    telegram.syncReviews([])
    const current = { ...review, id: 'movie-review:abc:rete4:101' }
    telegram.syncReviews([current])
    now += 60000
    await telegram.flush()
    assert.equal(requests.length, 1)
    now = initial + 90000
    await telegram.flush()
    assert.equal(requests.length, 2)
    assert.equal(requests[1].url, 'https://api.telegram.org/bot123:test-token/sendMessage')
    assert.equal(requests[1].method, 'POST')
    assert.equal(requests[1].body.chat_id, destination.chatId)
    assert.equal(requests[1].body.message_thread_id, destination.thread)
    assert.match(requests[1].body.text, /Un film \(1973\).*Rete 4.*04:06/s)
    telegram = new TelegramNotifications(db, settings)
    telegram.syncReviews([current])
    await telegram.flush()
    assert.equal(requests.length, 2)
  } finally { db.close() }
})

test('accetta pulsanti e risposte alla proposta soltanto dall’utente e dal topic configurati', async () => {
  const db = new DatabaseSync(':memory:')
  const requests = []
  const telegram = new TelegramNotifications(db, {
    ...destination, replyUserId: '321', fetchImpl: async (url, request) => {
      requests.push({ method: url.split('/').at(-1), ...JSON.parse(request.body) })
      return Response.json({ ok: true, result: { message_id: requests.length } })
    },
  })
  try {
    const action = { kind: 'movie', id: 'abc', channel: 'rete4', start: review.start, end: review.start + 3600000 }
    telegram.syncReviews([{ ...review, action }])
    await telegram.flush()
    const firstMessage = requests[0]
    const [[, skip]] = firstMessage.reply_markup.inline_keyboard
    const replies = []
    const answer = (payload, accepted) => { replies.push({ payload, accepted }); return 'Ricevuto' }
    const message = {
      chat: { id: Number(destination.chatId) }, from: { id: 321 }, message_thread_id: destination.thread,
      reply_to_message: { message_id: 1 }, text: 'Sì!',
    }
    await telegram.handleUpdate({ message: { ...message, from: { id: 322 } } }, answer)
    await telegram.handleUpdate({ message: { ...message, message_thread_id: 43 } }, answer)
    await telegram.handleUpdate({ message: { ...message, reply_to_message: null } }, answer)
    assert.deepEqual(replies, [])
    await telegram.handleUpdate({ message }, answer)
    await telegram.handleUpdate({ message }, answer)
    assert.deepEqual(replies, [{ payload: action, accepted: true }])
    const last = { ...review, id: 'next', action: { ...action, id: 'def' } }
    telegram.syncReviews([last])
    await telegram.flush()
    const [, lastSkip] = requests.at(-1).reply_markup.inline_keyboard[0]
    assert.notEqual(lastSkip.callback_data, skip.callback_data)
    await telegram.handleUpdate({ callback_query: { id: '1', from: message.from, message, data: lastSkip.callback_data } }, answer)
    assert.deepEqual(replies.at(-1), { payload: last.action, accepted: false })
  } finally {
    await telegram.stop()
    db.close()
  }
})

test('la conferma del NAS entra in coda solo dopo il trasferimento riuscito', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'guidatv-telegram-'))
  let offline = true
  const messages = []
  const queue = new Recordings({
    directory, store: { streams: new Map() }, before: 0, after: 0,
    archive: { publish: async () => { if (offline) throw new Error('NAS non disponibile') } },
    telegram: { ...destination, fetchImpl: async (_, request) => {
      messages.push(JSON.parse(request.body))
      return Response.json({ ok: true })
    } },
  })
  try {
    const s = Date.now()
    const job = queue.add('rete4', 'Rete 4', { t: 'Un film', s, e: s + 3600000 })
    await writeFile(join(directory, `${job.id}.mp4`), 'test')
    queue.update(job.id, 'waiting', 'Cattura incompleta', 1)
    // Registra la misura nel DB per isolare il test del trasferimento da FFprobe.
    queue.db.prepare('UPDATE recordings SET bytes = 4, durationMs = 1000, videoQuality = ? WHERE id = ?')
      .run('1920×1080 · 50 fps · H.264', job.id)
    await queue.publish(queue.getById(job.id))
    await queue.telegram.flush()
    assert.deepEqual(messages, [])
    offline = false
    await queue.publish(queue.getById(job.id))
    await queue.telegram.flush()
    assert.equal(queue.getById(job.id).status, 'saved')
    assert.equal(messages.length, 1)
    assert.match(messages[0].text, /Registrazione parziale salvata sul NAS/)
    assert.match(messages[0].text, /1920×1080 · 50 fps · H\.264/)
    assert.match(messages[0].text, / - parziale\.mp4$/)
  } finally {
    await queue.stop()
    await rm(directory, { recursive: true, force: true })
  }
})
