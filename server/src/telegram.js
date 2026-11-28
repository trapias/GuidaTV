const POLL_MS = 15000
const RETRY_MS = 60000
const time = new Intl.DateTimeFormat('it-IT', {
  timeZone: 'Europe/Rome', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit',
})

export function telegramConfig({ token = '', chatId = '', threadId = '' } = {}) {
  token = token.trim()
  chatId = chatId.trim()
  threadId = String(threadId).trim()
  if (!/^\d+:[\w-]+$/.test(token) || !/^(?:-?[1-9]\d*|@[\w]+)$/.test(chatId)) return null
  const thread = Number(threadId)
  if (threadId && (!/^\d+$/.test(threadId) || !Number.isSafeInteger(thread) || thread <= 0)) return null
  return { token, chatId, thread }
}

export class TelegramNotifications {
  constructor(db, { token, chatId, thread, fetchImpl = fetch, now = Date.now, log = console, signal }) {
    this.db = db
    this.fetch = fetchImpl
    this.now = now
    this.log = log
    this.signal = signal
    this.url = `https://api.telegram.org/bot${token}/sendMessage`
    this.destination = { chat_id: chatId, ...(thread && { message_thread_id: thread }) }
    this.retryAt = 0
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS telegram_outbox (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, sendAfter INTEGER NOT NULL, sentAt INTEGER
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
    this.enqueue(`saved:${row.id}`, 'saved', `GuidaTV · ${status}\n${row.title}\n${row.channelName}\nDestinazione ${destination} · ${filename}`)
  }

  syncReviews(reviews) {
    const ids = new Set(reviews.map(review => review.id))
    const drop = this.db.prepare('DELETE FROM telegram_outbox WHERE id = ?')
    for (const { id } of this.db.prepare("SELECT id FROM telegram_outbox WHERE kind = 'review' AND sentAt IS NULL").all()) {
      if (!ids.has(id)) drop.run(id)
    }
    for (const { id, title, year, channelName, start } of reviews) {
      const film = year ? `${title} (${year})` : title
      this.enqueue(id, 'review', `GuidaTV · Film da confermare\n${film}\n${channelName} · ${time.format(start)}\nApri Registrazioni → Film da registrare per confermare.`)
    }
  }

  start(reviews) {
    this.timer = setInterval(() => {
      try {
        this.syncReviews(reviews())
        this.flush()
      } catch { this.log.warn('Telegram: impossibile aggiornare le notifiche') }
    }, POLL_MS)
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
      const timeout = AbortSignal.timeout(8000)
      const response = await this.fetch(this.url, {
        method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
        signal: this.signal ? AbortSignal.any([this.signal, timeout]) : timeout,
        body: JSON.stringify({ ...this.destination, text: Array.from(text).slice(0, 4000).join('') }),
      })
      const body = await response.json()
      if (response.ok && body.ok === true) {
        this.db.prepare("UPDATE telegram_outbox SET sentAt = ?, text = '' WHERE id = ?").run(this.now(), id)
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

  stop() {
    clearInterval(this.timer)
    return this.pending
  }
}
