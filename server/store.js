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

// The fixed six reactions. A private 1:1 chat between friends, so the set
// leans everyday and universal rather than expressive: a like, a love, a
// laugh, a surprise, a sad, and a thanks/ack nod. Exported so tests (and any
// future UI code) reference this set instead of hardcoding a second copy.
export const REACTIONS = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏'])

// How much of a quoted message a reply carries. Bounded HERE, at write time,
// rather than by the UI: the snapshot is denormalised onto every reply record,
// so an unbounded excerpt would copy a wall of text into the transcript forever
// and every future read would pay for it.
export const REPLY_EXCERPT_MAX = 140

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
      replyTo: msg.replyTo ?? null, // quote snapshot from replySnapshot(), or null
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
    // Drop rows that don't parse instead of throwing away the whole transcript.
    // Fail-safe: communication is the priority, so one corrupt line costs that
    // line and nothing else.
    const rows = []
    for (const line of raw.split('\n')) {
      if (!line) continue
      try { rows.push(JSON.parse(line)) } catch { /* unreadable row, skip it */ }
    }
    // Fold attachment tombstones: newest attach-archive/attach-restore per
    // attachId wins. Tombstones are control rows, not messages, so drop them
    // from the returned list after applying their effect to the refs.
    const archived = new Map() // attachId -> boolean (true if archived)
    // Fold reactions the same way: newest 'react' record per (messageId,
    // actor) wins. A malformed record (missing fields, bad emoji, unknown
    // actor) is skipped outright - it must never throw or touch a message.
    // Orphaned records (messageId not present) simply never match anything
    // below, since we only apply reactions while mapping known message ids.
    const reactions = new Map() // messageId -> Map(actor -> emoji|null)
    for (const r of rows) {
      if (r.type === 'attach-archive') archived.set(r.attachId, true)
      else if (r.type === 'attach-restore') archived.set(r.attachId, false)
      else if (r.type === 'react') {
        if (!r.messageId || (r.actor !== 'guest' && r.actor !== 'admin')) continue
        if (r.emoji !== null && !REACTIONS.has(r.emoji)) continue // bad emoji, ignore
        if (!reactions.has(r.messageId)) reactions.set(r.messageId, new Map())
        reactions.get(r.messageId).set(r.actor, r.emoji) // newest wins (rows are in order)
      }
    }
    return rows
      // A message row has an id; anything else is either a known control row or
      // junk. Requiring the id (rather than blacklisting control types) means a
      // future control type, or a truncated write, can't leak in as a phantom
      // blank message.
      .filter((r) => r && r.id && r.type !== 'attach-archive' && r.type !== 'attach-restore' && r.type !== 'react')
      .map((r) => {
        const byActor = reactions.get(r.id)
        const withReactions = byActor
          ? { ...r, reactions: Object.fromEntries([...byActor].filter(([, e]) => e !== null)) }
          : r
        if (!r.attachments?.length) return withReactions
        return {
          ...withReactions,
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

  // Append-only reaction control record, same pattern as the attachment
  // tombstones above. The toggle/replace decision is made here (inside the
  // serialized write, reading the current fold before appending) rather than
  // trusted from the client - mirrors how createSession decides superseding
  // itself instead of leaning on the caller. Returns the emoji that ends up
  // applied (null if this click toggled the actor's reaction off), or null
  // without writing anything if the emoji is outside the fixed six.
  //
  // Deliberately does NOT touch this.meta: a reaction is not presence and
  // must not bump lastActivityAt/lastGuestMsgAt/lastAdminMsgAt or affect the
  // unread signals or session resumability (see design.md fail-safe posture).
  reactToMessage(sessionId, messageId, actor, emoji, now) {
    if (!REACTIONS.has(emoji)) return Promise.resolve(null) // reject: not one of the six
    if (actor !== 'guest' && actor !== 'admin') return Promise.resolve(null)
    return this._serialize(async () => {
      const messages = await this.getSession(sessionId)
      const msg = messages.find((m) => m.id === messageId)
      if (!msg) return null // nothing to react to; don't bother writing a dead record
      const prev = msg.reactions?.[actor] ?? null
      const next = prev === emoji ? null : emoji // same emoji again -> toggle off
      await fs.appendFile(this._file(sessionId),
        JSON.stringify({ type: 'react', messageId, actor, emoji: next, ts: now }) + '\n')
      return next
    })
  }

  // Build the quote a reply carries: { id, from, excerpt, media } for the
  // message being answered, or null when there is nothing to quote.
  //
  // Two deliberate properties:
  //
  //  - The snapshot is built HERE, from the stored record, and never taken from
  //    the sender's payload. Same reflex as resolveGifRef in index.js: the
  //    client names a thing by id, the server decides what that thing is. A
  //    client-supplied quote would let a modified client put words in the other
  //    person's mouth inside markup that looks system-rendered.
  //  - It is denormalised onto the reply's own record rather than resolved at
  //    read time. getSession folds tombstones, so a quoted image-only message
  //    can fold to a record with nothing left to quote; a quote that renders
  //    blank is worse than one that keeps saying what was actually quoted.
  //
  // The lookup is scoped to ONE session, so a reply can never quote another
  // thread - by construction, not by a check. Callers must pass the sessionId
  // they are appending to (for a guest, the one bound to their token).
  //
  // ponytail: reads and folds the whole session file per reply, exactly like
  // reactToMessage. Threads are small and the write queue serializes it; revisit
  // only if transcripts ever get long.
  async replySnapshot(sessionId, messageId) {
    if (!messageId) return null
    const target = (await this.getSession(sessionId)).find((m) => m.id === messageId)
    if (!target) return null // unknown id: caller still sends, just without a quote
    const text = String(target.text ?? '').replace(/\s+/g, ' ').trim()
    return {
      id: target.id,
      from: target.from,
      excerpt: text.slice(0, REPLY_EXCERPT_MAX),
      // Lets the UI say "Photo" for an attachment-only message instead of
      // rendering an empty quote block.
      media: !!target.attachments?.length,
    }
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

  // Whether the admin has switched the curated gif set on for this thread.
  // Admin-only to set; a guest socket asking for it is dropped at the WS layer.
  //
  // The field lives on session meta rather than in client state or a global
  // flag, which is what makes "active only for this thread" true without an
  // expiry timer or any cleanup code: createSession already archives a
  // nickname's previous session, so a nickname has exactly one live thread, and
  // "New session" or archiving ends the activation by ending the thread.
  //
  // Deliberately does NOT touch lastActivityAt / lastAdminMsgAt /
  // lastGuestMsgAt - same posture as reactToMessage. Switching a shelf on is
  // not a message and not presence: it must not keep a stale thread resumable
  // and must not flip the green cover-site icons.
  setCuratedActive(sessionId, active) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (!m || m.archived) return false // never revive an archived thread
      m.curatedActive = !!active
      await this._saveMeta()
      return true
    })
  }

  // Read side. Archived is treated as inactive by derivation rather than by
  // clearing the field on archive - the same way _resumable derives rather than
  // mutating - so there is still no cleanup step anywhere.
  isCuratedActive(sessionId) {
    const m = this.meta[sessionId]
    return !!m && !m.archived && !!m.curatedActive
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
