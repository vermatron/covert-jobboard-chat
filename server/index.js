// Covert job-board chat — Node service.
// Serves the built job board (cover) over plain HTTP, hides a chat behind a
// token-gated WebSocket that 404s to anyone without a valid auth token.

import http from 'node:http'
import path from 'node:path'
import crypto from 'node:crypto'
import { promises as fs, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { FileStore, REACTIONS, countsAsNew, maskFor } from './store.js'
import { BlobStore, TooLarge, BadType, kindOf } from './blobs.js'
import { GifCatalogue, GENERAL, CURATED } from './gifs.js'
import { LampStore, lampFromWire, toWire } from './lamps.js'
import {
  computeCode, adminPassword, RateLimiter, TokenStore,
} from './auth.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = process.env.PORT || 8080
const UI_DIR = path.join(__dirname, '..', 'secret-keeper-ui', 'dist')
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')

// The one guest the unread signals watch for. Server-side only - never sent
// to the browser. Compared case-insensitively against the lowercased `guest`
// field the store already keys sessions by.
const SIGNAL_DISPLAY = (process.env.SIGNAL_NICKNAME || 'friend').trim()
const SIGNAL_NICKNAME = SIGNAL_DISPLAY.toLowerCase()

const store = await new FileStore(DATA_DIR).init()
const blobs = await new BlobStore(DATA_DIR).init()
const catalogue = await new GifCatalogue(DATA_DIR).init()
const lamps = await new LampStore(DATA_DIR).init()
const tokens = new TokenStore()
const limiter = new RateLimiter({ max: 5, windowMs: 60_000 })

// The lamps are the one unauthenticated endpoint in the whole service, so they get
// their own budget rather than sharing the passcode limiter. Looser, because a
// limit that trips on honest use would be worse than no lamps at all: flipping
// a dot a few times while deciding is normal, brute-forcing a 1-bit value with
// two possible keys is not a threat, and the cost of abuse is a long log file.
const lampLimiter = new RateLimiter({ max: 30, windowMs: 60_000 })

// Cover taps (see the /api/prefs handler): an unauthenticated write that ends
// up in a thread, so it is budgeted far tighter than the lamps. Two limits,
// because the per-client key is an IP the client can lie about behind a proxy
// header: one per client, and one ceiling for everybody together that no
// amount of lying gets around. The ceiling is what bounds how much anyone can
// ever add to the transcript - at most this many fixed lines an hour.
const tapLimiter = new RateLimiter({ max: 4, windowMs: 60_000 })
const tapCeiling = new RateLimiter({ max: 20, windowMs: 60 * 60_000 })
// Cover voice notes: far smaller than the chat's own recordings may be, and
// counted across everyone, because all it takes to send one is the day code.
// Ten minutes of voice at the recorder's bitrate is about 5 MB.
const VOICE_NOTE_MAX_BYTES = 25 * 1024 * 1024
const voiceCeiling = new RateLimiter({ max: 30, windowMs: 60 * 60_000 })

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}

// Who a rate limit is counted against. x-forwarded-for is believed only when
// the connection itself comes from this machine, which is where a reverse
// proxy or tunnel in front of the service sits. From anywhere else the header
// is the caller's own claim, and a caller who can pick their key per request
// has no limit at all - on the passcode as much as on anything.
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const clientKey = (req) => {
  const peer = req.socket.remoteAddress || 'unknown'
  const fwd = LOOPBACK.has(peer) ? req.headers['x-forwarded-for'] : null
  return (fwd || peer).split(',')[0].trim().slice(0, 64)
}

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// A 404 that looks identical whether the feature is absent or auth failed.
const notFound = (res) => { res.writeHead(404); res.end('Not found') }

// Turns down an upload that is still arriving. The answer is sent first and
// the rest of the body is read and thrown away for a moment, because a client
// that is cut off mid-send reports a broken connection and never reads the
// status it was given. Then the connection goes.
function refuseUpload(req, res, status, why) {
  if (res.destroyed || res.headersSent) return
  res.writeHead(status, { connection: 'close' })
  res.end(why)
  req.resume()
  setTimeout(() => req.destroy(), 3000).unref()
}

function bearer(req) {
  const h = req.headers['authorization'] || ''
  return h.startsWith('Bearer ') ? h.slice(7) : null
}

// Always a plain object, whatever was sent. `null`, an array or a bare string
// are all valid JSON, and every caller destructures the result - a body of
// `null` used to throw there and take the whole process down, tokens and all.
// Capped as well: these are small JSON bodies (uploads do not come through
// here), and two of the routes that call this answer anonymous requests.
const BODY_MAX = 64 * 1024
async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > BODY_MAX) return {}
    chunks.push(c)
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch { return {} }
}

// --- WebSocket hub: star topology, admin is the hub -------------------------
const wss = new WebSocketServer({ noServer: true })
const adminSockets = new Set()               // every open admin connection
const guestSockets = new Map()               // sessionId -> Set<ws>

function sendTo(set, obj) {
  const data = JSON.stringify(obj)
  for (const ws of set || []) if (ws.readyState === ws.OPEN) ws.send(data)
}

// One frame per audience for anything that can carry a question widget. A
// question's answers are hidden from the other side until both are in, so the
// guest sockets and the admin sockets must never be handed the same object:
// `build(role)` makes the frame for one role and each set gets its own. Every
// message-carrying frame (message, update) goes out through here.
function sendViews(sessionId, build) {
  sendTo(guestSockets.get(sessionId), build('guest'))
  sendTo(adminSockets, build('admin'))
}

// What a socket's handler is allowed to do with a frame that will not parse or
// is not an object: nothing. `null`, a number and an array are all valid JSON,
// and the handlers read fields off the result.
function parseFrame(raw) {
  try {
    const m = JSON.parse(raw)
    return m && typeof m === 'object' && !Array.isArray(m) ? m : null
  } catch { return null }
}

// A handler that throws answers like a frame nobody understood. The handlers
// are async, so a throw would otherwise be an unhandled rejection - which ends
// the process, and the tokens live in memory.
const guarded = (fn) => (raw) => fn(raw).catch((e) => console.error('socket frame failed:', e.message))

function bindGuest(ws, sessionId) {
  if (!guestSockets.has(sessionId)) guestSockets.set(sessionId, new Set())
  guestSockets.get(sessionId).add(ws)
  ws.on('close', () => guestSockets.get(sessionId)?.delete(ws))
}

