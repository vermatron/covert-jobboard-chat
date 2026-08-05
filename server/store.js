// MessageStore: the only surface the app touches for chat persistence.
// v1 backend is FileStore (append-only JSONL per session). Swap for a
// SqliteStore later without touching callers.
//
// interface MessageStore {
//   append(sessionId, msg)      -> Promise<msg>   append-only
//   getSession(sessionId)       -> Promise<msg[]>  ordered
//   listSessions(guest?)        -> Promise<meta[]> admin inbox; all if no guest
//   archive(sessionId)          -> Promise<void>   retain, hide from active
//   touch/createSession/...      session metadata helpers
// }

import { promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const SIXTY_MIN = 60 * 60 * 1000
const TWO_DAYS = 2 * 24 * 60 * 60 * 1000 // unread threads stay resumable this long

// Reserved key for admin presence state inside the flat sessionId -> meta
// map. sessionIds are crypto.randomUUID() and never start with '_', so this
// can never collide with a real session. Every session-iterating method
// below MUST go through _sessions()/_sessionIds() rather than
// Object.values(this.meta)/Object.keys(this.meta) directly, or this entry
// would pass the `!m.archived` filter and render as a blank-nickname ghost
// row in the admin's own inbox.
const ADMIN_KEY = '_admin'

export class FileStore {
  constructor(dataDir) {
    this.dir = dataDir
    this.metaPath = path.join(dataDir, 'sessions.json')
    this.meta = null // sessionId -> {sessionId, guest, nickname, createdAt, lastActivityAt, archived}
    // ponytail: single in-process write queue serializes all writes. One Node
    // process, so no cross-process locking needed. Add file locks only if this
    // ever runs multi-process.
    this.queue = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true })
    try {
      this.meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'))
    } catch {
      this.meta = {}
    }
    return this
  }

  _serialize(fn) {
    this.queue = this.queue.then(fn, fn)
    return this.queue
  }

  _saveMeta() {
    return fs.writeFile(this.metaPath, JSON.stringify(this.meta, null, 2))
  }

  // Every entry in `this.meta` except the reserved admin key. All
  // session-iterating code must go through these two, never Object.values/
  // Object.keys(this.meta) directly - see the ADMIN_KEY comment above.
  _sessions() {
    return Object.entries(this.meta)
      .filter(([id]) => id !== ADMIN_KEY)
      .map(([, m]) => m)
  }

  _sessionIds() {
    return Object.keys(this.meta).filter((id) => id !== ADMIN_KEY)
  }

  _file(sessionId) {
    return path.join(this.dir, `${sessionId}.jsonl`)
  }

  async createSession(guest, nickname, now) {
    const sessionId = crypto.randomUUID()
    return this._serialize(async () => {
      // A nickname keeps exactly one active session. Superseding here (rather
      // than in each caller) covers every path that can create a session -
      // explicit "new session", auth with nothing resumable, and admin
      // starting a thread - without duplicating the archive step three times.
      for (const m of this._sessions()) {
        if (m.guest === guest && !m.archived) m.archived = true // retained, just hidden
      }
      this.meta[sessionId] = {
        sessionId, guest, nickname,
        createdAt: now, lastActivityAt: now, guestSeenAt: now, archived: false,
      }
      await this._saveMeta()
      return this.meta[sessionId]
    })
  }

  // Presence (guest auth resume, WS connect) advances the activity clock
  // without a message being sent. No-op on an unknown session, and on an
  // archived one - an archived thread must not come back to life just
  // because someone connects to it.
  touch(sessionId, now) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (!m || m.archived) return
      m.lastActivityAt = now
      await this._saveMeta()
    })
  }

  // Admin's last successful login, recorded under the reserved key so it can
  // never be mistaken for a session (see ADMIN_KEY above). Login time, not
  // last-message time - the user's call, not a max() of the two.
  recordAdminLogin(now) {
    return this._serialize(async () => {
      this.meta[ADMIN_KEY] = { adminLastLoginAt: now }
      await this._saveMeta()
    })
  }

  getAdminLastLoginAt() {
    return this.meta[ADMIN_KEY]?.adminLastLoginAt ?? null
  }

  // A session is resumable if it's within the normal 60-min window, OR it has
  // unread admin messages (an admin message newer than the guest last saw) and
  // is still within 2 days — so unread chats don't vanish after an hour.
  _resumable(m, now) {
    if (m.archived) return false
    if (now - m.lastActivityAt < SIXTY_MIN) return true
    const hasUnread = (m.lastAdminMsgAt ?? 0) > (m.guestSeenAt ?? m.createdAt)
    return hasUnread && now - m.lastAdminMsgAt < TWO_DAYS
  }

  // Newest resumable session for a guest; null otherwise (caller offers a new one).
  activeSessionFor(guest, now) {
    let best = null
    for (const m of this._sessions()) {
      if (m.guest !== guest || !this._resumable(m, now)) continue
      if (!best || m.lastActivityAt > best.lastActivityAt) best = m
    }
    return best
  }

  async append(sessionId, msg, now) {
    const m = this.meta[sessionId]
    if (!m) throw new Error('unknown session')
    const record = {
      id: crypto.randomUUID(),
      sessionId,
      from: msg.from,          // 'guest' | 'admin'
      text: msg.text ?? '',
      attachments: msg.attachments ?? [], // future multimedia refs; empty today
      ts: now,
    }
    return this._serialize(async () => {
      await fs.appendFile(this._file(sessionId), JSON.stringify(record) + '\n')
      m.lastActivityAt = now
      if (msg.from === 'admin') m.lastAdminMsgAt = now // tracks unread-for-guest
      else m.lastGuestMsgAt = now // mirror field: tracks unread-for-admin
      await this._saveMeta()
      return record
    })
  }

  async getSession(sessionId) {
    let raw
    try {
      raw = await fs.readFile(this._file(sessionId), 'utf8')
    } catch {
      return []
    }
    const rows = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l))
    // Fold attachment tombstones: newest attach-archive/attach-restore per
    // attachId wins. Tombstones are control rows, not messages, so drop them
    // from the returned list after applying their effect to the refs.
    const archived = new Map() // attachId -> boolean (true if archived)
    for (const r of rows) {
      if (r.type === 'attach-archive') archived.set(r.attachId, true)
      else if (r.type === 'attach-restore') archived.set(r.attachId, false)
    }
    return rows
      .filter((r) => r.type !== 'attach-archive' && r.type !== 'attach-restore')
      .map((r) => {
        if (!r.attachments?.length) return r
        return {
          ...r,
          attachments: r.attachments.map((a) =>
            archived.has(a.id) ? { ...a, archived: archived.get(a.id) } : a),
        }
      })
  }

  // Append-only tombstones for attachment delete/restore. The blob bytes are
  // never touched; getSession folds these into the refs' `archived` flag.
  archiveAttachment(sessionId, attachId, by, now) {
    return this._serialize(() =>
      fs.appendFile(this._file(sessionId),
        JSON.stringify({ type: 'attach-archive', attachId, by, ts: now }) + '\n'))
  }

  restoreAttachment(sessionId, attachId, now) {
    return this._serialize(() =>
      fs.appendFile(this._file(sessionId),
        JSON.stringify({ type: 'attach-restore', attachId, ts: now }) + '\n'))
  }

  // The CLI restore only knows an attachId. Scan sessions' JSONL for the record
  // that carries an attachment with that ref id, return its sessionId.
  async findSessionByAttachment(attachId) {
    for (const sessionId of this._sessionIds()) {
      const msgs = await this.getSession(sessionId)
      if (msgs.some((m) => m.attachments?.some((a) => a.id === attachId))) return sessionId
    }
    return null
  }

  // Advance the guest's "last seen" marker to now, returning the PREVIOUS value
  // so the caller can draw an unread divider before messages newer than it.
  async markGuestSeen(sessionId, now) {
    const m = this.meta[sessionId]
    if (!m) return now
    const prev = m.guestSeenAt ?? m.createdAt
    return this._serialize(async () => {
      m.guestSeenAt = now
      await this._saveMeta()
      return prev
    })
  }

  // Advance the admin's "seen" marker for one thread to now. Nothing tracked
  // admin-side read state before this; it exists so the briefcase signal can
  // tell "guest sent something" apart from "guest sent something and the
  // admin hasn't opened the thread since".
  markAdminSeen(sessionId, now) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (!m) return
      m.adminSeenAt = now
      await this._saveMeta()
    })
  }

  // Admin inbox: all sessions (optionally one guest's), newest first,
  // archived excluded from active listing.
  listSessions(guest) {
    return this._sessions()
      .filter((m) => !m.archived && (!guest || m.guest === guest))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  async archive(sessionId) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (m) {
        m.archived = true // retained on disk, just hidden from active listings
        await this._saveMeta()
      }
    })
  }

  // Archived sessions, newest first — for the restore CLI.
  listArchived(guest) {
    return this._sessions()
      .filter((m) => m.archived && (!guest || m.guest === guest))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  // Restore an archived session back to active. Returns true if it existed.
  async unarchive(sessionId) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (!m) return false
      m.archived = false
      await this._saveMeta()
      return true
    })
  }

  getMeta(sessionId) {
    return this.meta[sessionId] || null
  }
}

export { SIXTY_MIN }
