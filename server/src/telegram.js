import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const POLL_MS = 15000
const RETRY_MS = 60000
const time = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
})

export function telegramConfig({ token = '', chatId = '', threadId = '', replyUserId = '' } = {}) {
  token = token.trim()
  chatId = chatId.trim()
  threadId = String(threadId).trim()
  if (!/^\d+:[\w-]+$/.test(token) || !/^(?:-?[1-9]\d*|@[\w]+)$/.test(chatId)) return null
  const thread = Number(threadId)
  if (threadId && (!/^\d+$/.test(threadId) || !Number.isSafeInteger(thread) || thread <= 0)) return null
  const userId = String(replyUserId).trim()
  const interactive = /^[1-9]\d*$/.test(userId) && /^-?[1-9]\d*$/.test(chatId)
  return { token, chatId, thread, ...(interactive && { replyUserId: userId }) }
}

export class TelegramNotifications {
  constructor(db, { token, chatId, thread, replyUserId, fetchImpl = fetch, now = Date.now, log = console, signal }) {
    this.db = db
    this.fetch = fetchImpl
    this.now = now
    this.log = log
    this.abort = new AbortController()
    this.signal = signal ? AbortSignal.any([signal, this.abort.signal]) : this.abort.signal
    this.url = `https://api.telegram.org/bot${token}/`
    this.destination = { chat_id: chatId, ...(thread && { message_thread_id: thread }) }
    this.replyUserId = replyUserId
    this.retryAt = 0
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_outbox (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, sendAfter INTEGER NOT NULL, sentAt INTEGER
      );
      CREATE TABLE IF NOT EXISTS telegram_actions (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, messageId INTEGER, answered INTEGER NOT NULL DEFAULT 0
      );
    `)
  }

  enqueue(id, kind, text) {
    this.db.prepare('INSERT OR IGNORE INTO telegram_outbox (id, kind, text, sendAfter) VALUES (?, ?, ?, ?)')
      .run(id, kind, text, this.now())
  }

  saved(row, filename) {
    const status = row.partial ? 'Registrazione parziale salvata sul NAS' : 'Registrazione salvata sul NAS'
    const destination = row.archiveTarget === 'movie' ? 'Film' : 'TV'
    this.enqueue(`saved:${row.id}`, 'saved', [
      `GuidaTV · ${status}`, row.title, row.channelName, row.videoQuality, `Destinazione ${destination} · ${filename}`,
    ].filter(Boolean).join('\n'))
  }

  syncReviews(reviews) {
    const ids = new Set(reviews.map(review => review.id))
    const drop = this.db.prepare('DELETE FROM telegram_outbox WHERE id = ?')
    for (const { id } of this.db.prepare("SELECT id FROM telegram_outbox WHERE kind = 'review' AND sentAt IS NULL").all()) {
      if (!ids.has(id)) drop.run(id)
    }
    for (const { id, kind, title, year, channelName, start, action, conflictTitles = [] } of reviews) {
      const film = year ? `${title} (${year})` : title
      const guide = kind === 'guide'
      const text = [
        guide ? 'GuidaTV · Nuovo orario da confermare' : 'GuidaTV · Film da confermare',
        film, `${channelName} · ${time.format(start)}`,
        guide && action && `Prenotazione attuale · ${time.format(action.originalStart)}`,
        conflictTitles.length && `Sovrapposizione con: ${conflictTitles.join(', ')}. Spostare la prenotazione può far superare il limite di catture.`,
        !this.replyUserId && (guide ? 'Apri Registrazioni per confermare il nuovo orario.' : 'Apri Registrazioni → Film da registrare per confermare.'),
      ].filter(Boolean).join('\n')
      this.enqueue(id, 'review', text)
      if (this.replyUserId && action) this.prepareAction(id, action, text)
    }
  }

  prepareAction(id, action, text) {
    const payload = JSON.stringify(action)
    const previous = this.db.prepare('SELECT payload FROM telegram_actions WHERE id = ?').get(id)
    if (previous?.payload === payload) return
    this.db.prepare(`
      INSERT INTO telegram_actions (id, code, payload) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET code = excluded.code, payload = excluded.payload, messageId = NULL, answered = 0
    `).run(id, randomBytes(5).toString('hex'), payload)
    this.db.prepare('UPDATE telegram_outbox SET text = ?, sentAt = NULL, sendAfter = ? WHERE id = ?')
      .run(text, this.now(), id)
  }

  start(reviews, answer) {
    this.timer = setInterval(() => {
      try {
        this.syncReviews(reviews())
        this.flush()
      } catch { this.log.warn('Telegram: impossibile aggiornare le notifiche') }
    }, POLL_MS)
    if (this.replyUserId) this.incoming = this.receive(answer)
  }

  flush() {
    if (this.pending || this.signal?.aborted || this.now() < this.retryAt) return this.pending
    const row = this.db.prepare(`
      SELECT id, text FROM telegram_outbox WHERE sentAt IS NULL AND sendAfter <= ? ORDER BY sendAfter, rowid LIMIT 1
    `).get(this.now())
    if (!row) return
    this.pending = this.deliver(row).catch(() => this.log.warn('Telegram: impossibile aggiornare la coda'))
      .finally(() => { this.pending = null })
    return this.pending
  }

  async deliver({ id, text }) {
    let retry = RETRY_MS
    try {
      const action = this.replyUserId && this.db.prepare('SELECT code, payload FROM telegram_actions WHERE id = ?').get(id)
      const choice = action && JSON.parse(action.payload)
      const replies = action ? {
        reply_markup: { inline_keyboard: [[
          { text: choice.conflicts?.length ? 'Sposta comunque' : 'Conferma', callback_data: `gtv:y:${action.code}` },
          { text: choice.kind === 'guide' ? 'Mantieni orario' : 'Salta', callback_data: `gtv:n:${action.code}` },
        ]] },
      } : {}
      const suffix = action ? '\nPuoi anche rispondere a questo messaggio con «sì» o «no».' : ''
      const body = await this.call('sendMessage', {
        ...this.destination, ...replies, text: Array.from(text).slice(0, 3900).join('') + suffix,
      })
      if (body.ok === true) {
        if (action && Number.isSafeInteger(body.result?.message_id)) {
          this.db.prepare('UPDATE telegram_actions SET messageId = ? WHERE id = ? AND code = ?').run(body.result.message_id, id, action.code)
        }
        this.db.prepare(`UPDATE telegram_outbox SET sentAt = ?, text = '' WHERE id = ?
          AND (? IS NULL OR EXISTS (SELECT 1 FROM telegram_actions WHERE id = ? AND code = ?))`)
          .run(this.now(), id, action?.code ?? null, id, action?.code ?? null)
        return
      }
      const seconds = body.parameters?.retry_after
      if (Number.isSafeInteger(seconds) && seconds > 0) retry = Math.max(retry, seconds * 1000)
    } catch {
      // L’URL della richiesta contiene il token. Il log usa solo messaggi locali.
    }
    if (this.signal?.aborted) return
    this.retryAt = this.now() + retry
    this.db.prepare('UPDATE telegram_outbox SET sendAfter = ? WHERE id = ?').run(this.retryAt, id)
    this.log.warn('Telegram: invio non riuscito, riprovo dalla coda')
  }

  async call(method, data, timeoutMs = 8000) {
    const timeout = AbortSignal.timeout(timeoutMs)
    const response = await this.fetch(this.url + method, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
      signal: this.signal ? AbortSignal.any([this.signal, timeout]) : timeout,
      body: JSON.stringify(data),
    })
    return response.json()
  }

  async handleUpdate(update, answer) {
    const callback = update.callback_query
    const message = callback?.message || update.message
    const actor = callback?.from || message?.from
    const inline = /^gtv:([yn]):([a-f0-9]{10})$/.exec(callback?.data || '')
    const reply = /^(s[iì]|no)[!.]?$/i.exec(message?.text?.trim() || '')
    if (!inline && (!reply || callback || !message?.reply_to_message?.message_id)) return
    if (String(message?.chat?.id) !== this.destination.chat_id || String(actor?.id) !== this.replyUserId ||
        (this.destination.message_thread_id && message.message_thread_id !== this.destination.message_thread_id)) {
      if (inline) await this.call('answerCallbackQuery', { callback_query_id: callback.id, text: 'Azione riservata.' }).catch(() => {})
      return
    }
    const selected = inline
      ? this.db.prepare('SELECT * FROM telegram_actions WHERE code = ?').get(inline[2])
      : this.db.prepare('SELECT * FROM telegram_actions WHERE messageId = ?').get(message.reply_to_message.message_id)
    let text = 'Proposta scaduta o già gestita.'
    if (selected && !selected.answered) {
      const accepted = inline ? inline[1] === 'y' : reply[1].toLowerCase() !== 'no'
      text = answer(JSON.parse(selected.payload), accepted)
      this.db.prepare('UPDATE telegram_actions SET answered = 1 WHERE id = ?').run(selected.id)
    }
    await Promise.allSettled([
      inline && this.call('answerCallbackQuery', { callback_query_id: callback.id, text }),
      this.call('sendMessage', { ...this.destination, text }),
    ])
  }

  async receive(answer) {
    let offset
    while (!this.signal?.aborted) {
      try {
        const body = await this.call('getUpdates', { offset, timeout: 20, allowed_updates: ['message', 'callback_query'] }, 25000)
        if (!body.ok || !Array.isArray(body.result)) throw new Error('Aggiornamenti Telegram non disponibili')
        for (const update of body.result) {
          await this.handleUpdate(update, answer)
          offset = update.update_id + 1
        }
      } catch {
        if (this.signal?.aborted) break
        this.log.warn('Telegram: risposte non disponibili, nuovo tentativo in un minuto')
        await delay(RETRY_MS, undefined, { signal: this.signal }).catch(() => {})
      }
    }
  }

  stop() {
    clearInterval(this.timer)
    this.abort.abort()
    return Promise.allSettled([this.pending, this.incoming])
  }
}