// --- "seen" at delivery time, not at attach time ----------------------------
// The seen markers used to advance only when someone ATTACHED to a thread
// (guest socket connect, admin clicking a thread). So a message delivered to
// someone already sitting in the conversation raised a signal that nothing
// then lowered: both people read it live, and the icon stayed green until one
// of them detached and came back. Hence "it works fine if one is offline" -
// that's the only case where arrival and being-seen coincided.
//
// A message delivered to a socket that is open AND looking at this thread has
// been seen. These two predicates are what "looking at it" means here; the
// 15-second away clock is what makes an open socket a fair proxy for presence
// (an idle or blurred client is disconnected, not sitting there unread).
function guestIsLive(sessionId) {
  for (const ws of guestSockets.get(sessionId) || []) if (ws.readyState === ws.OPEN) return true
  return false
}

// Admin sockets are global (the admin is the hub for every thread), so being
// connected is not enough - the admin must have THIS thread open. Tracked per
// socket, set when they open a thread.
function adminIsWatching(sessionId) {
  for (const ws of adminSockets) {
    if (ws.readyState === ws.OPEN && ws.openSessionId === sessionId) return true
  }
  return false
}

// --- gif catalogue: scoping, contribution, send-by-reference ----------------
// The sets a caller is entitled to see. The admin owns both shelves and always
// sees both. A guest sees `curated` only while the admin has switched it on for
// their own thread - and "their own thread" always means the session bound to
// their token, never anything in the payload.
function setsFor(role, sessionId) {
  if (role === 'admin') return [GENERAL, CURATED]
  return store.isCuratedActive(sessionId) ? [GENERAL, CURATED] : [GENERAL]
}

// Group the flat catalogue into the payload the picker renders as tabs. A set
// the caller is not entitled to is ABSENT from the payload rather than present
// and empty: the picker draws one tab per key it receives, so there is no seam
// hinting at a shelf you were not given. Same reflex as 404ing a wrong passcode.
async function gifPayload(sets) {
  const out = { type: 'gifs' }
  for (const s of sets) out[s] = []
  for (const e of await catalogue.list({ sets })) {
    out[e.set].push({
      gifId: e.gifId, blobId: e.blobId, mime: e.mime, size: e.size, name: e.name, set: e.set,
    })
  }
  return out
}

// Push a freshly scoped catalogue to everyone who might have a picker open on
// this thread. The guest payload has to be built per thread (their visible sets
// depend on their own activation state); the admin's never varies.
async function pushGifs(sessionId) {
  const guests = guestSockets.get(sessionId)
  if (guests?.size) sendTo(guests, await gifPayload(setsFor('guest', sessionId)))
  if (adminSockets.size) sendTo(adminSockets, await gifPayload(setsFor('admin')))
}

// Resolve { type:'send', gifId } into an attachment ref. This is the only place
// set scoping can be enforced on WRITE: a curated gifId is refused in a thread
// the admin never activated, so read-side scoping alone can't be walked around
// by a modified client that kept a gifId from somewhere else.
//
// The ref is built here rather than trusted from the client - a fresh per-send
// id, with everything else read from the catalogue.
async function resolveGifRef(gifId, sessionId) {
  const e = await catalogue.get(gifId) // null for unknown or retired
  if (!e) return null
  if (e.set === CURATED && !store.isCuratedActive(sessionId)) return null
  return {
    id: crypto.randomUUID(), // per-send ref id, distinct from the shared blobId
    kind: 'image',
    mime: e.mime,
    name: e.name || 'gif',
    size: e.size,
    blobId: e.blobId,
  }
}

// Crowd-sourcing: a gif someone sends joins the catalogue so it can be reused.
// Three deliberate restrictions:
//
//  - Only `image/gif`. A photo is not catalogue material: the catalogue is
//    global, so filing every png someone sent would put personal photos in
//    another guest's picker. A shared gif is the leak this feature accepts;
//    a shared photo is not.
//  - mime and size come from the blob on disk, not the client's ref, so a
//    forged ref can't write bogus catalogue metadata - and a blobId with no
//    bytes behind it is not catalogued at all.
//  - the set is decided here, not by the sender: a guest's contribution always
//    lands in `general` because guests never write curated.
async function contribute(attachments, by, set, now) {
  let created = false
  for (const a of attachments || []) {
    if (!a?.blobId) continue
    const found = await blobs.read(a.blobId)
    if (!found || found.mime !== 'image/gif') continue
    const entry = await catalogue.add({
      blobId: a.blobId, set, by, mime: found.mime, size: found.size, name: a.name, now,
    })
    if (entry.created) created = true // already catalogued -> no second gif-add
  }
  return created
}

// --- what a thread looks like on the wire ------------------------------------
// Every outbound message passes through withDims, so a bubble can reserve its
// image's box before a byte of it arrives. Without that, the thread scrolls to
// the bottom, then each image that lands above pushes the bottom off screen.
// The dims are looked up at send time rather than stored on the ref: refs are
// append-only history, and the thousands already written have none. A blob the
// store has no dims for just goes out as it always did.
async function withDims(msg) {
  if (!msg?.attachments?.length) return msg
  const attachments = await Promise.all(msg.attachments.map(async (a) => {
    const d = a?.blobId ? await blobs.dims?.(a.blobId) : null
    return d ? { ...a, w: d.w, h: d.h } : a
  }))
  return { ...msg, attachments }
}
const allWithDims = (msgs) => Promise.all(msgs.map(withDims))

// The one place a `history` payload is built. It carries the newest window of
// the thread, not the thread (see store.getWindow), plus `hasMore` so the client
// knows to offer older pages.
//
// The guest's copy also carries the thread state that rides on history rather
// than having a type of its own: their previous seen marker (which also
// stretches the window to the first unread message), the admin's last login,
// the curated flag, and `past`. `past` has to ride EVERY history she is sent - a
// react or a curated toggle that quietly left it off would make her unlocked
// conversations blink out of the scroll for no reason she could see.
//
// `seenAt` can be overridden because the connect path has a better answer than
// meta does - the marker as it was BEFORE that connect advanced it, which is what
// the unread divider is drawn from.
async function historyPayload(sessionId, { role, seenAt } = {}) {
  const guest = role === 'guest'
  const meta = store.getMeta(sessionId)
  // Each side's own marker. The admin's is only reported (the effects it
  // serves need to know what is new); it does not stretch the window, so what
  // the guest gets is exactly what it was.
  seenAt = seenAt ?? (guest ? meta?.guestSeenAt : meta?.adminSeenAt) ?? 0
  const { messages, hasMore } = await store.getWindow(sessionId, guest ? { seenAt, role } : { role })
  const out = { type: 'history', sessionId, messages: await allWithDims(messages), hasMore }
  out.seenAt = seenAt
  if (guest) {
    out.adminLastLoginAt = store.getAdminLastLoginAt()
    out.past = await pastSegments(meta?.guest, sessionId)
  } else {
    // So the client can swap the composer for a note. It could infer this from
    // the thread's absence in the inbox, but inferring a read-only state from a
    // missing row is the kind of thing that breaks quietly.
    out.archived = !!meta?.archived
  }
  out.curatedActive = store.isCuratedActive(sessionId)
  return out
}

