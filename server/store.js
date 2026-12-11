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
import { questionOfTheDay } from './questions.js'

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

// Full-screen effects a message may carry. An allowlist, not a pattern: the
// value comes straight off the wire and is stored on the record, so anything
// the client invents is dropped rather than kept for some future reader to
// trip over.
export const EFFECTS = new Set(['confetti', 'hearts'])

// --- widgets -----------------------------------------------------------------
// A widget message is an ordinary record whose body is a small shared thing
// instead of words. Its creation fields live on the record; everything that
// happens to it afterwards is a `widget-event` control row, folded on read the
// way reactions are. So the transcript stays append-only and a widget's state
// is always a pure function of what is on disk.

const COUNTDOWN_TITLE_MAX = 80
const QUESTION_MAX = 200
const ANSWER_MAX = 500
const COUNTDOWN_HORIZON = 5 * 365.25 * 24 * 60 * 60 * 1000 // "at most 5 years ahead"
const WIDGET_LABELS = { countdown: 'Countdown', question: 'Question', ttt: 'Game' }
const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6],
]

const isRole = (r) => r === 'guest' || r === 'admin'
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

// What a widget request from a client becomes on the record, or null when any
// part of it is wrong. Nothing is repaired or truncated: a request that is
// only partly valid is refused whole, so a modified client cannot get a
// half-understood widget into the transcript. Only the fields named here are
// copied, so nothing else the client sent can ride along.
export function cleanWidget(raw, now) {
  if (!isObject(raw)) return null
  if (raw.kind === 'countdown') {
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (!title || title.length > COUNTDOWN_TITLE_MAX) return null
    const at = raw.at
    if (typeof at !== 'number' || !Number.isFinite(at)) return null
    if (at <= now || at > now + COUNTDOWN_HORIZON) return null
    return { kind: 'countdown', title, at }
  }
  if (raw.kind === 'question') {
    // No `q` at all asks for today's question. A `q` that is present has to be
    // a real custom question: an empty one is a mistake, not a request for the
    // daily one, so it is refused rather than quietly swapped.
    if (raw.q === undefined) return { kind: 'question', ...questionOfTheDay(now) }
    const q = typeof raw.q === 'string' ? raw.q.trim() : ''
    if (!q || q.length > QUESTION_MAX) return null
    return { kind: 'question', q }
  }
  if (raw.kind === 'ttt') return { kind: 'ttt' }
  return null
}

// The state of a widget with no events applied, from its record. Null for a
// widget that is not one we know (a future kind, a damaged row), in which case
// the message is delivered as a plain empty bubble without a widget rather
// than failing the transcript.
function initialWidget(r) {
  const w = r?.widget
  if (!isObject(w)) return null
  if (w.kind === 'countdown') {
    if (typeof w.title !== 'string' || typeof w.at !== 'number' || !Number.isFinite(w.at)) return null
    return { kind: 'countdown', title: w.title, at: w.at }
  }
  if (w.kind === 'question') {
    if (typeof w.q !== 'string' || !w.q) return null
    return {
      kind: 'question', q: w.q, ...(typeof w.day === 'string' ? { day: w.day } : {}),
      answers: {},
    }
  }
  if (w.kind === 'ttt') {
    if (!isRole(r.from)) return null // X is whoever sent it
    return { kind: 'ttt', board: Array(9).fill(null), x: r.from, next: r.from, winner: null, line: null }
  }
  return null
}

// One action applied to a widget: { state, action } with the action as it
// should be stored, or null when it is not allowed (out of turn, cell taken,
// game over, answer already given, wrong shape for this kind of widget). The
// same function decides at write time and replays at read time, so an event
// that was valid when written is valid when folded and a bad row on disk is
// simply skipped.
function stepWidget(state, actor, action) {
  if (!state || !isRole(actor) || !isObject(action)) return null
  if (state.kind === 'question') {
    if (typeof action.answer !== 'string') return null
    const answer = action.answer.trim()
    if (!answer || answer.length > ANSWER_MAX) return null
    if (state.answers[actor] !== undefined) return null // an answer is final
    return { state: { ...state, answers: { ...state.answers, [actor]: answer } }, action: { answer } }
  }
  if (state.kind === 'ttt') {
    const cell = action.cell
    if (!Number.isInteger(cell) || cell < 0 || cell > 8) return null
    if (state.winner || state.next !== actor || state.board[cell] !== null) return null
    const board = state.board.slice()
    board[cell] = actor
    const line = LINES.find(([a, b, c]) => board[a] && board[a] === board[b] && board[a] === board[c]) ?? null
    const winner = line ? actor : board.every(Boolean) ? 'draw' : null
    const next = winner ? null : actor === 'guest' ? 'admin' : 'guest'
    return { state: { ...state, board, next, winner, line }, action: { cell } }
  }
  return null // a countdown takes no actions
}

