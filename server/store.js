// MessageStore: the only surface the app touches for chat persistence.
// v1 backend is FileStore (append-only JSONL per session). Swap for a
// SqliteStore later without touching callers.
//
// interface MessageStore {
//   append(sessionId, msg)      -> Promise<msg>   append-only
//   getSession(sessionId)       -> Promise<msg[]>  ordered
//   listSessions(guest?)        -> Promise<meta[]> admin inbox; all if no guest
//   archive(sessionId)          -> Promise<void>   retain, hide from active
//   unarchive(sessionId)        -> Promise<bool>   put it back, stamped restoredAt
//   listAllFor(guest)           -> meta[]          history panel: live + archived
//   unlockedFor(guest, except)  -> meta[]          restored threads the guest sees
//   sessionSummary(sessionId)   -> Promise<row>    count, span, last-message label
//   replySnapshot(ids, msgId)   -> Promise<quote>  quote, scoped to those sessions
//   sessionContaining(ids, id)  -> Promise<id|null> which of those holds a message
//   touch/createSession/...      session metadata helpers
// }

import { promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { cleanText } from './links.js'

const RESUME_WINDOW = 24 * 60 * 60 * 1000 // idle threads stay resumable this long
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

// How much of the last message a history row carries. Shorter than a reply
// quote: a row is a label, not a read.
const SUMMARY_EXCERPT_MAX = 90

// { [key]: 'audio' | 'video' } when a message's first attachment is a
// recording, else {} - spread into a snapshot or a summary, so a photo row has
// exactly the fields it always had.
function mediaKind(attachments, key = 'mediaKind') {
  const kind = attachments?.[0]?.kind
  return kind === 'audio' || kind === 'video' ? { [key]: kind } : {}
}

// Whether a timestamp counts as NEW activity on a session.
//
// A thread the admin restored from the history panel arrives carrying old
// timestamps, and two derivations read those timestamps to decide whether
// something is new. Both would misfire on a restore: the cover site's signal
// icons would light for every visitor because the admin read something, and the
// two-day unread window would hand the guest back a conversation she had already
// finished. Neither is allowed to be a consequence of looking.
//
// So a restored thread starts silent, and speaks up only once someone sends a
// message in it after the restore - which writes fresh timestamps and clears
// this guard on its own. No expiry and no cleanup step, same as isCuratedActive.
export function countsAsNew(m, ts) {
  return !!ts && (!m.restoredAt || ts > m.restoredAt)
}

// How much of a thread a client is handed at a time. WINDOW is both the opening
// slice and each "load earlier" page; WINDOW_MAX bounds how far the opening slice
// may stretch to reach the guest's first unread message.
export const WINDOW = 40
export const WINDOW_MAX = 200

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
      //
      // A thread the admin restored by hand is exempt. Without the exemption the
      // guest's next ordinary sign-in would silently re-archive whatever the
      // admin had just gone looking for, so an automatic rule would be quietly
      // overturning a deliberate one. Same principle as touch() refusing to
      // revive an archived thread: connecting is not a decision, restoring is.
      for (const m of this._sessions()) {
        if (m.guest === guest && !m.archived && !m.restoredAt) m.archived = true // retained, just hidden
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

  // A session is resumable if it's within the normal 1-day window, OR it has
  // unread admin messages (an admin message newer than the guest last saw) and
  // is still within 2 days — so unread chats don't vanish after a day.
  _resumable(m, now) {
    if (m.archived) return false
    // Restore does not touch this window: undo an accidental archive inside the
    // window and the thread is handed straight back, which is what undo means.
    if (now - m.lastActivityAt < RESUME_WINDOW) return true
    // It does gate the fallback, via countsAsNew - see the comment there.
    const lastAdmin = m.lastAdminMsgAt ?? 0
    const hasUnread = countsAsNew(m, lastAdmin) && lastAdmin > (m.guestSeenAt ?? m.createdAt)
    return hasUnread && now - lastAdmin < TWO_DAYS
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

  // `quiet` appends the line and moves no clock: not lastActivityAt, not the
  // last-message times. For the one write that arrives without a passcode (the
  // cover tap in index.js), which must not be able to keep a thread alive or
  // raise an unread signal.
  async append(sessionId, msg, now, { quiet = false } = {}) {
    const m = this.meta[sessionId]
    if (!m) throw new Error('unknown session')
    const record = {
      id: crypto.randomUUID(),
      sessionId,
      from: msg.from,          // 'guest' | 'admin'
      // Instagram share links are cleaned of the sharer's identifier before
      // they reach the disk, so it never lands in a transcript or a backup.
      // The UI cleans again on display because older history is still raw.
      text: cleanText(msg.text ?? ''),
      attachments: msg.attachments ?? [], // future multimedia refs; empty today
      replyTo: msg.replyTo ?? null, // quote snapshot from replySnapshot(), or null
      ts: now,
    }
    // Where it came from, when that is not the chat itself. Only the server
    // sets this (the socket handlers never pass it), and it is the one honest
    // thing about a message nobody typed a passcode to send - see "Cover taps"
    // in index.js. Absent on every ordinary message, so old rows read the same.
    if (msg.via) record.via = msg.via
    return this._serialize(async () => {
      await fs.appendFile(this._file(sessionId), JSON.stringify(record) + '\n')
      if (quiet) return record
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

  // The newest slice of a thread, for the payload a client opens with. A thread
  // with a hundred photos in it used to arrive whole, and every bubble asked for
  // its image at once; the window is what keeps opening a thread cheap however
  // long it gets. Older pages come from getOlder() on request.
  //
  // `seenAt` (the guest's previous "last seen") stretches the window back to the
  // first unread admin message, so the unread divider is always on the page the
  // guest lands on - a divider that lives in a page they never loaded would say
  // nothing. The stretch is capped so one very stale thread cannot undo the
  // whole point.
  async getWindow(sessionId, { seenAt } = {}) {
    const all = await this.getSession(sessionId)
    let start = Math.max(0, all.length - WINDOW)
    if (seenAt != null) {
      const firstUnread = all.findIndex((m) => m.from === 'admin' && m.ts > seenAt)
      if (firstUnread >= 0 && firstUnread < start) {
        start = Math.max(firstUnread, all.length - WINDOW_MAX)
      }
    }
    return { messages: all.slice(start), hasMore: start > 0 }
  }

  // One page further back than `before`: the WINDOW messages preceding it, or,
  // with `until`, everything from `until` up to (not including) `before` - which
  // is how a quote tap reaches a message that is not loaded yet, in one round
  // trip instead of paging blind. An unknown `before` is an empty page with
  // nothing more behind it; an unknown or out-of-order `until` is an empty page
  // that still reports honestly whether older messages exist.
  async getOlder(sessionId, before, until) {
    const all = await this.getSession(sessionId)
    // No `before` means from the newest message: the first page of a thread
    // the client has not opened yet.
    const end = before == null ? all.length : all.findIndex((m) => m.id === before)
    if (end < 0) return { messages: [], hasMore: false }
    let start
    if (until) {
      start = all.findIndex((m) => m.id === until)
      if (start < 0 || start >= end) return { messages: [], hasMore: end > 0 }
    } else {
      start = Math.max(0, end - WINDOW)
    }
    return { messages: all.slice(start, end), hasMore: start > 0 }
  }

  // One message, folded exactly as getSession folds it (reactions, archived
  // attachments). This is what a reaction or a removal pushes now, instead of
  // the whole thread again: a client that has paged back keeps its pages, and
  // nobody re-downloads a transcript to learn that one emoji changed.
  // The first of these sessions holding a message, or null. Same scoping rule
  // as replySnapshot: the caller decides which sessions are in reach.
  async sessionContaining(sessionIds, messageId) {
    if (!messageId) return null
    for (const sessionId of sessionIds) {
      if ((await this.getSession(sessionId)).some((m) => m.id === messageId)) return sessionId
    }
    return null
  }
  async getMessage(sessionId, messageId) {
    return (await this.getSession(sessionId)).find((m) => m.id === messageId) || null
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
  // The lookup is scoped to a LIST of sessions the caller has already decided the
  // sender is allowed to quote from, walked in order, first hit wins. A reply can
  // never quote a thread outside that list - by construction, not by a check.
  //
  // For the admin that list is the one thread being replied in. For a guest it is
  // her live session plus the threads unlocked to her, built on the server from
  // her token, so the widening cannot be pointed at anyone else's conversation.
  // The reply itself still lands in her live session; only the quote reaches back.
  //
  // ponytail: reads and folds a whole session file per candidate, exactly like
  // reactToMessage. Threads are small, the list is short, and the write queue
  // serializes it; revisit only if transcripts ever get long.
  async replySnapshot(sessionIds, messageId) {
    if (!messageId) return null
    for (const sessionId of sessionIds) {
      const target = (await this.getSession(sessionId)).find((m) => m.id === messageId)
      if (!target) continue
      // Cleaned BEFORE the cut: a record written before ingest cleaning may
      // still hold a raw link, and truncating first could leave half an
      // identifier that no later pass recognises as part of a URL.
      const text = cleanText(String(target.text ?? '')).replace(/\s+/g, ' ').trim()
      return {
        id: target.id,
        from: target.from,
        excerpt: text.slice(0, REPLY_EXCERPT_MAX),
        // Lets the UI say "Photo" for an attachment-only message instead of
        // rendering an empty quote block.
        media: !!target.attachments?.length,
        // 'audio' | 'video' for a recording, so the quote can say which.
        // Absent on a photo, and on every record written before recordings.
        ...mediaKind(target.attachments),
      }
    }
    return null // unknown id: caller still sends, just without a quote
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
  //
  // No-ops on an archived session, mirroring touch(). Reading an archived thread
  // from the history panel is how you decide whether to restore it, and a list
  // where looking at a row has side effects is a list nobody can use safely.
  markAdminSeen(sessionId, now) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (!m || m.archived) return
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
        // Dropping the restore stamp returns the thread to ordinary rules. If it
        // is restored again later it re-earns the exemption from superseding;
        // leaving the stamp on would make an archived thread carry an exemption
        // it is not currently using, which is state waiting to surprise someone.
        delete m.restoredAt
        await this._saveMeta()
      }
    })
  }

  // Every session for one nickname, live and archived together, newest first.
  // listSessions and listArchived each hide half the picture; the history panel
  // is the one caller that wants both, so it gets its own reader rather than two
  // calls the client would have to merge and re-sort.
  listAllFor(guest) {
    return this._sessions()
      .filter((m) => m.guest === guest)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  // The threads the admin has handed back to one guest: restored by hand and not
  // archived since. Oldest first, because the guest reads them above today's
  // messages in one scroll and a timeline runs forwards.
  //
  // No new stored field. `restoredAt && !archived` is already exactly "the admin
  // went looking for this thread and has not put it away again", so Restore is
  // the unlock and Archive is the lock, and both already refresh every listing.
  //
  // `exceptSessionId` is her live session. It is un-archived and it may well be
  // restored - a restored thread the admin then speaks in becomes resumable by
  // the ordinary rule - but it is the thread she is already in, so it must not
  // also arrive as history above itself.
  unlockedFor(guest, exceptSessionId) {
    return this._sessions()
      .filter((m) => m.guest === guest && m.restoredAt && !m.archived && m.sessionId !== exceptSessionId)
      .sort((a, b) => a.lastActivityAt - b.lastActivityAt)
  }

  // One history row: how big the thread is, when it ran, and the last thing said
  // in it. The panel identifies threads by these rather than by sessionId, which
  // labels a row for the machine and tells the person deciding which
  // conversation they meant nothing at all.
  //
  // Reads the transcript, so it runs per nickname when the panel opens and never
  // on a hot path. A missing or empty file is a zero-count row rather than a
  // failure: a session can exist in meta with nothing appended to it yet, which
  // is exactly what admin "+ New" leaves behind if nobody types.
  async sessionSummary(sessionId) {
    const messages = await this.getSession(sessionId)
    const last = messages[messages.length - 1]
    return {
      count: messages.length,
      firstTs: messages[0]?.ts ?? null,
      lastTs: last?.ts ?? null,
      lastFrom: last?.from ?? null,
      lastText: cleanText(last?.text ?? '').slice(0, SUMMARY_EXCERPT_MAX),
      // Lets a row say "Photo" instead of rendering an empty excerpt, same as
      // replySnapshot's media flag.
      lastMedia: !!last?.attachments?.length,
      ...mediaKind(last?.attachments, 'lastMediaKind'),
    }
  }

  // Archived sessions, newest first — for the restore CLI.
  listArchived(guest) {
    return this._sessions()
      .filter((m) => m.archived && (!guest || m.guest === guest))
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  // Restore an archived session back to active. Returns true if it existed.
  //
  // The stamp is the whole mechanism behind restore, not bookkeeping: it exempts
  // the thread from being superseded by the guest's next new session, and it
  // marks everything already in the thread as old (see countsAsNew). One field,
  // both behaviours derived from it, nothing to migrate on existing data - an
  // absent stamp means "never restored", which is true of every session today.
  async unarchive(sessionId, now = Date.now()) {
    return this._serialize(async () => {
      const m = this.meta[sessionId]
      if (!m) return false
      m.archived = false
      m.restoredAt = now
      await this._saveMeta()
      return true
    })
  }

  getMeta(sessionId) {
    return this.meta[sessionId] || null
  }
}

export { RESUME_WINDOW }