// One segment per thread unlocked to this guest, oldest first. Headers only:
// enough to draw the day divider and a "load" control, and no messages. The
// guest pages a segment in with `{ type: 'older', sessionId }` when she asks
// for it. This payload rides every history she is sent, so carrying the
// threads themselves would re-ship every conversation ever handed back (and
// pull every photo in them) on each react and each curated toggle.
async function pastSegments(guest, sessionId) {
  const past = []
  for (const m of store.unlockedFor(guest, sessionId)) {
    const { count, firstTs, lastTs } = await store.sessionSummary(m.sessionId)
    if (!count) continue // a divider with nothing under it says nothing
    past.push({ sessionId: m.sessionId, firstTs, lastTs, count })
  }
  return past
}

// A page further back, for `{ type: 'older' }`. The sessionId is the caller's to
// get right: the guest handler passes the one bound to its token and never
// reads the payload's.
async function olderPayload(sessionId, before, until, role) {
  const { messages, hasMore } = await store.getOlder(sessionId, before, until, role)
  return { type: 'older', sessionId, messages: await allWithDims(messages), hasMore }
}

// After a reaction or a removal, push the one message that changed. Both sides
// replace it by id, so nothing they have paged back through is thrown away.
//
// The message is read once per audience, because what a question shows depends
// on who is looking (see maskFor).
async function pushUpdate(sessionId, messageId) {
  const views = {}
  for (const role of ['guest', 'admin']) {
    const message = await store.getMessage(sessionId, messageId, role)
    if (!message) return
    views[role] = { type: 'update', sessionId, message: await withDims(message) }
  }
  sendViews(sessionId, (role) => views[role])
}

// A widget message just created, to both sides, each with its own view.
async function sendWidgetMessage(sessionId, rec) {
  const message = await withDims(rec)
  sendViews(sessionId, (role) => ({ type: 'message', message: maskFor(message, role) }))
}

// The message carrying an attachment, by attachment id - all a removal knows.
async function messageIdForAttachment(sessionId, attachId) {
  const msgs = await store.getSession(sessionId)
  return msgs.find((m) => m.attachments?.some((a) => a.id === attachId))?.id
}

// One history row per session for a nickname, live and archived together, for
// the admin's history panel. Each row carries a summary, which means reading the
// transcript - so this runs when the panel opens, scoped to one person, and
// never on a hot path.
async function historyRows(guest) {
  const rows = []
  for (const m of store.listAllFor(guest)) {
    rows.push({
      sessionId: m.sessionId, // the handle for open/restore/archive; never rendered
      nickname: m.nickname,
      archived: !!m.archived,
      restored: !!m.restoredAt,
      createdAt: m.createdAt,
      lastActivityAt: m.lastActivityAt,
      ...(await store.sessionSummary(m.sessionId)),
    })
  }
  return rows
}

// Re-send history to every live thread one nickname has open, because what
// changed is which OTHER threads she can see. Unlocking and re-locking are both
// admin gestures on a session she is not sitting in, so the socket that needs the
// news belongs to a different session id than the one that changed.
//
// Waiting for her next sign-in is the wrong moment for a conversation just handed
// to her - and worse for one just taken away.
async function pushUnlockedHistory(guest) {
  if (!guest) return
  for (const live of store.listSessions(guest)) {
    const sockets = guestSockets.get(live.sessionId)
    if (sockets?.size) sendTo(sockets, await historyPayload(live.sessionId, { role: 'guest' }))
  }
}

// The sessions a guest's reply is allowed to quote from: her live thread first,
// then the threads unlocked to her. Built here from the session bound to her
// token, never from the payload, so widening the quote lookup cannot be pointed
// at anyone else's conversation. The reply itself still lands in her live thread.
function quotableFor(sessionId) {
  const guest = store.getMeta(sessionId)?.guest
  return [sessionId, ...store.unlockedFor(guest, sessionId).map((m) => m.sessionId)]
}

// Admin message types that write, and are therefore refused on an archived
// thread. The history panel opens an archived thread to be read - 'open' and
// 'history-list' are reads and are not in here. 'archive' is a write but must
// stay allowed, or archiving an already-archived row would fail instead of being
// the no-op it is.
const ARCHIVED_REFUSES = new Set(['send', 'react', 'archive-attachment', 'curated', 'widget'])

// --- Cover taps: a fixed line, sent from the job board ----------------------
// Two of the cover site's filter chips answer a double tap by dropping one
// fixed line into the designated guest's thread: one chip speaks for her, the
// other for the admin. It is a lamp that leaves a line behind - same reach
// (anyone on the cover site, no passcode), same reason (the moment before you
// would bother signing in).
//
// That makes it the only path from an anonymous request to a transcript, so
// everything about it is pinned down here and nothing is taken from the wire:
//
//  - The text is one of a short list kept here, picked by the server. The
//    request carries a one-letter key and `true`; there is no field a caller
//    could put words in.
//  - The thread is the designated guest's (SIGNAL_NICKNAME), found here. No
//    session id or nickname is accepted, and none is ever sent back.
//  - It never creates a thread, and only reaches one she could resume right
//    now. With none, the tap is dropped.
//  - It moves no clock. The line is appended and nothing else: not the
//    activity time, not the last-message times, not a seen marker. So a tap
//    cannot keep a thread resumable past its day, cannot bring a quiet one
//    back, and cannot light an unread icon on the cover site - which would
//    otherwise tell any stranger, by tapping and reloading, that she has a
//    thread and whether someone is sitting in it.
//  - The record is stamped `via: 'cover'` and both chats print that under the
//    bubble. `from` on such a row means "the chip on her side" or "the chip on
//    his side", never "proved who they were" - and saying so in the transcript
//    is what keeps every OTHER message's `from` meaning exactly what it did.
//  - The answer is the lamp state, sent before the write is attempted, so it
//    is identical in content and in timing whether the line was written,
//    dropped for want of a thread, or refused by a limiter.
//
// What it costs: anyone who finds the gesture can add this one line, marked as
// what it is, a few times an hour. They cannot choose the words, read
// anything, learn anything, or pass as someone who signed in. The price of
// that is paid by the two of you: a tap raises no icon, so it is found the
// next time the chat is open (or at once, if it already is).
// A handful of ways to say it, one picked at random per tap, so the thread does
// not fill with the same line. Still nothing the caller can choose or steer:
// the list is here (or in TAP_TEXT, variants separated by `|`) and the pick is
// the server's.
const TAP_TEXTS = (process.env.TAP_TEXT || [
  'I love you',
  'Love you',
  'I love you so much',
  'Thinking of you. I love you',
  'Just so you know, I love you',
  'Love you, always',
  'Miss you. Love you',
].join('|')).split('|').map((t) => t.trim().slice(0, 500)).filter(Boolean)
const tapText = () => TAP_TEXTS[crypto.randomInt(TAP_TEXTS.length)] ?? 'I love you'
// Wire key -> whose side it speaks for. A Map for the same reason as
// WIRE_TO_LAMP in lamps.js: the key comes straight off the wire.
const TAPS = new Map([['f', 'guest'], ['g', 'admin']])