// The widget of a message as it stands once its events are replayed. RAW: for
// a question this includes both answers, so it is for the store's own
// decisions and for maskFor, and must never be sent as it is.
function foldWidget(r, events) {
  let state = initialWidget(r)
  if (!state) return null
  for (const ev of events || []) {
    const step = stepWidget(state, ev?.actor, ev?.action)
    if (step) state = step.state
  }
  return state
}

// What one viewer may see of a message. For everything but a question this is
// the message itself. A question answer is hidden from the other side until
// both have answered, and this is the only function that decides it: every
// path that sends a message to a socket goes through here with the role of the
// socket it is going to.
//
// The role is part of the question, not an afterthought, so a call without one
// (or with anything unrecognised) is treated as the stingiest viewer there is,
// someone who sees no answer at all until both are in. Forgetting to pass a
// role can therefore only ever hide something. The result is built field by
// field instead of spread from the folded widget, so the raw answers cannot
// travel along by accident.
export function maskFor(msg, role) {
  const w = msg?.widget
  if (!w || w.kind !== 'question') return msg
  const a = isObject(w.answers) ? w.answers : {}
  const done = { guest: typeof a.guest === 'string', admin: typeof a.admin === 'string' }
  const revealed = done.guest && done.admin
  const answers = revealed ? { guest: a.guest, admin: a.admin }
    : isRole(role) && done[role] ? { [role]: a[role] } : {}
  return {
    ...msg,
    widget: {
      kind: 'question', q: w.q, ...(w.day ? { day: w.day } : {}),
      answered: done, answers, ...(revealed ? { revealed: true } : {}),
    },
  }
}