// Append to the designated guest's thread from outside a socket, and tell
// everyone who is looking. Shared by the cover tap and the cover note.
async function deliverToDesignated(meta, msg, now, { quiet = false } = {}) {
  const { sessionId } = meta
  const rec = await store.append(sessionId, msg, now, { quiet })
  if (!quiet) {
    // Seen-at-delivery, same rule as a typed message in either direction.
    if (msg.from === 'admin') {
      if (guestIsLive(sessionId)) await store.markGuestSeen(sessionId, now)
    } else if (adminIsWatching(sessionId)) {
      await store.markAdminSeen(sessionId, now)
    }
  }
  const out = { type: 'message', message: rec }
  sendTo(guestSockets.get(sessionId), out)
  sendTo(adminSockets, out)
  if (!quiet) sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() })
}

async function deliverTap(from, now) {
  const meta = store.activeSessionFor(SIGNAL_NICKNAME, now)
  if (!meta) return
  await deliverToDesignated(meta, { from, text: tapText(), via: 'cover' }, now, { quiet: true })
}

// --- Cover notes: one typed message, sent without opening the chat ----------
// A small box on the cover site (three taps on the footer's brand name) sends
// one message into the designated guest's thread and shows nothing back. Unlike
// a tap the words are the sender's own, so unlike a tap it is NOT anonymous:
// it rides the two auth routes and needs exactly what signing in needs - the
// day code to speak for her, the admin password to speak for the admin.
//
// So it grants nothing new. Anyone holding the day code could already sign in
// under her name and type this; anyone holding the admin password could already
// open her thread. That is also why the record carries no `via` mark - it was
// proved the same way every other message in the thread was.
//
//  - Same routes, same limiter, same 404 as a failed sign-in. A wrong code
//    here spends the same five-a-minute budget, so the box is not a second
//    door to guess the code through.
//  - No token is issued and nothing is read: the answer is an empty object.
//  - The thread is hers, chosen here; the request names nobody.
//  - Text, trimmed and capped, or one voice note (below). No pictures, no
//    video, no quote, no gif id.
//
// A voice note is the same thing with sound for words. The body of the request
// is the recording itself, so the code cannot ride in it: it comes in the
// Authorization header, which is the one header a reverse proxy's access log
// leaves out. It is checked BEFORE a byte of the body is read - nobody
// without the code gets to write to the disk - and a wrong one spends the
// same sign-in budget and gets the same 404. Audio only: a type that is not an
// allowlisted audio type is a 404 too.
const NOTE_MAX = 4000

// null when there is nothing to send, so the caller 404s.
function noteText(text) {
  const t = typeof text === 'string' ? text.trim().slice(0, NOTE_MAX) : ''
  return t || null
}

// The allowlisted audio type of a request whose body is a recording, or null.
function voiceType(req) {
  const mime = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase()
  return kindOf(mime) === 'audio' && blobs.isAllowed(mime) ? mime : null
}

// Stores the recording and delivers it as a note. The caller has already
// checked the code, so from here on a failure is said plainly - the 404 that
// hides the feature is for callers who have not proved anything.
// `onStored` runs once the recording is safely on disk (the admin's login is
// recorded there, not on an upload that never arrived).
async function deliverVoice(req, res, from, mime, onStored) {
  const fail = (status, why) => refuseUpload(req, res, status, why)
  if (Number(req.headers['content-length']) > VOICE_NOTE_MAX_BYTES) return fail(413, 'Too large')
  if (!voiceCeiling.allow('all')) return fail(429, 'Too many')
  let meta
  try {
    meta = await blobs.write(req, {
      mime, name: 'note', duration: req.headers['x-duration'], maxBytes: VOICE_NOTE_MAX_BYTES,
    })
  } catch (e) {
    if (e instanceof TooLarge) return fail(413, 'Too large')
    console.error('voice note failed:', e.message)
    return fail(500, 'Failed')
  }
  await onStored?.()
  await deliverNote(from, { attachments: [meta] }, Date.now())
  return json(res, 200, {})
}

async function deliverNote(from, body, now) {
  // Proved, so it may open a thread where a tap may not - the same thing a
  // guest sign-in or the admin's "new chat" would have done.
  // Her resumable thread, or failing that the newest one still in the inbox,
  // or failing that a new one.
  const meta = store.activeSessionFor(SIGNAL_NICKNAME, now)
    ?? store.listSessions(SIGNAL_NICKNAME)[0]
    ?? await store.createSession(SIGNAL_NICKNAME, SIGNAL_DISPLAY, now)
  await deliverToDesignated(meta, { from, ...body }, now)
}

wss.on('connection', (ws, req, auth) => {
  if (auth.role === 'admin') {
    adminSockets.add(ws)
    ws.on('close', () => adminSockets.delete(ws))
    ws.on('message', guarded(async (raw) => {
      const m = parseFrame(raw)
      if (!m) return
      // Reading an archived thread must not be able to turn into writing one.
      // Guarded here rather than only in the UI because the client is not the
      // thing being trusted, and because a write would bump lastActivityAt on a
      // thread that is hidden from every listing.
      if (ARCHIVED_REFUSES.has(m.type) && store.getMeta(m.sessionId)?.archived) return
      if (m.type === 'inbox') {
        ws.send(JSON.stringify({ type: 'inbox', sessions: store.listSessions() }))
      } else if (m.type === 'open') {
        ws.openSessionId = m.sessionId // this socket is now watching this thread
        // The marker as it was before this open is what the effects need, so it
        // is taken from the call that advances it (a no-op if archived).
        const seenAt = await store.markAdminSeen(m.sessionId, Date.now())
        ws.send(JSON.stringify(await historyPayload(m.sessionId, { role: 'admin', seenAt })))
      } else if (m.type === 'older') {
        // The admin is the hub, so it names the thread. Read-only: paging back
        // advances no seen marker and touches no clock, which is also why it is
        // allowed on an archived thread opened from the history panel.
        ws.send(JSON.stringify(await olderPayload(m.sessionId, m.before, m.until, 'admin')))
      } else if (m.type === 'gifs') {
        ws.send(JSON.stringify(await gifPayload(setsFor('admin'))))
      } else if (m.type === 'curated') {
        // Admin-only, by construction: this branch is inside the admin handler,
        // and the guest handler has no 'curated' case at all.
        if (!await store.setCuratedActive(m.sessionId, m.active)) return
        await pushGifs(m.sessionId) // the guest's curated tab appears/disappears live
        // Ride the flag out on the payloads that already exist rather than
        // inventing an outbound type: the guest reads it off `history`, and the
        // admin's inbox rows carry it because it lives on session meta.
        sendTo(guestSockets.get(m.sessionId), await historyPayload(m.sessionId, { role: 'guest' }))
        sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() })
      } else if (m.type === 'send' && m.widget !== undefined) {
        // A widget request is its own thing: text, attachments, gifId, effect
        // and replyToId are ignored, and anything wrong with it writes nothing.
        const now = Date.now()
        const rec = await store.createWidget(m.sessionId, 'admin', m.widget, now)
        if (!rec) return
        if (guestIsLive(m.sessionId)) await store.markGuestSeen(m.sessionId, now)
        await sendWidgetMessage(m.sessionId, rec)
      } else if (m.type === 'widget') {
        // The admin names the thread; the action is decided inside the store.
        const now = Date.now()
        if (!await store.widgetAction(m.sessionId, m.messageId, 'admin', m.action, now)) return
        if (guestIsLive(m.sessionId)) await store.markGuestSeen(m.sessionId, now)
        await pushUpdate(m.sessionId, m.messageId)
      } else if (m.type === 'send') {
        // A gifId is resolved server-side; anything unknown, retired, or
        // curated-without-activation is dropped without appending a record.
        let attachments = m.attachments
        if (m.gifId) {
          const ref = await resolveGifRef(m.gifId, m.sessionId)
          if (!ref) return
          attachments = [ref]
        }
        // A quote is built from the stored message, never from the payload. An
        // unresolvable id drops the QUOTE, not the message - losing what someone
        // typed because the message they answered went away is the worse
        // failure (same posture as getSession skipping one corrupt line).
        const replyTo = await store.replySnapshot([m.sessionId], m.replyToId)
        const rec = await store.append(m.sessionId, { from: 'admin', text: m.text, attachments, replyTo, effect: m.effect }, Date.now())
        // A guest sitting in the thread reads this the moment it lands, so the
        // search icon must not claim it is waiting for them.
        if (guestIsLive(m.sessionId)) await store.markGuestSeen(m.sessionId, Date.now())
        const out = { type: 'message', message: await withDims(rec) }
        sendTo(guestSockets.get(m.sessionId), out)
        sendTo(adminSockets, out) // sync other admin tabs
        // Fresh upload: file it under the tab the admin sent it from.
        if (!m.gifId) {
          const set = m.set === CURATED ? CURATED : GENERAL
          if (await contribute(attachments, 'admin', set, Date.now())) await pushGifs(m.sessionId)
        }
      } else if (m.type === 'archive-attachment') {
        // Either side can archive any attachment they see. Append a tombstone,
        // then push the one message that carried it so both sides re-render it
        // as "removed" without reloading the thread.
        await store.archiveAttachment(m.sessionId, m.attachId, 'admin', Date.now())
        const id = await messageIdForAttachment(m.sessionId, m.attachId)
        if (id) await pushUpdate(m.sessionId, id)
      } else if (m.type === 'react') {
        // Admin sends an explicit sessionId (it's the hub for every thread).
        // Reject anything outside the fixed six before touching the store.
        if (!REACTIONS.has(m.emoji)) return
        await store.reactToMessage(m.sessionId, m.messageId, 'admin', m.emoji, Date.now())
        await pushUpdate(m.sessionId, m.messageId)
      } else if (m.type === 'new') {
        // Admin starts a chat with a not-yet-present user by nickname. When that
        // person later auths with the same name, they resume this thread.
        const nick = String(m.nickname || '').trim()
        if (nick) {
          const guest = nick.toLowerCase()
          const existing = store.activeSessionFor(guest, Date.now())
          const sess = existing || await store.createSession(guest, nick, Date.now())
          ws.send(JSON.stringify({ type: 'inbox', sessions: store.listSessions() }))
          ws.send(JSON.stringify(await historyPayload(sess.sessionId, { role: 'admin' })))
        }
      } else if (m.type === 'history-list') {
        // Scoped to the person whose thread is open. The guest is derived from
        // the sessionId rather than taken from the client, so the panel can only
        // be pointed at someone the admin is already looking at, and no nickname
        // string has to travel for a lookup.
        const guest = store.getMeta(m.sessionId)?.guest
        if (!guest) return
        ws.send(JSON.stringify({ type: 'history-list', guest, rows: await historyRows(guest) }))
      } else if (m.type === 'restore') {
        // Restoring is also how a thread gets shared: a restored, un-archived
        // thread is one the guest can read (see store.unlockedFor), so this is the
        // one admin action that deliberately shows up on the other person's
        // screen. The panel row says so before you press it.
        //
        // The stamp countsAsNew reads is written here (see store.js), so sharing
        // an old thread still lights nothing on the cover site.
        if (!await store.unarchive(m.sessionId, Date.now())) return
        const guest = store.getMeta(m.sessionId)?.guest
        sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() })
        if (guest) ws.send(JSON.stringify({ type: 'history-list', guest, rows: await historyRows(guest) }))
        await pushUnlockedHistory(guest) // it appears in her scroll now, not on next sign-in
      } else if (m.type === 'archive') {
        const guest = store.getMeta(m.sessionId)?.guest
        await store.archive(m.sessionId)
        // Kick the guest out of this thread on their side too, then close them.
        const guests = guestSockets.get(m.sessionId)
        sendTo(guests, { type: 'archived' })
        for (const g of guests || []) g.close()
        sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() })
        // The panel may be open on this very list, and the row that just changed
        // is one of its own.
        if (guest) ws.send(JSON.stringify({ type: 'history-list', guest, rows: await historyRows(guest) }))
        // Archive is also the lock: if this thread was unlocked to her, it has to
        // leave the scroll she is looking at, not the one she opens tomorrow. Her
        // live thread is a different session, so the close above does not cover it.
        await pushUnlockedHistory(guest)
      }
    }))
    ws.send(JSON.stringify({ type: 'inbox', sessions: store.listSessions() }))
    return
  }

  // guest: bound to exactly one session, blind to all others
  const { sessionId } = auth
  bindGuest(ws, sessionId)
  ws.on('message', guarded(async (raw) => {
    const m = parseFrame(raw)
    if (!m) return
    if (m.type === 'send' && m.widget !== undefined) {
      // Same rules as the admin's. The thread is the one bound to this token.
      const now = Date.now()
      const rec = await store.createWidget(sessionId, 'guest', m.widget, now)
      if (!rec) return
      if (adminIsWatching(sessionId)) await store.markAdminSeen(sessionId, now)
      await sendWidgetMessage(sessionId, rec)
      sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() })
    } else if (m.type === 'widget') {
      // sessionId is the bound one, never the payload's - same rule as 'react'.
      const now = Date.now()
      if (!await store.widgetAction(sessionId, m.messageId, 'guest', m.action, now)) return
      if (adminIsWatching(sessionId)) await store.markAdminSeen(sessionId, now)
      await pushUpdate(sessionId, m.messageId)
      sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() }) // unread bump
    } else if (m.type === 'send') {
      // Same server-side resolution as the admin path. `sessionId` is the one
      // bound to this token, so the curated check is against THIS guest's
      // thread and cannot be aimed at another.
      let attachments = m.attachments
      if (m.gifId) {
        const ref = await resolveGifRef(m.gifId, sessionId)
        if (!ref) return
        attachments = [ref]
      }
      // Her live thread first, then the threads unlocked to her: she can answer
      // something said last Tuesday, and the answer lands in today's thread with
      // the quote attached. m.sessionId, if present, is ignored - the list comes
      // from her token, same rule as 'react' below.
      const replyTo = await store.replySnapshot(quotableFor(sessionId), m.replyToId)
      const rec = await store.append(sessionId, { from: 'guest', text: m.text, attachments, replyTo, effect: m.effect }, Date.now())
      // Only if the admin has THIS thread open - a connected admin looking at
      // someone else's thread has not seen this, and the briefcase should stay
      // green for them.
      if (adminIsWatching(sessionId)) await store.markAdminSeen(sessionId, Date.now())
      const out = { type: 'message', message: await withDims(rec) }
      sendTo(guestSockets.get(sessionId), out)
      sendTo(adminSockets, out)
      sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() }) // unread bump
      // A guest contribution always files to `general`, whatever the payload
      // says and whether or not curated is active for them - guests never
      // write the curated shelf.
      if (!m.gifId) {
        if (await contribute(attachments, 'guest', GENERAL, Date.now())) await pushGifs(sessionId)
      }
    } else if (m.type === 'gifs') {
      // Scoped from the session bound to this token. An m.sessionId in the
      // payload, if present, is ignored - same rule as 'react' below.
      ws.send(JSON.stringify(await gifPayload(setsFor('guest', sessionId))))
    } else if (m.type === 'older') {
      // Paged from the session bound to this token, or from one of the threads
      // unlocked to her when she names one. The allowed list comes from her
      // token (quotableFor), so naming anyone else's thread gets nothing - and
      // a message id from one simply is not found in her own. With no `before`
      // it is the newest page, which is how an unlocked segment is first opened.
      const target = m.sessionId ?? sessionId
      if (!quotableFor(sessionId).includes(target)) return
      ws.send(JSON.stringify(await olderPayload(target, m.before, m.until, 'guest')))
    } else if (m.type === 'locate') {
      // Which of her threads holds a message, so a quote jump can page the
      // right one in. Same allowed list as 'older'; a miss answers null.
      const where = await store.sessionContaining(quotableFor(sessionId), m.id)
      ws.send(JSON.stringify({ type: 'located', id: m.id, sessionId: where }))
    } else if (m.type === 'archive-attachment') {
      // Guest deletes an attachment in their own thread (any, either side's).
      // `sessionId` is the bound one, so this can only ever reach her live
      // thread - an attachment in an unlocked past thread is unreachable here by
      // construction, which is what read-only means on her side.
      await store.archiveAttachment(sessionId, m.attachId, 'guest', Date.now())
      const id = await messageIdForAttachment(sessionId, m.attachId)
      if (id) await pushUpdate(sessionId, id)
    } else if (m.type === 'react') {
      // sessionId comes from the guest's own auth token (bound at connection),
      // NEVER from the client payload - a guest must not be able to react in
      // someone else's thread. m.sessionId, if present, is ignored.
      if (!REACTIONS.has(m.emoji)) return
      await store.reactToMessage(sessionId, m.messageId, 'guest', m.emoji, Date.now())
      await pushUpdate(sessionId, m.messageId)
    }
    // Note the absence: there is no 'curated' case here. Activating the curated
    // set is the admin's, so a guest sending it falls off the end of this chain
    // and nothing happens - no metadata written, nothing broadcast.
  }))
  // Advance the guest's "seen" marker and touch presence so the activity clock
  // reflects "someone connected", not just "someone typed" - then send her the
  // thread, using the marker as it was BEFORE this connect so the unread divider
  // still has something to point at. historyPayload carries the rest, including
  // any past threads the admin has unlocked to her.
  //
  // Both clocks are the LIVE session's. Reading unlocked history moves nothing on
  // the threads being read, which is why it cannot light a cover-site signal.
  Promise.all([
    store.markGuestSeen(sessionId, Date.now()),
    store.touch(sessionId, Date.now()),
  ]).then(async ([seenAt]) =>
    ws.send(JSON.stringify(await historyPayload(sessionId, { role: 'guest', seenAt }))))
})