// Words for a message that has none of its own, for a reply quote and an inbox
// row. Null for anything that is not a widget.
function widgetLabel(msg) {
  return msg?.widget ? WIDGET_LABELS[msg.widget.kind] ?? null : null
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
    const m = this._meta(sessionId)
    if (!m) throw new Error('unknown session')
    const record = this._record(sessionId, msg, now)
    return this._serialize(() => this._write(sessionId, m, record, msg.from, now, quiet))
  }

  // Own lookup for sessions named by a client. `this.meta[id]` would answer
  // for '__proto__' and friends, and the callers below write to what they find.
  _meta(sessionId) {
    return typeof sessionId === 'string' && Object.hasOwn(this.meta, sessionId) && sessionId !== ADMIN_KEY
      ? this.meta[sessionId] : null
  }

  _record(sessionId, msg, now) {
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
    // A full-screen effect, only from the allowlist; anything else is dropped
    // and the message goes out plain. Absent on every ordinary message.
    if (EFFECTS.has(msg.effect)) record.effect = msg.effect
    // Already cleaned by cleanWidget() in createWidget(); the socket handlers
    // never hand a client's widget to append() directly.
    if (msg.widget) record.widget = msg.widget
    return record
  }

  // The write and the clocks, run inside the serialized section.
  async _write(sessionId, m, record, from, now, quiet) {
    await fs.appendFile(this._file(sessionId), JSON.stringify(record) + '\n')
    if (quiet) return record
    m.lastActivityAt = now
    if (from === 'admin') m.lastAdminMsgAt = now // tracks unread-for-guest
    else m.lastGuestMsgAt = now // mirror field: tracks unread-for-admin
    await this._saveMeta()
    return record
  }

  // Create a widget message from what a client asked for. Validation, the
  // once-a-day rule for the daily question and the append all happen inside
  // one serialized section, for the same reason reactToMessage decides inside
  // it: two requests arriving together must not both see "no question today
  // yet". Returns the message as folded (raw - pass it through maskFor for
  // whoever it goes to), or null when nothing was written: bad widget, unknown
  // or archived thread, or today's question already asked here.
  createWidget(sessionId, from, rawWidget, now) {
    if (!isRole(from)) return Promise.resolve(null)
    return this._serialize(async () => {
      const m = this._meta(sessionId)
      if (!m || m.archived) return null
      const widget = cleanWidget(rawWidget, now)
      if (!widget) return null
      if (widget.kind === 'question' && widget.day) {
        const rows = await this._fold(sessionId)
        if (rows.some((r) => r.widget?.kind === 'question' && r.widget.day === widget.day)) return null
      }
      const record = this._record(sessionId, { from, text: '', widget }, now)
      await this._write(sessionId, m, record, from, now, false)
      return { ...record, widget: initialWidget(record) }
    })
  }

  // One action on a widget: an answer, a move. Whether it is allowed is decided
  // here, against the fold as it stands inside the serialized section - so turn
  // order and "an answer is final" cannot be raced by two sockets acting at
  // once. What reaches the disk is the normalised action, not the client's
  // object. Counts as activity from `actor` exactly like a message would
  // (that is what lets "your move" raise the other side's unread signal).
  // True if it was applied.
  widgetAction(sessionId, messageId, actor, action, now) {
    if (!isRole(actor) || typeof messageId !== 'string') return Promise.resolve(false)
    return this._serialize(async () => {
      const m = this._meta(sessionId)
      if (!m || m.archived) return false
      const msg = (await this._fold(sessionId)).find((r) => r.id === messageId)
      const step = stepWidget(msg?.widget, actor, action)
      if (!step) return false
      await fs.appendFile(this._file(sessionId),
        JSON.stringify({ type: 'widget-event', messageId, actor, action: step.action, ts: now }) + '\n')
      m.lastActivityAt = now
      if (actor === 'admin') m.lastAdminMsgAt = now
      else m.lastGuestMsgAt = now
      await this._saveMeta()
      return true
    })
  }

  // The transcript as every outgoing path should ask for it: folded, with each
  // question masked for `role`. Without a role it is the neutral view - no
  // answer shown until both sides are in - which is also what internal readers
  // (summaries, quotes, lookups) get, since none of them need an answer.
  async getSession(sessionId, role) {
    return (await this._fold(sessionId)).map((m) => maskFor(m, role))
  }

  // The folded transcript with widget answers still in it. Private: only the
  // store's own decisions read this, and nothing from it may be sent as is.
  async _fold(sessionId) {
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
    // Widget actions, in order, per message. Whether each one counts is decided
    // when a widget is folded (stepWidget), so a malformed or out-of-turn row
    // here costs that row and nothing else.
    const events = new Map() // messageId -> widget-event rows
    for (const r of rows) {
      if (!r || typeof r !== 'object') continue // a line of valid JSON that is not a record
      if (r.type === 'widget-event') {
        if (typeof r.messageId !== 'string') continue
        if (!events.has(r.messageId)) events.set(r.messageId, [])
        events.get(r.messageId).push(r)
      } else if (r.type === 'attach-archive') archived.set(r.attachId, true)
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
      .filter((r) => r && r.id && r.type !== 'attach-archive' && r.type !== 'attach-restore'
        && r.type !== 'react' && r.type !== 'widget-event')
      .map((row) => {
        let r = row
        if ('widget' in r) {
          // Replace the stored creation fields with the folded state, or drop
          // a widget we cannot read. Never spread the stored one: whatever
          // else a row carries is not ours to pass on.
          const { widget: stored, ...rest } = r
          const widget = foldWidget(r, events.get(r.id))
          r = widget ? { ...rest, widget } : rest
        }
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
  async getWindow(sessionId, { seenAt, role } = {}) {
    const all = await this.getSession(sessionId, role)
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
  async getOlder(sessionId, before, until, role) {
    const all = await this.getSession(sessionId, role)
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
  async getMessage(sessionId, messageId, role) {
    return (await this.getSession(sessionId, role)).find((m) => m.id === messageId) || null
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
      // A widget has no words, so it is quoted by what it is, in the same slot
      // a photo's "Photo" would fill. Never its contents: a question's answers
      // are not the quote's to carry (getSession here is the neutral view).
      const text = widgetLabel(target)
        ?? cleanText(String(target.text ?? '')).replace(/\s+/g, ' ').trim()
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
    const m = this._meta(sessionId)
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
  //
  // Returns the marker as it was BEFORE this call (0 if the thread was never
  // opened), the way markGuestSeen does, so the open that advances it can still
  // tell the client where "new" started.
  markAdminSeen(sessionId, now) {
    return this._serialize(async () => {
      const m = this._meta(sessionId)
      if (!m) return 0
      const prev = m.adminSeenAt ?? 0
      if (m.archived) return prev
      m.adminSeenAt = now
      await this._saveMeta()
      return prev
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
      lastText: widgetLabel(last) ?? cleanText(last?.text ?? '').slice(0, SUMMARY_EXCERPT_MAX),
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