// --- HTTP -------------------------------------------------------------------
// Nothing a request does may take the process down: the tokens live in memory,
// so a crash signs everybody out. A handler that throws answers like a path
// that is not there.
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error('request failed:', e.message)
    if (res.headersSent) res.end()
    else notFound(res)
  })
})

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const p = url.pathname

  // Guest auth: nickname + date code. Wrong code and no-feature are identical.
  if (p === '/api/auth' && req.method === 'POST') {
    if (!limiter.allow(clientKey(req))) return notFound(res)
    // A cover voice note: the body is audio, the day code is in the
    // Authorization header. See "Cover notes" above.
    const voice = voiceType(req)
    if (voice) {
      if (bearer(req) !== computeCode()) return notFound(res)
      return deliverVoice(req, res, 'guest', voice)
    }
    const { code, nickname, text } = await readBody(req)
    // A cover note: the day code and a message, no nickname and no token. See
    // "Cover notes" above. `text` present is what selects it, so a body with
    // both is a note and never a sign-in that also happens to send.
    if (text !== undefined) {
      const t = noteText(text)
      if (!t || code !== computeCode()) return notFound(res)
      await deliverNote('guest', { text: t }, Date.now())
      return json(res, 200, {})
    }
    if (!nickname || code !== computeCode()) return notFound(res) // anti-enumeration
    const guest = String(nickname).trim().toLowerCase()
    let session = store.activeSessionFor(guest, Date.now())
    const resumed = !!session
    if (session) await store.touch(session.sessionId, Date.now()) // presence keeps the window alive
    else session = await store.createSession(guest, String(nickname).trim(), Date.now())
    const token = tokens.issue({ role: 'guest', guest, nickname, sessionId: session.sessionId })
    return json(res, 200, { token, sessionId: session.sessionId, resumed })
  }

  // Explicit "start new session" (guest chose it despite an active one existing).
  if (p === '/api/session/new' && req.method === 'POST') {
    const t = tokens.get(bearer(req))
    if (!t || t.role !== 'guest') return notFound(res)
    const session = await store.createSession(t.guest, t.nickname, Date.now())
    tokens.revoke(bearer(req))
    const token = tokens.issue({ ...t, sessionId: session.sessionId })
    return json(res, 200, { token, sessionId: session.sessionId, resumed: false })
  }

  // Admin auth: separate code.
  if (p === '/api/admin/auth' && req.method === 'POST') {
    if (!limiter.allow(clientKey(req))) return notFound(res)
    // The admin's cover voice note: audio body, password in Authorization.
    const voice = voiceType(req)
    if (voice) {
      if (bearer(req) !== adminPassword()) return notFound(res)
      return deliverVoice(req, res, 'admin', voice, () => store.recordAdminLogin(Date.now()))
    }
    const { code, text } = await readBody(req)
    if (code !== adminPassword()) return notFound(res)
    // The admin's cover note. Checked after the password, so a note with a
    // wrong one is the same 404 as a wrong sign-in. It counts as the admin
    // having been here, which it is.
    if (text !== undefined) {
      const t = noteText(text)
      if (!t) return notFound(res)
      await store.recordAdminLogin(Date.now())
      await deliverNote('admin', { text: t }, Date.now())
      return json(res, 200, {})
    }
    await store.recordAdminLogin(Date.now()) // guest-side last-seen is derived from this
    return json(res, 200, { token: tokens.issue({ role: 'admin' }) })
  }

  // Attachment upload: token-gated, raw body, type+size guarded. No token =>
  // 404 (feature looks absent). Client sends bytes with Content-Type + X-Filename.
  if (p === '/api/upload' && req.method === 'POST') {
    const t = tokens.get(bearer(req))
    if (!t) return notFound(res)
    try {
      const meta = await blobs.write(req, {
        mime: (req.headers['content-type'] || '').split(';')[0].trim(),
        name: req.headers['x-filename'],
        duration: req.headers['x-duration'], // recordings only; see blobs.js
      })
      return json(res, 200, { blobId: meta.blobId, meta })
    } catch (e) {
      if (e instanceof TooLarge) return refuseUpload(req, res, 413, 'Too large')
      if (e instanceof BadType) return notFound(res) // wrong type looks like no feature
      res.writeHead(500); return res.end('Upload failed')
    }
  }

  // Serve a blob. <img> can't send an Authorization header, so the token rides
  // in ?token= (same mechanism the WS upgrade uses). No token => 404.
  //
  // ?size=sm|md asks for a webp rendition (see blobs.js). It is a request,
  // not a promise: a rendition that is not built yet, or a size that is not
  // one of the two, gets the original instead - the image still shows, just
  // heavier. The original is checked first so a rendition can never outlive
  // or stand in for a blob that does not exist.
  //
  // No cache headers, deliberately: nothing from the chat should be written to
  // the phone's disk cache.
  //
  // A recording (audio/video) is stricter, because it is the most sensitive
  // thing this route serves:
  //  - Authorization header only. The player fetches the bytes into memory and
  //    plays them from there, so it never needs a URL an element can load -
  //    and without one there is no /api/blob/<id>?token=... to end up in a
  //    media cache, a "copy video address" menu, or the address bar.
  //  - no-store, spelled out. A browser treats media more eagerly than images
  //    (range caches, offline copies), so this one is not left to the absence
  //    of validators.
  //  - nosniff + inline, so no browser decides the response is a file to save.
  if (p.startsWith('/api/blob/') && req.method === 'GET') {
    const byHeader = !!tokens.get(bearer(req))
    if (!byHeader && !tokens.get(url.searchParams.get('token'))) return notFound(res)
    const blobId = p.slice('/api/blob/'.length)
    const original = await blobs.read(blobId)
    if (!original) return notFound(res)
    if (kindOf(original.mime) !== 'image') {
      if (!byHeader) return notFound(res)
      res.writeHead(200, {
        'content-type': original.mime,
        'content-length': original.size,
        'cache-control': 'no-store',
        'content-disposition': 'inline',
        'x-content-type-options': 'nosniff',
      })
      return createReadStream(original.file).pipe(res)
    }
    const size = url.searchParams.get('size')
    const found = (size && await blobs.thumb(blobId, size)) || original
    res.writeHead(200, { 'content-type': found.mime, 'content-length': found.size })
    return createReadStream(found.file).pipe(res)
  }

  // --- Signal lamps: the only unauthenticated endpoint in the service -------
  //
  // Every other /api route 404s without a token, so that a port scan cannot
  // tell the chat exists. This pair cannot work that way: the lamps are tapped
  // from the cover site by someone who has not entered a passcode, which is
  // the whole feature. What is possible instead is to make the endpoint
  // uninteresting rather than hidden:
  //
  //  - `/api/prefs` with `{ k, v }` is what a job board's dark-mode switch or
  //    cookie banner looks like. Nothing in the path, payload, or response
  //    names a person, a lamp, or a colour.
  //  - It carries exactly three bits (two footer lamps and the red header),
  //    all already visible in the page's markup to anyone who loaded it.
  //    Reading it teaches nothing that looking at the page does not.
  //  - An unknown key 404s like the rest of the service, so probing for
  //    another field looks the same as the feature being absent.
  //  - There is no path from here to a token, a nickname, or anything that
  //    can be read out of a thread. The lamp store shares no state with the
  //    chat. The one write that does reach a thread is the cover tap, which
  //    takes nothing from the request but a key - see "Cover taps" above.
  //
  // What it genuinely costs: the cover site now has one endpoint that answers
  // an anonymous request, and anyone who finds it can flip a dot. That was
  // accepted deliberately - see design.md, "What the lamps give up".
  if (p === '/api/prefs' && req.method === 'GET') {
    // Fresh per request and never cached, same rule as the injected meta tags.
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(JSON.stringify(toWire(lamps.list())))
  }

  if (p === '/api/prefs' && req.method === 'POST') {
    if (!lampLimiter.allow(clientKey(req))) return notFound(res)
    const { k, v } = await readBody(req)
    // A cover tap rides the same request shape as a lamp and gets the same
    // answer, so the two cannot be told apart from outside. Over a limit it is
    // dropped without a word rather than 404ed: a 404 here would be the one
    // response that says "this key does something you have done too often".
    const tapFrom = TAPS.get(k)
    if (tapFrom) {
      if (v !== true) return notFound(res)
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(toWire(lamps.list())))
      // After the answer has gone, so how long the write takes (or whether
      // there was one) is not something the caller can time.
      if (tapLimiter.allow(clientKey(req)) && tapCeiling.allow('all')) {
        deliverTap(tapFrom, Date.now()).catch((e) => console.error('tap not delivered:', e.message))
      }
      return
    }
    const lamp = lampFromWire(k)
    if (!lamp || typeof v !== 'boolean') return notFound(res) // unknown key looks like no feature
    const state = await lamps.set(lamp, v, Date.now())
    if (!state) return notFound(res)
    // Answer with the authoritative state, not an ack: the client flipped its
    // dot optimistically on tap, and two people tapping at once must converge
    // on what the server actually holds rather than on who rendered last.
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    return res.end(JSON.stringify(toWire(state)))
  }

  // Static cover site. Everything not matched above is served from the UI build.
  return serveStatic(p, res)
}

const INDEX_FILE = path.join(UI_DIR, 'index.html')

// Bit A: the designated guest has admin messages newer than that guest's
// last-seen marker, in a non-archived thread. Bit B: any non-archived thread
// has guest messages newer than the admin's last-seen marker for it. Both are
// global (nobody is authenticated at page load) and identical for everyone.
//
// countsAsNew is what keeps a restore off the cover site. A thread the admin
// pulled out of history is live again, so it lands in this loop carrying an old
// unread message - and without the guard, a stranger loading the job board would
// watch an icon go green because the admin read something.
function computeSignals() {
  let mailWaiting = false   // -> search icon
  let unopened = false      // -> briefcase icon
  for (const m of store.listSessions()) { // listSessions already excludes archived
    if (m.guest === SIGNAL_NICKNAME) {
      const lastAdmin = m.lastAdminMsgAt ?? 0
      const lastSeen = m.guestSeenAt ?? m.createdAt ?? 0
      if (countsAsNew(m, lastAdmin) && lastAdmin > lastSeen) mailWaiting = true
    }
    const lastGuest = m.lastGuestMsgAt ?? 0
    const lastAdminSeen = m.adminSeenAt ?? 0
    if (countsAsNew(m, lastGuest) && lastGuest > lastAdminSeen) unopened = true
  }
  return { mailWaiting, unopened }
}

// Opaque boolean meta tags, no nickname/count/identifier - see design.md
// "Serve-time injection vs an endpoint". Fails open: if the marker below is
// absent from a rebuilt index.html, the replace is a no-op and the page
// serves exactly as built, icons in their normal colors.
//
// x-a / x-b are derived unread signals (nobody sets them; they fall out of the
// transcripts). x-c / x-d are the two lamps and x-e the red header, which
// somebody did set on purpose.
// They ride the same mechanism because it has the same property that mattered
// for the icons: the state is in the page when it arrives, so a loaded cover
// site makes no request to find out. The lamps add one request on tap and one
// when a backgrounded tab wakes up - and nothing on load.
const SIGNAL_MARKER = '</head>'
function injectSignals(html) {
  const { mailWaiting, unopened } = computeSignals()
  const { c, d, e } = toWire(lamps.list())
  const tags = `<meta name="x-a" content="${mailWaiting}"><meta name="x-b" content="${unopened}">`
    + `<meta name="x-c" content="${c}"><meta name="x-d" content="${d}"><meta name="x-e" content="${e}"></head>`
  return html.includes(SIGNAL_MARKER) ? html.replace(SIGNAL_MARKER, tags) : html
}

async function serveIndex(res) {
  const html = await fs.readFile(INDEX_FILE, 'utf8')
  // no-store: signals are computed fresh per request and must never be cached.
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' })
  res.end(injectSignals(html))
}

async function serveStatic(p, res) {
  let rel = p === '/' ? '/index.html' : p
  let file = path.join(UI_DIR, rel)
  if (!file.startsWith(UI_DIR)) return notFound(res) // path traversal guard
  try {
    if (file === INDEX_FILE) return await serveIndex(res)
    const data = await fs.readFile(file)
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' })
    res.end(data)
  } catch {
    // SPA fallback: unknown non-asset path -> index.html (no server routes leak)
    if (!path.extname(p)) {
      try {
        return await serveIndex(res)
      } catch { /* fall through */ }
    }
    notFound(res)
  }
}

// WebSocket upgrade is token-gated: no valid token => 404-equivalent, socket
// destroyed. A port scan without a token cannot tell chat exists.
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const token = url.searchParams.get('token')
  const auth = tokens.get(token)
  if (url.pathname !== '/ws' || !auth) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
    socket.destroy()
    return
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, auth))
})

server.listen(PORT, () => {
  console.log(`cover site on http://localhost:${PORT}`)
  console.log(`today's guest code: ${computeCode()}  (rule: day*month+year)`)
  if (adminPassword() === 'change-me-admin') console.log('WARNING: set ADMIN_PASSWORD env; using dev default')
})
