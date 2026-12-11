// Self-checks for the non-trivial logic: store ordering/archive, code
// determinism, rate limiting, the 1-day session window, and the gif
// catalogue's fold plus its set scoping.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FileStore, RESUME_WINDOW, REACTIONS, REPLY_EXCERPT_MAX } from './store.js'
import { BlobStore, TooLarge, BadType, MAX_BYTES, MAX_MEDIA_BYTES } from './blobs.js'
import { GifCatalogue, GENERAL, CURATED } from './gifs.js'
import { LampStore, lampFromWire, BLUE, PINK, RED } from './lamps.js'
import { computeCode, RateLimiter } from './auth.js'
import { runBackup, runRestore, BackupError } from './backup.js'
import sharp from 'sharp'

const HOUR = 60 * 60 * 1000

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const ADMIN_PW = 'test-admin-pw'
const SIGNAL_NICK = 'sam'

async function tmpStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  return new FileStore(dir).init()
}

async function tmpBlobs() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blobs-'))
  return new BlobStore(dir).init()
}

async function tmpCatalogue() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gifs-'))
  return new GifCatalogue(dir).init()
}

// Boot the real server as a child process (the way a browser actually talks
// to it) so the /api/auth `resumed` flag is checked end-to-end, not just via
// the store it delegates to.
async function withServer(fn, extraEnv = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'server-data-'))
  const port = 20000 + Math.floor(Math.random() * 10000)
  const child = spawn(process.execPath, [path.join(__dirname, 'index.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: dataDir,
      // Pinned so signal tests don't depend on the caller's environment.
      ADMIN_PASSWORD: ADMIN_PW,
      SIGNAL_NICKNAME: SIGNAL_NICK,
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const base = `http://localhost:${port}`
  try {
    // Wait for the server to start accepting connections.
    for (let i = 0; i < 50; i++) {
      try { await fetch(base + '/'); break } catch { await new Promise((r) => setTimeout(r, 100)) }
    }
    // dataDir is handed over too: the gif tests seed a catalogue from outside
    // the server process, which works because gifs.jsonl is folded on every
    // read and blobs resolve by id alone (no in-memory index to invalidate).
    await fn(base, dataDir)
  } finally {
    child.kill()
  }
}

test('append preserves order; getSession reads back in order', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('alex', 'Alex', 1000)
  await s.append(sess.sessionId, { from: 'guest', text: 'one' }, 1001)
  await s.append(sess.sessionId, { from: 'admin', text: 'two' }, 1002)
  const msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs.map((m) => m.text), ['one', 'two'])
  assert.deepEqual(msgs[0].attachments, []) // attachment-ready, empty today
})

test('markGuestSeen returns prior seen ts then advances it', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('alex', 'Alex', 1000) // guestSeenAt = 1000
  const prev = await s.markGuestSeen(sess.sessionId, 5000)
  assert.equal(prev, 1000)                                  // divider anchors before msgs > 1000
  assert.equal(await s.markGuestSeen(sess.sessionId, 9000), 5000) // advanced last time
})

test('archive hides from listSessions but retains data; unarchive restores', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('sam', 'Sam', 1000)
  await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, 1001)
  await s.archive(sess.sessionId)
  assert.equal(s.listSessions().length, 0)                 // hidden from active
  assert.equal(s.listArchived().length, 1)                 // shows in archived
  assert.equal((await s.getSession(sess.sessionId)).length, 1) // data retained
  assert.equal(await s.unarchive(sess.sessionId), true)    // restore
  assert.equal(s.listSessions().length, 1)                 // back in active
  assert.equal(s.listArchived().length, 0)
})

test('activeSessionFor respects the 1-day window', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('kim', 'Kim', t0)
  assert.equal(s.activeSessionFor('kim', t0 + 1000)?.sessionId, sess.sessionId)
  assert.equal(s.activeSessionFor('kim', t0 + RESUME_WINDOW + 1), null) // aged out
})

test('unread admin messages keep a session resumable up to 2 days for a guest who never reconnects', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('leo', 'Leo', t0)
  const id = sess.sessionId
  // No unread + past the window => not resumable (normal rule).
  assert.equal(s.activeSessionFor('leo', t0 + RESUME_WINDOW + 1), null)
  // Admin messages after the guest's seen mark => unread.
  await s.append(id, { from: 'admin', text: 'you around?' }, t0 + 10)
  const pastWindow = t0 + RESUME_WINDOW + HOUR
  assert.equal(s.activeSessionFor('leo', pastWindow)?.sessionId, id) // still resumable past the window
  // ...but not forever: past 2 days it finally drops.
  assert.equal(s.activeSessionFor('leo', t0 + 10 + 2 * 24 * HOUR + 1), null)
})

test('reconnecting to read the unread message disarms the fallback that "read" it - presence must carry the session from there, not the fallback', async () => {
  // The original version of this test (above) never modeled a reconnect, so
  // it validated a path production doesn't take: in production the guest's
  // away timer forces a WS reconnect, which calls markGuestSeen and genuinely
  // advances the guest's seen marker past the admin's message. That disarms
  // the 2-day "unread" fallback (guestSeenAt now passes lastAdminMsgAt) - the
  // very reconnect that "read" the message also destroys the mechanism the
  // old test leaned on. From that point on, ONLY presence (touch) can keep
  // the session resumable; without it this reconnect makes things worse, not
  // better, matching the design.md root-cause walkthrough.
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('leo', 'Leo', t0)
  const id = sess.sessionId
  await s.append(id, { from: 'admin', text: 'you around?' }, t0 + 10) // lastActivityAt = t0+10

  const reconnectAt = t0 + 60_000 // away timer forces a reconnect ~1 min later
  await s.markGuestSeen(id, reconnectAt) // reads the message - guestSeenAt >= lastAdminMsgAt now
  await s.touch(id, reconnectAt)         // Part 2's fix: presence refreshes lastActivityAt too

  // The unread flag is gone - if presence weren't tracked, this session would
  // have nothing left keeping it alive past the window of the ORIGINAL message.
  const m = s.getMeta(id)
  assert.ok(m.guestSeenAt >= m.lastAdminMsgAt) // fallback disarmed by the reconnect

  // Still within the window of the reconnect (not the original message) -> the
  // PRIMARY window carries it, driven by touch(), not the disarmed fallback.
  assert.equal(s.activeSessionFor('leo', reconnectAt + RESUME_WINDOW - 1000)?.sessionId, id)
})

test('presence through a quiet stretch keeps the SAME session resumable past the window', async () => {
  // Regression test for the actual bug: an away-timer-driven guest reconnects
  // often without typing. touch() must keep lastActivityAt fresh so the
  // primary 1-day window never closes while someone is actually there.
  //
  // Each reconnect in production also calls markGuestSeen (it's the same WS
  // connect handler), which - once the guest's seen marker passes the admin's
  // last message - disarms the 2-day unread fallback. So this test calls both,
  // exactly like index.js does, to make sure it is touch() (not the fallback)
  // carrying the session. Without that pairing the fallback alone would mask
  // a missing touch() and this test would pass for the wrong reason.
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('sam', 'Sam', t0)
  const id = sess.sessionId
  await s.append(id, { from: 'guest', text: 'hi' }, t0 + 60_000)
  await s.append(id, { from: 'admin', text: 'hey' }, t0 + 5 * 60_000) // lastActivityAt = t0+5min

  // Simulate re-auths across more than the whole window, none of them typing -
  // just the away timer forcing reconnects, each touching presence and
  // marking seen (as the guest WS connect handler does on every reconnect).
  let t = t0 + 5 * 60_000
  for (let i = 0; i < 26; i++) {
    t += HOUR // any gap shorter than the window; production reconnects every few minutes
    await s.touch(id, t)
    await s.markGuestSeen(id, t)
  }
  // t is now t0 + 5min + 26h, i.e. more than the whole window after the
  // last TYPED message - the old bug would have aged this out long ago.
  // guestSeenAt is also now past lastAdminMsgAt, so the 2-day fallback is
  // disarmed too - only touch() driven presence can keep this resumable.
  assert.ok(t - (t0 + 5 * 60_000) > RESUME_WINDOW)
  const m = s.getMeta(id)
  assert.ok(m.guestSeenAt >= m.lastAdminMsgAt) // fallback disarmed; not what's carrying this
  assert.equal(s.activeSessionFor('sam', t)?.sessionId, id) // same session, still resumable
  const msgs = await s.getSession(id)
  assert.deepEqual(msgs.map((m) => m.text), ['hi', 'hey']) // full history intact
})

test('touch alone does not create a fake message, and no-ops on unknown/archived sessions', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('kim', 'Kim', t0)
  const id = sess.sessionId

  await s.touch(id, t0 + 1000)
  assert.equal(s.getMeta(id).lastActivityAt, t0 + 1000)
  assert.deepEqual(await s.getSession(id), []) // no message record appended

  await s.touch('does-not-exist', t0 + 2000) // must not throw
  await s.archive(id)
  await s.touch(id, t0 + 3000) // archived: must not revive
  assert.equal(s.getMeta(id).lastActivityAt, t0 + 1000) // unchanged
})

test('a genuinely absent guest (no messages, no presence) still ages out', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('nia', 'Nia', t0)
  // Nothing happens: no append, no touch, no markGuestSeen. touch() must not
  // have made the window unconditionally longer than 1 day for an
  // actually-absent guest.
  assert.equal(s.activeSessionFor('nia', t0 + RESUME_WINDOW + 1), null)
  assert.notEqual(s.getMeta(sess.sessionId), null) // data retained, just not resumable
})

test('the unread divider still appears after reconnect (guestSeenAt untouched by touch)', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('ana', 'Ana', t0) // guestSeenAt = t0
  const id = sess.sessionId
  await s.markGuestSeen(id, t0 + 1000) // guest connects once, sees nothing new yet
  await s.append(id, { from: 'admin', text: 'you there?' }, t0 + 2000)

  // Guest reconnects: history load returns the PREVIOUS seen marker for the
  // divider, then advances it. touch() runs alongside this and must not
  // change what markGuestSeen reports.
  const prevSeen = await s.markGuestSeen(id, t0 + 3000)
  await s.touch(id, t0 + 3000)
  assert.equal(prevSeen, t0 + 1000) // divider draws before the admin message at t0+2000
  assert.ok(prevSeen < t0 + 2000)
})

test('a new session supersedes the prior active one for the same nickname', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const first = await s.createSession('dee', 'Dee', t0)
  await s.append(first.sessionId, { from: 'guest', text: 'hi' }, t0 + 1000)

  const second = await s.createSession('dee', 'Dee', t0 + 2000) // e.g. "New session"
  assert.notEqual(first.sessionId, second.sessionId)

  const active = s.listSessions('dee')
  assert.equal(active.length, 1) // exactly one active session per nickname
  assert.equal(active[0].sessionId, second.sessionId)

  const archived = s.listArchived('dee')
  assert.equal(archived.length, 1)
  assert.equal(archived[0].sessionId, first.sessionId)
  assert.deepEqual((await s.getSession(first.sessionId)).map((m) => m.text), ['hi']) // transcript retained
})

test('admin login is recorded but never pollutes the inbox or archived listings', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  await s.createSession('sam', 'Sam', t0) // one real session, for contrast
  await s.recordAdminLogin(t0 + 500)

  assert.equal(s.getAdminLastLoginAt(), t0 + 500)
  const active = s.listSessions()
  assert.equal(active.length, 1)                 // no synthetic ghost row
  assert.equal(active[0].guest, 'sam')
  assert.equal(s.listArchived().length, 0)        // reserved key never shows up here either

  await s.archive(active[0].sessionId)
  assert.equal(s.listSessions().length, 0)
  assert.equal(s.listArchived().length, 1)        // the real session, archived - not the admin key
})

test('admin login predates any real session and still leaves the inbox empty', async () => {
  // The order that matters in practice: admin logs in once before any guest
  // ever shows up. The reserved key must not be the sole entry that renders.
  const s = await tmpStore()
  await s.recordAdminLogin(1000)
  assert.equal(s.listSessions().length, 0)
  assert.equal(s.listArchived().length, 0)
  assert.equal(s.getAdminLastLoginAt(), 1000)
})

test('resume lookup never considers the admin presence entry a candidate', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  await s.recordAdminLogin(t0)
  // Nobody named "_admin" has ever been a real guest, but drive the lookup
  // anyway to confirm the reserved key can never surface as a session.
  assert.equal(s.activeSessionFor('_admin', t0 + 1), null)
  assert.equal(await s.findSessionByAttachment('anything'), null)
})

test('store re-init from disk preserves the admin timestamp and still excludes it from listings', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  const t0 = 1_000_000
  let s = await new FileStore(dir).init()
  await s.createSession('sam', 'Sam', t0)
  await s.recordAdminLogin(t0 + 500)

  // Simulate a server restart: fresh FileStore instance reloading sessions.json.
  s = await new FileStore(dir).init()
  assert.equal(s.getAdminLastLoginAt(), t0 + 500) // survived the reload
  assert.equal(s.listSessions().length, 1)        // exactly the real session
  assert.equal(s.listSessions()[0].guest, 'sam')
  assert.equal(s.listArchived().length, 0)
})

test('markAdminSeen advances the per-thread admin-seen marker; opening a thread clears its unopened state', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('kim', 'Kim', t0)
  await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, t0 + 1000) // lastGuestMsgAt = t0+1000

  let m = s.getMeta(sess.sessionId)
  assert.ok((m.lastGuestMsgAt ?? 0) > (m.adminSeenAt ?? 0)) // unopened: guest message admin hasn't seen

  await s.markAdminSeen(sess.sessionId, t0 + 2000) // admin opens the thread
  m = s.getMeta(sess.sessionId)
  assert.ok(m.adminSeenAt >= m.lastGuestMsgAt) // unopened state cleared

  // A later guest message re-opens the unopened state.
  await s.append(sess.sessionId, { from: 'guest', text: 'you there?' }, t0 + 3000)
  m = s.getMeta(sess.sessionId)
  assert.ok(m.lastGuestMsgAt > m.adminSeenAt)
})

test('POST /api/auth reports resumed=false on create and resumed=true on resume (end-to-end)', async () => {
  await withServer(async (base) => {
    const code = computeCode()
    const first = await fetch(base + '/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nickname: 'e2e-guest', code }),
    }).then((r) => r.json())
    assert.equal(first.resumed, false) // nothing existed yet -> created

    const second = await fetch(base + '/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nickname: 'e2e-guest', code }),
    }).then((r) => r.json())
    assert.equal(second.resumed, true) // same nickname, still within the window -> resumed
    assert.equal(second.sessionId, first.sessionId) // the SAME session, not a new one
  })
})

// --- signal read-tracking (end-to-end over real WebSockets) -----------------
// These guard the "icons stayed green after a live chat" bug: the seen markers
// used to advance only when someone ATTACHED to a thread, so a message read
// live by someone already sitting there raised a signal nothing lowered.
// Needs real sockets - the whole point is what "delivered to a live socket"
// means, which the store cannot see.

async function wsOpen(base, token) {
  const { WebSocket } = await import('ws')
  const ws = new WebSocket(base.replace('http', 'ws') + `/ws?token=${token}`)
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
  return ws
}
const settle = () => new Promise((r) => setTimeout(r, 350))

// Reads the injected signal bits the way a browser would: from the served HTML.
async function signals(base) {
  const html = await fetch(base + '/').then((r) => r.text())
  return {
    search: /name="x-a" content="true"/.test(html),
    briefcase: /name="x-b" content="true"/.test(html),
  }
}

const guestAuth = (base, nickname) => fetch(base + '/api/auth', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ nickname, code: computeCode() }),
}).then((r) => r.json())

const adminAuth = (base) => fetch(base + '/api/admin/auth', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ code: ADMIN_PW }),
}).then((r) => r.json())

test('signals stay clear through a live two-way chat, and after both close tabs', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const gws = await wsOpen(base, g.token)
    const aws = await wsOpen(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId })) // admin is watching
    await settle()

    gws.send(JSON.stringify({ type: 'send', text: 'hey' }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'admin is looking at the thread, so nothing is unopened')

    aws.send(JSON.stringify({ type: 'send', sessionId: g.sessionId, text: 'hi back' }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'guest is looking at the thread, so no mail is waiting')

    gws.close(); aws.close()
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'closing tabs must not resurrect a signal for messages already read')
  })
})

test('signals still fire when the other side is absent, and clear when it looks', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)

    // Guest writes with no admin connected -> briefcase.
    let gws = await wsOpen(base, g.token)
    await settle()
    gws.send(JSON.stringify({ type: 'send', text: 'you there?' }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: true })
    gws.close()
    await settle()

    // Admin opens the thread -> briefcase clears.
    const aws = await wsOpen(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })

    // Admin replies with the guest gone -> search icon.
    aws.send(JSON.stringify({ type: 'send', sessionId: g.sessionId, text: 'here now' }))
    await settle()
    assert.deepEqual(await signals(base), { search: true, briefcase: false })

    // Guest reconnects and sees it -> search clears.
    gws = await wsOpen(base, g.token)
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    gws.close(); aws.close()
  })
})

test('a connected admin watching another thread has NOT seen this one', async () => {
  await withServer(async (base) => {
    const sam = await guestAuth(base, SIGNAL_NICK)
    const zoe = await guestAuth(base, 'zoe')
    const a = await adminAuth(base)
    const aws = await wsOpen(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'open', sessionId: zoe.sessionId })) // elsewhere
    await settle()

    const gws = await wsOpen(base, sam.token)
    await settle()
    gws.send(JSON.stringify({ type: 'send', text: 'over here!' }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: true },
      'admin is connected but not looking at this thread, so it is unopened')
    gws.close(); aws.close()
  })
})

test('computeCode is the hand-computable day*month+year rule', () => {
  const now = Date.UTC(2026, 6, 25, 15) // 2026-07-25 in America/New_York
  assert.equal(computeCode(now), computeCode(now))  // deterministic per date
  assert.equal(computeCode(now), String(25 * 7 + 2026)) // = '2201'
})

test('blob store rejects disallowed MIME, keeps no file', async () => {
  const b = await tmpBlobs()
  await assert.rejects(
    b.write(Readable.from([Buffer.from('hi')]), { mime: 'application/pdf', name: 'x.pdf' }),
    (e) => e instanceof BadType,
  )
  assert.deepEqual(await fs.readdir(b.dir), []) // nothing written
})

test('blob store aborts oversize upload and leaves no partial', async () => {
  const b = await tmpBlobs()
  // A stream that yields just over the cap in one chunk.
  const big = Readable.from([Buffer.alloc(MAX_BYTES + 1)])
  await assert.rejects(
    b.write(big, { mime: 'image/png', name: 'big.png' }),
    (e) => e instanceof TooLarge,
  )
  assert.deepEqual(await fs.readdir(b.dir), []) // partial cleaned up
})

test('blob store writes an allowed image and reads it back', async () => {
  const b = await tmpBlobs()
  const meta = await b.write(Readable.from([Buffer.from('PNGDATA')]), { mime: 'image/png', name: 'a.png' })
  assert.equal(meta.mime, 'image/png')
  assert.equal(meta.size, 7)
  const found = await b.read(meta.blobId)
  assert.equal(found.mime, 'image/png')
  assert.equal(await b.read('not-a-uuid'), null) // path-traversal guard
})

test('attachment tombstones: archive marks removed, restore un-marks (newest wins), bytes retained', async () => {
  const s = await tmpStore()
  const b = await tmpBlobs()
  const meta = await b.write(Readable.from([Buffer.from('IMG')]), { mime: 'image/gif', name: 'c.gif' })
  const sess = await s.createSession('mia', 'Mia', 1000)
  await s.append(sess.sessionId, { from: 'guest', text: '', attachments: [meta] }, 1001)

  await s.archiveAttachment(sess.sessionId, meta.id, 'admin', 1002)
  let msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs.length, 1)                       // tombstone folded out of the list
  assert.equal(msgs[0].attachments[0].archived, true)
  assert.equal((await b.read(meta.blobId)).size, 3)  // blob bytes retained

  await s.restoreAttachment(sess.sessionId, meta.id, 1003)
  msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs[0].attachments[0].archived, false) // newest tombstone wins

  assert.equal(await s.findSessionByAttachment(meta.id), sess.sessionId)
})

test('reactions: add, toggle off, replace - newest per actor wins', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('mia', 'Mia', 1000)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, 1001)
  const [emoji1, emoji2, emoji3] = [...REACTIONS]

  const applied1 = await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji1, 1002)
  assert.equal(applied1, emoji1)
  let msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs[0].reactions, { admin: emoji1 })

  // Same emoji again -> toggle off.
  const applied2 = await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji1, 1003)
  assert.equal(applied2, null)
  msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs[0].reactions, {}) // removed for both parties

  // A different emoji replaces (no prior reaction here, so this is just "add").
  const applied3 = await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji2, 1004)
  assert.equal(applied3, emoji2)
  msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs[0].reactions, { admin: emoji2 })

  // Selecting yet another emoji replaces the older one - newest wins.
  const applied4 = await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji3, 1005)
  assert.equal(applied4, emoji3)
  msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs[0].reactions, { admin: emoji3 })
})

test('reactions: both parties reacting to one message are both shown', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('kim', 'Kim', 1000)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, 1001)
  const [emoji1, emoji2] = [...REACTIONS]

  await s.reactToMessage(sess.sessionId, rec.id, 'guest', emoji1, 1002)
  await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji2, 1003)

  const msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs[0].reactions, { guest: emoji1, admin: emoji2 })
})

test('reactions: emoji outside the fixed six are rejected', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('leo', 'Leo', 1000)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, 1001)

  const applied = await s.reactToMessage(sess.sessionId, rec.id, 'admin', '🔥', 1002)
  assert.equal(applied, null) // rejected outright, nothing written

  const msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs[0].reactions, undefined) // no reaction recorded at all
})

test('reactions: malformed and orphaned records are ignored without damaging the message', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('ana', 'Ana', 1000)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: 'still here' }, 1001)
  const [emoji1] = [...REACTIONS]

  // Hand-write bad records directly into the JSONL, bypassing reactToMessage's
  // own validation, to prove getSession's fold is itself fail-safe.
  const file = path.join(s.dir, `${sess.sessionId}.jsonl`)
  const badRecords = [
    { type: 'react', messageId: rec.id, actor: 'guest', emoji: '🔥', ts: 1002 }, // bad emoji
    { type: 'react', messageId: rec.id, actor: 'stranger', emoji: emoji1, ts: 1003 }, // bad actor
    { type: 'react', actor: 'guest', emoji: emoji1, ts: 1004 }, // missing messageId
    { type: 'react', messageId: 'does-not-exist', actor: 'admin', emoji: emoji1, ts: 1005 }, // orphaned target
    { type: 'react' }, // completely empty
    {}, // no type at all - used to slip through as a phantom blank message
  ]
  for (const r of badRecords) await fs.appendFile(file, JSON.stringify(r) + '\n')
  await fs.appendFile(file, 'not json at all\n') // truncated/corrupt write

  const msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs.length, 1) // the real message still renders
  assert.equal(msgs[0].text, 'still here') // text intact
  assert.deepEqual(msgs[0].attachments, []) // attachments intact
  assert.equal(msgs[0].reactions, undefined) // none of the bad records took effect

  // A legitimate reaction still works after all that garbage.
  await s.reactToMessage(sess.sessionId, rec.id, 'guest', emoji1, 1006)
  const msgs2 = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs2[0].reactions, { guest: emoji1 })
})

test('reactions survive a store reload (simulated restart)', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  const t0 = 1_000_000
  let s = await new FileStore(dir).init()
  const sess = await s.createSession('sam', 'Sam', t0)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, t0 + 1)
  const [emoji1, emoji2] = [...REACTIONS]
  await s.reactToMessage(sess.sessionId, rec.id, 'guest', emoji1, t0 + 2)
  await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji2, t0 + 3)

  // Simulate a server restart: fresh FileStore instance re-reading the JSONL.
  s = await new FileStore(dir).init()
  const msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs[0].reactions, { guest: emoji1, admin: emoji2 })
})

test('reactions do not affect presence, unread signals, or session resumability', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('finn', 'Finn', t0)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, t0 + 1000) // lastActivityAt = t0+1000
  const before = s.getMeta(sess.sessionId)
  const [emoji1] = [...REACTIONS]

  await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji1, t0 + RESUME_WINDOW + 1000)

  const after = s.getMeta(sess.sessionId)
  assert.equal(after.lastActivityAt, before.lastActivityAt) // unchanged - not presence
  assert.equal(after.lastGuestMsgAt, before.lastGuestMsgAt)
  assert.equal(after.lastAdminMsgAt, before.lastAdminMsgAt) // still undefined - reacting isn't sending
  // The session has aged out of the 1-day window and has no unread admin
  // message (the admin only reacted, never sent), so it correctly reads as
  // not resumable - a reaction must not keep a dead session alive either.
  assert.equal(s.activeSessionFor('finn', t0 + RESUME_WINDOW + 1000), null)
})

// --- gif catalogue ----------------------------------------------------------

test('gif catalogue fold: newest wins per gifId, a missing file is empty, and one bad row costs only that row', async () => {
  const c = await tmpCatalogue()
  assert.deepEqual(await c.list(), []) // no gifs.jsonl yet: empty, not an error

  const blobId = 'a'.repeat(64)
  const g = await c.add({ blobId, set: GENERAL, by: 'cli', mime: 'image/gif', size: 11, name: 'wave.gif', now: 1000 })
  assert.equal(g.created, true)
  assert.equal((await c.get(g.gifId)).set, GENERAL)

  assert.equal(await c.move(g.gifId, CURATED, 1001), true)
  assert.equal((await c.get(g.gifId)).set, CURATED) // the move record won

  // Hand-write garbage straight into the JSONL, bypassing the writers' own
  // validation, to prove the fold is itself fail-safe (same posture as the
  // getSession reaction test above).
  const bad = [
    { type: 'gif-frobnicate', gifId: g.gifId, ts: 1002 },            // unknown control type
    { type: 'gif-retire', gifId: 'no-such-gif', ts: 1003 },          // orphaned target
    { type: 'gif-move', gifId: 'no-such-gif', set: GENERAL, ts: 1004 },
    { type: 'gif-add', gifId: 'no-bytes', set: GENERAL, ts: 1005 },  // no blobId: useless
    { type: 'gif-add', gifId: g.gifId, blobId: 'b'.repeat(64), set: GENERAL, ts: 1006 }, // duplicate id
    { type: 'gif-retire', ts: 1007 },                                // no gifId at all
    {},                                                              // nothing at all
  ]
  for (const r of bad) await fs.appendFile(c.file, JSON.stringify(r) + '\n')
  await fs.appendFile(c.file, 'not json at all\n') // truncated/corrupt write

  const live = await c.list()
  assert.equal(live.length, 1)          // exactly the one real entry
  assert.equal(live[0].gifId, g.gifId)
  assert.equal(live[0].set, CURATED)    // untouched by any of the garbage
  assert.equal(live[0].blobId, blobId)  // the duplicate add did not overwrite it

  // Retire hides it from both the picker and the send path, and appending is
  // still refused for an id the fold does not know.
  assert.equal(await c.retire(g.gifId, 1008), true)
  assert.deepEqual(await c.list(), [])
  assert.equal(await c.get(g.gifId), null)
  assert.equal(await c.retire('does-not-exist', 1009), false)
  assert.equal(await c.move('does-not-exist', GENERAL, 1010), false)
  assert.equal(await c.retag('does-not-exist', ['x'], 1011), false)
})

test('gif catalogue list only returns the requested sets, newest first', async () => {
  const c = await tmpCatalogue()
  const one = await c.add({ blobId: '1'.repeat(64), set: GENERAL, by: 'cli', mime: 'image/gif', size: 1, name: 'a.gif', now: 1000 })
  const two = await c.add({ blobId: '2'.repeat(64), set: GENERAL, by: 'cli', mime: 'image/gif', size: 1, name: 'b.gif', now: 2000 })
  const three = await c.add({ blobId: '3'.repeat(64), set: CURATED, by: 'cli', mime: 'image/gif', size: 1, name: 'c.gif', now: 3000 })

  assert.deepEqual((await c.list({ sets: [GENERAL] })).map((e) => e.gifId), [two.gifId, one.gifId])
  assert.deepEqual((await c.list({ sets: [CURATED] })).map((e) => e.gifId), [three.gifId])
  assert.deepEqual((await c.list({ sets: [GENERAL, CURATED] })).map((e) => e.gifId),
    [three.gifId, two.gifId, one.gifId])
  assert.deepEqual(await c.list({ sets: [] }), []) // asked for nothing, told nothing
})

test('identical bytes dedupe to one blob and one catalogue entry, while each send keeps its own ref id', async () => {
  const b = await tmpBlobs()
  const c = await tmpCatalogue()
  const bytes = () => Readable.from([Buffer.from('GIF89a-same-bytes')])

  const first = await b.write(bytes(), { mime: 'image/gif', name: 'wave.gif' })
  const second = await b.write(bytes(), { mime: 'image/gif', name: 'copy-of-wave.gif' })
  assert.equal(second.blobId, first.blobId) // content-addressed: same bytes, same id
  assert.equal(first.deduped, false)
  assert.equal(second.deduped, true)
  assert.deepEqual(await fs.readdir(b.dir), [`${first.blobId}.gif`]) // one file, no temp left
  assert.notEqual(second.id, first.id) // per-send ref ids still differ

  const e1 = await c.add({ blobId: first.blobId, set: GENERAL, by: 'guest', mime: 'image/gif', size: first.size, name: first.name, now: 1000 })
  const e2 = await c.add({ blobId: second.blobId, set: GENERAL, by: 'guest', mime: 'image/gif', size: second.size, name: second.name, now: 2000 })
  assert.equal(e1.created, true)
  assert.equal(e2.created, false)      // already catalogued
  assert.equal(e2.gifId, e1.gifId)     // and it is the same entry
  assert.equal((await c.list()).length, 1)
  const adds = (await fs.readFile(c.file, 'utf8')).split('\n').filter((l) => l.includes('"gif-add"'))
  assert.equal(adds.length, 1)         // exactly one gif-add was ever written

  // A resend of retired bytes must not quietly bring the entry back.
  await c.retire(e1.gifId, 3000)
  const e3 = await c.add({ blobId: first.blobId, set: GENERAL, by: 'guest', mime: 'image/gif', size: first.size, name: first.name, now: 4000 })
  assert.equal(e3.created, false)
  assert.deepEqual(await c.list(), [])
})

test('curated activation is per thread: it survives re-auth into the same thread and dies with the thread', async () => {
  // Also covers task 3.3: the lifecycle needs no new mechanism, so it is
  // asserted here rather than implemented anywhere.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  let s = await new FileStore(dir).init()
  const t0 = 1_000_000
  const first = await s.createSession('mia', 'Mia', t0)

  assert.equal(await s.setCuratedActive(first.sessionId, true), true)
  assert.equal(s.isCuratedActive(first.sessionId), true)

  // The guest's 2-minute away timer forces a re-auth. That resumes the SAME
  // thread, so the activation is still there - the two clocks are unrelated.
  assert.equal(s.activeSessionFor('mia', t0 + 60_000)?.sessionId, first.sessionId)
  await s.touch(first.sessionId, t0 + 60_000)
  await s.markGuestSeen(first.sessionId, t0 + 60_000)
  assert.equal(s.isCuratedActive(first.sessionId), true)

  // ...and across a server restart, since it lives on session meta.
  s = await new FileStore(dir).init()
  assert.equal(s.isCuratedActive(first.sessionId), true)

  // "New session" for the same nickname: createSession already supersedes the
  // prior thread, so the new one starts off and the old one is archived (which
  // reads as inactive by derivation, with nothing to clean up).
  const second = await s.createSession('mia', 'Mia', t0 + 120_000)
  assert.equal(s.isCuratedActive(second.sessionId), false)
  assert.equal(s.isCuratedActive(first.sessionId), false)
  assert.equal(s.getMeta(first.sessionId).curatedActive, true) // retained, just not honoured

  // Archiving ends the activation, and an archived thread can never be
  // re-activated (that would revive it as a side effect).
  await s.setCuratedActive(second.sessionId, true)
  await s.archive(second.sessionId)
  assert.equal(s.isCuratedActive(second.sessionId), false)
  assert.equal(await s.setCuratedActive(second.sessionId, true), false)
  assert.equal(s.isCuratedActive(second.sessionId), false)

  assert.equal(await s.setCuratedActive('does-not-exist', true), false)
  assert.equal(s.isCuratedActive('does-not-exist'), false)
})

test('activating curated is neither a message nor presence: no clock moves and no record is written', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('finn', 'Finn', t0)
  await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, t0 + 1000)
  await s.markAdminSeen(sess.sessionId, t0 + 1500)
  const before = { ...s.getMeta(sess.sessionId) }

  // Long after the 1-day window would have closed, so if this bumped the
  // activity clock the session would wrongly read as resumable below.
  await s.setCuratedActive(sess.sessionId, true)
  await s.setCuratedActive(sess.sessionId, false)

  const after = s.getMeta(sess.sessionId)
  assert.equal(after.lastActivityAt, before.lastActivityAt)
  assert.equal(after.lastGuestMsgAt, before.lastGuestMsgAt)
  assert.equal(after.lastAdminMsgAt, before.lastAdminMsgAt)
  assert.equal(after.guestSeenAt, before.guestSeenAt)
  assert.equal(after.adminSeenAt, before.adminSeenAt)

  const msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs.length, 1) // no synthetic "curated on" message in the transcript
  assert.equal(msgs[0].text, 'hi')
  assert.equal(s.activeSessionFor('finn', t0 + RESUME_WINDOW + 2000), null) // not kept alive
})

test('blob id guard accepts sha256 and legacy UUID, refuses traversal, and an oversize upload leaves nothing behind', async () => {
  const b = await tmpBlobs()
  const meta = await b.write(Readable.from([Buffer.from('GIF89a-bytes')]), { mime: 'image/gif', name: 'x.gif' })
  assert.match(meta.blobId, /^[0-9a-f]{64}$/)
  assert.equal((await b.read(meta.blobId)).mime, 'image/gif')

  // A blob written by an earlier version still resolves - accepting the legacy
  // shape is why no file on disk needed migrating.
  const legacy = crypto.randomUUID()
  await fs.writeFile(path.join(b.dir, `${legacy}.png`), 'OLD')
  assert.equal((await b.read(legacy)).mime, 'image/png')

  for (const bad of [
    '../../etc/passwd', 'a/b', `../${legacy}`, `${meta.blobId}/../${legacy}`,
    meta.blobId.toUpperCase(), meta.blobId.slice(0, 63), '', 'not-a-uuid', 42, null, undefined,
  ]) {
    assert.equal(await b.read(bad), null)
  }

  const before = (await fs.readdir(b.dir)).sort()
  await assert.rejects(
    b.write(Readable.from([Buffer.alloc(MAX_BYTES + 1)]), { mime: 'image/gif', name: 'big.gif' }),
    (e) => e instanceof TooLarge,
  )
  // Neither a leftover .tmp- file nor a target: the hash is only known at the
  // end, so a rejected upload never named a target in the first place.
  assert.deepEqual((await fs.readdir(b.dir)).sort(), before)
})

test('the two axes are independent: archiving one send spares the catalogue and other sends, retiring a gif spares past sends', async () => {
  const s = await tmpStore()
  const b = await tmpBlobs()
  const c = await tmpCatalogue()
  const bytes = () => Readable.from([Buffer.from('GIF89a-shared')])
  const sent1 = await b.write(bytes(), { mime: 'image/gif', name: 'nod.gif' })
  const sent2 = await b.write(bytes(), { mime: 'image/gif', name: 'nod.gif' }) // same gif, sent again
  const entry = await c.add({ blobId: sent1.blobId, set: GENERAL, by: 'guest', mime: 'image/gif', size: sent1.size, name: 'nod.gif', now: 1000 })

  const sess = await s.createSession('mia', 'Mia', 1000)
  await s.append(sess.sessionId, { from: 'guest', text: '', attachments: [sent1] }, 1001)
  await s.append(sess.sessionId, { from: 'admin', text: '', attachments: [sent2] }, 1002)

  // Axis 1: archive one send. The tombstone is keyed on the per-send ref id, so
  // it cannot reach the other send that shares the bytes, nor the catalogue.
  await s.archiveAttachment(sess.sessionId, sent1.id, 'guest', 1003)
  let msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs[0].attachments[0].archived, true)
  assert.equal(msgs[1].attachments[0].archived, undefined) // other send untouched
  assert.equal((await c.get(entry.gifId)).gifId, entry.gifId)
  assert.equal((await c.list()).length, 1)
  assert.ok(await b.read(sent1.blobId)) // shared bytes retained

  // Axis 2: retire the catalogue entry. It leaves the picker; both sends keep
  // rendering, because a send holds its own ref and never consults the
  // catalogue again.
  await c.retire(entry.gifId, 1004)
  assert.deepEqual(await c.list(), [])
  assert.equal(await c.get(entry.gifId), null)
  msgs = await s.getSession(sess.sessionId)
  assert.equal(msgs.length, 2)
  assert.equal(msgs[1].attachments[0].blobId, sent1.blobId)
  assert.ok(await b.read(sent1.blobId))
})

// --- gif set scoping (end-to-end over real WebSockets) -----------------------
// Scoping is the whole security story of the curated set, and it lives in the
// WS handlers, not in any module - which sets a caller is entitled to depends
// on their token's role and, for a guest, on their own thread's flag. So these
// drive the real server over real sockets.

// Seed a gif into a running server's data dir, the way `npm run gifs import`
// would: bytes into the blob store, an entry into the catalogue.
async function seedGif(dataDir, { set, bytes, name }) {
  const b = await new BlobStore(dataDir).init()
  const c = await new GifCatalogue(dataDir).init()
  const meta = await b.write(Readable.from([Buffer.from(bytes)]), { mime: 'image/gif', name })
  return c.add({ blobId: meta.blobId, set, by: 'cli', mime: 'image/gif', size: meta.size, name, now: Date.now() })
}

// Like wsOpen, but records every inbound frame. The listener is attached before
// the socket opens so the unprompted history/inbox push is never missed.
async function wsWatch(base, token) {
  const { WebSocket } = await import('ws')
  const ws = new WebSocket(base.replace('http', 'ws') + `/ws?token=${token}`)
  const seen = []
  ws.on('message', (raw) => { try { seen.push(JSON.parse(raw)) } catch { /* ignore */ } })
  await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej) })
  return { ws, seen, last: (type) => [...seen].reverse().find((f) => f.type === type) }
}

test('curated is scoped on read AND on write: a guest cannot see or send it until the admin switches it on for their thread', async () => {
  await withServer(async (base, dataDir) => {
    const gen = await seedGif(dataDir, { set: GENERAL, bytes: 'GIF89a-general', name: 'wave.gif' })
    const cur = await seedGif(dataDir, { set: CURATED, bytes: 'GIF89a-curated', name: 'inside.gif' })

    const g = await guestAuth(base, 'gif-guest')
    const a = await adminAuth(base)
    const guest = await wsWatch(base, g.token)
    const admin = await wsWatch(base, a.token)
    await settle()
    assert.equal(guest.last('history').curatedActive, false)

    // Read side, off: the curated KEY is absent, not present and empty - the
    // picker draws one tab per key, so there is no seam hinting at a shelf.
    guest.ws.send(JSON.stringify({ type: 'gifs' }))
    await settle()
    assert.deepEqual(guest.last('gifs').general.map((x) => x.gifId), [gen.gifId])
    assert.equal('curated' in guest.last('gifs'), false)

    // The admin owns both shelves and always sees both.
    admin.ws.send(JSON.stringify({ type: 'gifs' }))
    await settle()
    assert.deepEqual(admin.last('gifs').curated.map((x) => x.gifId), [cur.gifId])

    // Write side, off: a modified client that kept the gifId from somewhere is
    // refused, with nothing appended and nothing broadcast.
    let before = guest.seen.length
    guest.ws.send(JSON.stringify({ type: 'send', gifId: cur.gifId }))
    await settle()
    assert.equal(guest.seen.length, before)
    assert.equal(guest.last('message'), undefined)

    // Admin switches it on for this thread.
    admin.ws.send(JSON.stringify({ type: 'curated', sessionId: g.sessionId, active: true }))
    await settle()
    assert.deepEqual(guest.last('gifs').curated.map((x) => x.gifId), [cur.gifId]) // pushed, unasked
    assert.equal(guest.last('history').curatedActive, true)

    // The same send now lands, with the ref built server-side from the catalogue.
    guest.ws.send(JSON.stringify({ type: 'send', gifId: cur.gifId }))
    await settle()
    const msg = guest.last('message').message
    assert.equal(msg.attachments.length, 1)
    assert.equal(msg.attachments[0].blobId, cur.blobId)
    assert.equal(msg.attachments[0].mime, 'image/gif')
    assert.notEqual(msg.attachments[0].id, cur.gifId)  // fresh per-send ref id
    assert.notEqual(msg.attachments[0].id, cur.blobId)

    // Switching it back off closes both doors again.
    admin.ws.send(JSON.stringify({ type: 'curated', sessionId: g.sessionId, active: false }))
    await settle()
    assert.equal('curated' in guest.last('gifs'), false)
    assert.equal(guest.last('history').curatedActive, false)
    before = guest.seen.length
    guest.ws.send(JSON.stringify({ type: 'send', gifId: cur.gifId }))
    await settle()
    assert.equal(guest.seen.length, before) // refused: not even a frame

    guest.ws.close(); admin.ws.close()
  })
})

test('a guest cannot activate curated, and cannot aim a gifs request at another thread', async () => {
  await withServer(async (base, dataDir) => {
    const cur = await seedGif(dataDir, { set: CURATED, bytes: 'GIF89a-curated', name: 'inside.gif' })
    const sam = await guestAuth(base, 'sam-gif')
    const zoe = await guestAuth(base, 'zoe-gif')
    const a = await adminAuth(base)
    const samWs = await wsWatch(base, sam.token)
    const admin = await wsWatch(base, a.token)
    await settle()

    // The guest asks to switch it on for their own thread. The guest handler has
    // no 'curated' case at all, so this falls off the end: nothing written.
    samWs.ws.send(JSON.stringify({ type: 'curated', sessionId: sam.sessionId, active: true }))
    await settle()
    samWs.ws.send(JSON.stringify({ type: 'gifs' }))
    await settle()
    assert.equal('curated' in samWs.last('gifs'), false)
    assert.equal(samWs.last('history').curatedActive, false)

    // Admin activates it for ZOE's thread only.
    admin.ws.send(JSON.stringify({ type: 'curated', sessionId: zoe.sessionId, active: true }))
    await settle()

    // Sam asks again, this time naming zoe's session in the payload. Scoping
    // comes from the token, so the payload field is ignored outright.
    samWs.ws.send(JSON.stringify({ type: 'gifs', sessionId: zoe.sessionId }))
    await settle()
    assert.equal('curated' in samWs.last('gifs'), false)
    // ...and the write side agrees: the curated check is against sam's thread.
    const before = samWs.seen.length
    samWs.ws.send(JSON.stringify({ type: 'send', gifId: cur.gifId, sessionId: zoe.sessionId }))
    await settle()
    assert.equal(samWs.seen.length, before)

    // Zoe, whose thread WAS activated, does see it - so the negatives above are
    // scoping working, not the feature being broken.
    const zoeWs = await wsWatch(base, zoe.token)
    await settle()
    assert.equal(zoeWs.last('history').curatedActive, true)
    zoeWs.ws.send(JSON.stringify({ type: 'gifs' }))
    await settle()
    assert.deepEqual(zoeWs.last('gifs').curated.map((x) => x.gifId), [cur.gifId])

    samWs.ws.close(); zoeWs.ws.close(); admin.ws.close()
  })
})

test('toggling curated with the guest away lights no cover-site signal', async () => {
  // The failure this guards: if setCuratedActive bumped lastAdminMsgAt (the
  // obvious "mark the thread active" reflex), flipping a shelf on for an absent
  // guest would turn the search icon green on the public job board - a signal
  // saying "you have mail" when nobody wrote anything.
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    await settle()
    admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId })) // clears unopened
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })

    admin.ws.send(JSON.stringify({ type: 'curated', sessionId: g.sessionId, active: true }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'switching a gif shelf on is not a message')

    admin.ws.send(JSON.stringify({ type: 'curated', sessionId: g.sessionId, active: false }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    admin.ws.close()
  })
})

// --- replies: the quote snapshot -------------------------------------------
// The snapshot is built server-side and denormalised onto the reply's record.
// These guard the two properties that follow from that: it cannot be dictated by
// the sender, and an id that resolves to nothing costs the QUOTE, never the
// message.

const replyOf = (msgs, text) => msgs.find((m) => m.text === text)

test('a reply stores a server-built quote snapshot, flattened and bounded', async () => {
  const store = await tmpStore()
  const s = await store.createSession('kim', 'Kim', 1000)
  const long = 'a'.repeat(REPLY_EXCERPT_MAX + 50)
  const orig = await store.append(s.sessionId, { from: 'guest', text: `line one\n\n  line  two ${long}` }, 1000)

  const snap = await store.replySnapshot([s.sessionId], orig.id)
  assert.equal(snap.id, orig.id)
  assert.equal(snap.from, 'guest')
  assert.equal(snap.media, false)
  assert.equal(snap.excerpt.length, REPLY_EXCERPT_MAX)
  assert.equal(snap.excerpt.startsWith('line one line two '), true, 'whitespace is flattened')
  assert.equal(/\n/.test(snap.excerpt), false)

  const reply = await store.append(s.sessionId, { from: 'admin', text: 'got it', replyTo: snap }, 2000)
  assert.deepEqual(reply.replyTo, snap)
  const back = await store.getSession(s.sessionId)
  assert.deepEqual(replyOf(back, 'got it').replyTo, snap, 'survives the JSONL round trip')
})

test('quoting an attachment-only message gives an empty excerpt with media:true', async () => {
  const store = await tmpStore()
  const s = await store.createSession('kim', 'Kim', 1000)
  const photo = await store.append(s.sessionId, {
    from: 'guest', text: '', attachments: [{ id: 'att-1', kind: 'image', blobId: 'b1' }],
  }, 1000)

  const snap = await store.replySnapshot([s.sessionId], photo.id)
  assert.equal(snap.excerpt, '')
  assert.equal(snap.media, true, 'so the UI can say "Photo" instead of rendering an empty quote')
})

test('an unresolvable replyToId drops the quote and keeps the message', async () => {
  const store = await tmpStore()
  const s = await store.createSession('kim', 'Kim', 1000)

  assert.equal(await store.replySnapshot([s.sessionId], 'no-such-message'), null)
  assert.equal(await store.replySnapshot([s.sessionId], undefined), null)

  // What the send path then does with that null: append anyway.
  const rec = await store.append(s.sessionId, { from: 'guest', text: 'still sent', replyTo: null }, 2000)
  assert.equal(rec.replyTo, null)
  assert.equal(rec.text, 'still sent')
})

test('replySnapshot cannot reach outside the sessions it is given', async () => {
  const store = await tmpStore()
  const a = await store.createSession('kim', 'Kim', 1000)
  const b = await store.createSession('lee', 'Lee', 1000)
  const mine = await store.append(a.sessionId, { from: 'guest', text: 'private' }, 1000)

  assert.equal(await store.replySnapshot([b.sessionId], mine.id), null,
    'the lookup is scoped to the list the caller passed, so another thread cannot be quoted')
  assert.notEqual(await store.replySnapshot([a.sessionId], mine.id), null)
})

test('messages written before replies existed still load', async () => {
  const store = await tmpStore()
  const s = await store.createSession('kim', 'Kim', 1000)
  // Hand-write a record with no replyTo key at all, as older versions did.
  await fs.appendFile(path.join(store.dir, `${s.sessionId}.jsonl`),
    JSON.stringify({ id: 'old-1', sessionId: s.sessionId, from: 'admin', text: 'from before', attachments: [], ts: 500 }) + '\n')

  const msgs = await store.getSession(s.sessionId)
  assert.equal(msgs.length, 1)
  assert.equal(msgs[0].text, 'from before')
  assert.equal(msgs[0].replyTo, undefined, 'absent, not invented - the UI renders no quote')
})

test('a reply is an ordinary message for presence, signals, and resumability', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    await settle()
    admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()

    const guest = await wsWatch(base, g.token)
    await settle()
    guest.ws.send(JSON.stringify({ type: 'send', text: 'the question' }))
    await settle()
    const question = admin.last('message').message
    guest.ws.close() // guest walks away, so an admin reply must light the search icon
    await settle()

    admin.ws.send(JSON.stringify({
      type: 'send', sessionId: g.sessionId, text: 'the answer', replyToId: question.id,
    }))
    await settle()

    const reply = admin.last('message').message
    assert.equal(reply.replyTo.id, question.id)
    assert.equal(reply.replyTo.excerpt, 'the question')
    assert.equal(reply.replyTo.from, 'guest')
    assert.deepEqual(await signals(base), { search: true, briefcase: false },
      'a reply raises the same unread signal any other message would')
    admin.ws.close()
  })
})

test('the quote comes from the stored message, never from the sender payload', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'kim')
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    const guest = await wsWatch(base, g.token)
    await settle()

    guest.ws.send(JSON.stringify({ type: 'send', text: 'what I really said' }))
    await settle()
    const orig = guest.last('message').message

    // A modified client tries to dictate the quote: forged text, forged author,
    // and an id pointing at a real message. Only the id is honoured.
    guest.ws.send(JSON.stringify({
      type: 'send',
      text: 'see above',
      replyToId: orig.id,
      replyTo: { id: orig.id, from: 'admin', excerpt: 'words I never wrote', media: true },
    }))
    await settle()

    const reply = guest.last('message').message
    assert.equal(reply.replyTo.excerpt, 'what I really said')
    assert.equal(reply.replyTo.from, 'guest')
    assert.equal(reply.replyTo.media, false)
    guest.ws.close(); admin.ws.close()
  })
})

test('a guest cannot quote another thread, and a reply can still carry an attachment', async () => {
  await withServer(async (base, dataDir) => {
    const gif = await seedGif(dataDir, { set: GENERAL, bytes: 'GIF89a-reply', name: 'nod.gif' })
    const kim = await guestAuth(base, 'kim')
    const lee = await guestAuth(base, 'lee')
    const kimWs = await wsWatch(base, kim.token)
    const leeWs = await wsWatch(base, lee.token)
    await settle()

    leeWs.ws.send(JSON.stringify({ type: 'send', text: "lee's business" }))
    await settle()
    const leeMsg = leeWs.last('message').message

    // Kim names lee's message id. The lookup runs against kim's own session, so
    // it finds nothing: the quote is dropped and the message still arrives.
    kimWs.ws.send(JSON.stringify({ type: 'send', text: 'nosy', replyToId: leeMsg.id }))
    await settle()
    const nosy = kimWs.last('message').message
    assert.equal(nosy.text, 'nosy')
    assert.equal(nosy.replyTo, null)

    // A gif reply in kim's own thread: both the quote and the resolved ref.
    kimWs.ws.send(JSON.stringify({ type: 'send', gifId: gif.gifId, replyToId: nosy.id }))
    await settle()
    const gifReply = kimWs.last('message').message
    assert.equal(gifReply.replyTo.id, nosy.id)
    assert.equal(gifReply.replyTo.excerpt, 'nosy')
    assert.equal(gifReply.attachments.length, 1)
    assert.equal(gifReply.attachments[0].blobId, gif.blobId)
    kimWs.ws.close(); leeWs.ws.close()
  })
})

// The full-screen viewer is browser-only: no server surface, no store record,
// nothing over the WS, and this repo has no UI test harness. Asserting on
// jsdom-rendered markup would test React, not the three properties that matter,
// each of which is about the browser's own behaviour. So it is verified by hand,
// and the walkthrough lives here where the rest of the checks are:
//
//   1. Open any thread with a photo or gif in it, with curated OFF - the viewer
//      is no longer gated on it. Tap the image: it fills the screen.
//   2. The URL bar must be unchanged - no #hash, no new path, no new tab - and
//      the network panel must show no new request, because the overlay reuses
//      the src the thumbnail already cached.
//   3. Long-press the full-screen image on a phone: no "Save image" sheet.
//   4. Close it three ways: the ✕, the Escape key, a tap on the backdrop.
//   5. Tap the 🗑 on an image instead: the attachment is removed and the viewer
//      does NOT open behind the change.
//   6. Reopen it and walk away. Past IDLE_MS (2 min) the client locks itself:
//      the viewer AND the chat must both vanish, leaving the job board with
//      nothing on top of it. This is intended - a long watch is exactly the
//      case the idle timer exists for, so no keep-alive was added.
test('full-screen viewer is verified by hand in a browser, not asserted here', { skip: 'see the walkthrough comment above; no UI test harness in this repo' }, () => {})

// The keyboard is browser-only for the same reasons, and it has to be a real
// phone: a desktop browser has no software keyboard, so the visual viewport
// never shrinks and none of this can go wrong there. On an actual phone, in
// portrait:
//
//   1. Tap the message field. The composer must end up sitting on the keyboard,
//      with the chat header still visible at the top. No band of job board
//      anywhere, not even for the moment the keyboard slides in.
//   2. Nothing may zoom. If the page gets wider and starts scrolling sideways,
//      a field is under 16px again.
//   3. Type and send, three times, without tapping the field in between. The
//      keyboard must stay up the whole time.
//   4. Send with the keyboard's own Enter key too: same thing.
//   5. Swipe the keyboard down. The chat must grow back to the full screen.
//   6. Close the chat. The job board must be where you left it, at the scroll
//      position it had before the passcode overlay opened.
//   7. Repeat on the admin side, including with the thread list open: the
//      slide-over and its backdrop stop at the keyboard, not behind it.
test('the phone keyboard is verified by hand on a phone, not asserted here', { skip: 'see the walkthrough comment above; needs a real software keyboard' }, () => {})

test('rate limiter refuses after max attempts in window', () => {
  const rl = new RateLimiter({ max: 3, windowMs: 1000 })
  assert.equal(rl.allow('ip', 0), true)
  assert.equal(rl.allow('ip', 1), true)
  assert.equal(rl.allow('ip', 2), true)
  assert.equal(rl.allow('ip', 3), false)      // 4th within window blocked
  assert.equal(rl.allow('ip', 1500), true)    // window elapsed, allowed again
})

// --- Signal lamps -----------------------------------------------------------
// The lamps are the only unauthenticated write in the service, so the checks
// below are mostly about boundaries: that an anonymous tap works, that anything
// other than the three known keys looks like no feature at all, and that none of
// it can reach the chat.

async function tmpLamps() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lamps-'))
  return new LampStore(dir).init()
}

// Reads the injected lamp bits the way a browser would - a separate helper from
// signals() above so the existing deepEqual assertions keep their exact shape.
async function lampMeta(base) {
  const html = await fetch(base + '/').then((r) => r.text())
  return {
    blue: /name="x-c" content="true"/.test(html),
    pink: /name="x-d" content="true"/.test(html),
    red: /name="x-e" content="true"/.test(html),
  }
}

const prefsGet = (base) => fetch(base + '/api/prefs').then((r) => r.json())

const prefsPost = (base, k, v) => fetch(base + '/api/prefs', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ k, v }),
})

test('lamps start off, record each flip, and survive a restart', async () => {
  const l = await tmpLamps()
  assert.deepEqual(l.list(), { blue: false, pink: false, red: false })

  assert.deepEqual(await l.set(BLUE, true, 1000), { blue: true, pink: false, red: false })
  assert.deepEqual(await l.set(PINK, true, 2000), { blue: true, pink: true, red: false })
  assert.deepEqual(await l.set(BLUE, false, 3000), { blue: false, pink: true, red: false })

  // Newest first, one row per actual change.
  assert.deepEqual(await l.history(), [
    { lamp: BLUE, on: false, ts: 3000 },
    { lamp: PINK, on: true, ts: 2000 },
    { lamp: BLUE, on: true, ts: 1000 },
  ])

  const reloaded = await new LampStore(l.dir).init()
  assert.deepEqual(reloaded.list(), { blue: false, pink: true, red: false })
})

test('a tap that changes nothing is not written down', async () => {
  const l = await tmpLamps()
  await l.set(BLUE, true, 1000)
  // Someone idly tapping an already-lit dot, twice.
  assert.deepEqual(await l.set(BLUE, true, 2000), { blue: true, pink: false, red: false })
  assert.deepEqual(await l.set(BLUE, true, 3000), { blue: true, pink: false, red: false })
  const rows = await l.history()
  assert.equal(rows.length, 1, 'the log is a history of transitions, not of taps')
  assert.equal(rows[0].ts, 1000)
})

test('an unknown lamp is refused and writes nothing at all', async () => {
  const l = await tmpLamps()
  assert.equal(await l.set('green', true, 1000), null)
  assert.deepEqual(l.list(), { blue: false, pink: false, red: false })
  assert.deepEqual(await l.history(), [])
  assert.equal(lampFromWire('c'), BLUE)
  assert.equal(lampFromWire('d'), PINK)
  assert.equal(lampFromWire('a'), null, 'the unread-signal letters are not lamp keys')
  assert.equal(lampFromWire('__proto__'), null, 'prototype keys are not lamps either')
})

test('losing lamps.json costs nothing: state rebuilds from the log', async () => {
  const l = await tmpLamps()
  await l.set(BLUE, true, 1000)
  await l.set(PINK, true, 2000)
  await l.set(PINK, false, 3000)
  await fs.rm(l.statePath)                       // the cache, not the record
  const reloaded = await new LampStore(l.dir).init()
  assert.deepEqual(reloaded.list(), { blue: true, pink: false, red: false })
})

test('one corrupt lamp log row costs that row and nothing else', async () => {
  const l = await tmpLamps()
  await l.set(BLUE, true, 1000)
  await fs.appendFile(l.logPath, '{not json\n')
  await fs.appendFile(l.logPath, JSON.stringify({ lamp: PINK, on: true, ts: 2000 }) + '\n')
  await fs.rm(l.statePath)
  const reloaded = await new LampStore(l.dir).init()
  assert.deepEqual(reloaded.list(), { blue: true, pink: true, red: false })
  assert.equal((await reloaded.history()).length, 2)
})

test('anyone can flip a lamp with no token, and everyone sees the same bits', async () => {
  await withServer(async (base) => {
    assert.deepEqual(await prefsGet(base), { c: false, d: false, e: false })
    assert.deepEqual(await lampMeta(base), { blue: false, pink: false, red: false })

    // No Authorization header anywhere in this test: that is the feature.
    const r = await prefsPost(base, 'c', true)
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { c: true, d: false, e: false },
      'the response is the authoritative state, not an ack')

    assert.deepEqual(await prefsGet(base), { c: true, d: false, e: false })
    // A visitor who has never made a request still gets the state in the page.
    assert.deepEqual(await lampMeta(base), { blue: true, pink: false, red: false })

    await prefsPost(base, 'd', true)
    assert.deepEqual(await lampMeta(base), { blue: true, pink: true, red: false })

    // The same person can turn off a lamp the other person lit - no ownership.
    await prefsPost(base, 'd', false)
    assert.deepEqual(await prefsGet(base), { c: true, d: false, e: false })
  })
})

test('the lamp endpoint 404s anything that is not one of the three bits', async () => {
  await withServer(async (base) => {
    await prefsPost(base, 'c', true)

    for (const [k, v] of [
      ['a', true],          // an unread-signal letter, not a lamp
      ['h', true],          // probing for another lamp
      ['f', false],         // a cover tap is `true` or it is nothing
      ['g', 'true'],
      ['c', 'true'],        // a string, not a boolean
      ['c', 1],
      ['c', null],
      [undefined, true],
      ['__proto__', true],
    ]) {
      const r = await prefsPost(base, k, v)
      assert.equal(r.status, 404, `k=${String(k)} v=${String(v)} must look like no feature`)
    }

    // Nothing above was written.
    assert.deepEqual(await prefsGet(base), { c: true, d: false, e: false })

    // A wrong method on the right path is not special-cased: it falls through
    // to the same SPA fallback any unknown path gets, byte for byte. Asserting
    // the pair rather than a status code is the point - the thing being checked
    // is that /api/prefs cannot be distinguished from a path that does not
    // exist, and the fallback happens to answer 200 with index.html.
    const [onPrefs, onNothing] = await Promise.all([
      fetch(base + '/api/prefs', { method: 'DELETE' }),
      fetch(base + '/api/nothing-here', { method: 'DELETE' }),
    ])
    assert.equal(onPrefs.status, onNothing.status)
    assert.equal(await onPrefs.text(), await onNothing.text())
  })
})

test('the red header is a shared bit: set by anyone, in every page, until someone clears it', async () => {
  await withServer(async (base) => {
    assert.deepEqual(await lampMeta(base), { blue: false, pink: false, red: false })

    const r = await prefsPost(base, 'e', true) // a triple tap on the search button
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { c: false, d: false, e: true })
    // A different visitor, no token, no earlier request: the page arrives red.
    assert.deepEqual(await lampMeta(base), { blue: false, pink: false, red: true })

    // It stays red until somebody - anybody - does it again.
    await prefsPost(base, 'e', false)
    assert.deepEqual(await prefsGet(base), { c: false, d: false, e: false })
    assert.deepEqual(await lampMeta(base), { blue: false, pink: false, red: false })
  })
})

test('the red header survives a restart, and a pre-red lamps.json reads it as off', async () => {
  const l = await tmpLamps()
  await l.set(RED, true, 1000)
  assert.deepEqual((await new LampStore(l.dir).init()).list(), { blue: false, pink: false, red: true })
  await fs.rm(l.statePath) // rebuild from the log alone
  assert.deepEqual((await new LampStore(l.dir).init()).list(), { blue: false, pink: false, red: true })

  // A lamps.json written before the red bit existed has no `red` key.
  const old = await tmpLamps()
  await fs.writeFile(old.statePath, JSON.stringify({ blue: true, pink: false }))
  assert.deepEqual((await new LampStore(old.dir).init()).list(), { blue: true, pink: false, red: false })
  assert.equal(lampFromWire('e'), RED)
})

test('lamps and the chat share nothing: flipping one lights no unread signal', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, g.token)
    await settle()
    gws.close()
    await settle()

    await prefsPost(base, 'c', true)
    await prefsPost(base, 'd', true)

    // The lamps moved; the derived unread bits did not.
    assert.deepEqual(await lampMeta(base), { blue: true, pink: true, red: false })
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'a lamp is not a message and must not read as one')

    // And the lamp state is not reachable as a session.
    const a = await adminAuth(base)
    // wsWatch, not wsOpen plus a listener: the inbox frame is sent the moment
    // the socket connects and can arrive with the handshake, before a listener
    // added afterwards exists - and then this test waited for ever.
    const admin = await wsWatch(base, a.token)
    await settle()
    const inbox = admin.last('inbox').sessions
    assert.equal(inbox.length, 1, 'only the real guest thread')
    assert.equal(inbox[0].nickname, SIGNAL_NICK)
    admin.ws.close()
  })
})

// --- Cover taps -------------------------------------------------------------
// An anonymous POST /api/prefs with k 'f' or 'g' drops one fixed line into the
// designated guest's thread. These go through the running server, because the
// claims that matter (nothing created, nothing steerable, same answer however
// it ends) are about what an outside caller can and cannot observe.

// Pinned so the assertions can name the line; the server otherwise picks one at random.
const TAPPED = { TAP_TEXT: 'I love you' }

const tapPost = (base, k, extra = {}, ip) => fetch(base + '/api/prefs', {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) },
  body: JSON.stringify({ k, v: true, ...extra }),
})

// Admin opens a thread over the socket and reads what the server says is in it.
async function adminReads(base, sessionId) {
  const a = await adminAuth(base)
  const admin = await wsWatch(base, a.token)
  await settle()
  admin.ws.send(JSON.stringify({ type: 'open', sessionId }))
  await settle()
  const messages = admin.last('history').messages
  admin.ws.close()
  return messages
}

test('a quiet append adds the line and moves no clock, so it cannot revive a stale thread', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('sam', 'Sam', t0)
  await s.append(sess.sessionId, { from: 'guest', text: 'hi' }, t0 + 1)
  const before = { ...s.getMeta(sess.sessionId) }

  // Two days on the thread is past its window: a sign-in would start a new one.
  const later = t0 + 2 * RESUME_WINDOW
  assert.equal(s.activeSessionFor('sam', later), null)

  // This is the write the cover tap makes, from either side.
  await s.append(sess.sessionId, { from: 'admin', text: 'x', via: 'cover' }, later, { quiet: true })
  await s.append(sess.sessionId, { from: 'guest', text: 'y', via: 'cover' }, later, { quiet: true })

  assert.deepEqual(s.getMeta(sess.sessionId), before, 'no activity time, no last-message time')
  assert.equal(s.activeSessionFor('sam', later), null, 'still not resumable')
  const msgs = await s.getSession(sess.sessionId)
  assert.deepEqual(msgs.map((m) => m.via), [undefined, 'cover', 'cover'], 'the lines are there, marked')
})

test('cover tap f: lands in the absent guest thread as guest, marked via cover, lights no signal', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, g.token)
    await settle()
    gws.close() // guest gone, admin never connected
    await settle()
    const before = await prefsGet(base)

    const r = await tapPost(base, 'f')
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), before, 'the answer is just the lamp state')

    await settle() // the answer goes out before the write happens
    // A tap moves no clock, so it lights nothing on the cover site: otherwise
    // a stranger could tap and reload to learn whether a thread exists.
    assert.deepEqual(await signals(base), { search: false, briefcase: false })

    const msgs = await adminReads(base, g.sessionId)
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].from, 'guest')
    assert.equal(msgs[0].text, 'I love you')
    assert.equal(msgs[0].via, 'cover')
  }, TAPPED)
})

test('cover tap g: lands as admin, marked via cover, lights no signal', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, g.token)
    await settle()
    gws.close()
    await settle()
    const before = await prefsGet(base)

    const r = await tapPost(base, 'g')
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), before)
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })

    const msgs = await adminReads(base, g.sessionId)
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].from, 'admin')
    assert.equal(msgs[0].text, 'I love you')
    assert.equal(msgs[0].via, 'cover')
  }, TAPPED)
})

test('cover tap with both sides live: arrives as a message frame on both sockets and lights nothing', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const guest = await wsWatch(base, g.token)
    const admin = await wsWatch(base, a.token)
    await settle()
    admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()

    assert.equal((await tapPost(base, 'f')).status, 200)
    await settle()
    assert.equal((await tapPost(base, 'g')).status, 200)
    await settle()

    for (const [who, side] of [['guest', guest], ['admin', admin]]) {
      const frames = side.seen.filter((f) => f.type === 'message')
      assert.deepEqual(frames.map((f) => [f.message.from, f.message.text, f.message.via]),
        [['guest', 'I love you', 'cover'], ['admin', 'I love you', 'cover']],
        `${who} socket got both taps live`)
    }
    // Delivered to someone looking, so nothing is left unread.
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    guest.ws.close(); admin.ws.close()
  }, TAPPED)
})

test('cover tap with no thread for the guest: same answer, nothing is created, other threads untouched', async () => {
  await withServer(async (base) => {
    const before = await prefsGet(base)
    for (const k of ['f', 'g']) {
      const r = await tapPost(base, k)
      assert.equal(r.status, 200)
      assert.deepEqual(await r.json(), before, 'identical body whether or not a thread exists')
    }

    // An anonymous request must not make the store grow a session.
    await settle()
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    await settle()
    assert.deepEqual(admin.last('inbox').sessions, [])
    assert.deepEqual(await signals(base), { search: false, briefcase: false })

    // A thread for somebody else is not the designated one and stays empty.
    const other = await guestAuth(base, 'not-sam')
    assert.equal((await tapPost(base, 'f', {}, '10.0.0.9')).status, 200)
    await settle()
    admin.ws.close()
    assert.deepEqual(await adminReads(base, other.sessionId), [])
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
  }, TAPPED)
})

test('cover tap takes nothing from the request: extra fields cannot change the text or the thread', async () => {
  await withServer(async (base) => {
    const other = await guestAuth(base, 'someone-else')
    const sam = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, sam.token)
    await settle()
    gws.close()
    await settle()

    const r = await tapPost(base, 'f', {
      text: 'send money', sessionId: other.sessionId, nickname: 'someone-else', from: 'admin',
      via: 'chat', attachments: [{ x: 1 }], replyTo: 'm1',
    })
    assert.equal(r.status, 200)
    await settle()

    const inSam = await adminReads(base, sam.sessionId)
    assert.equal(inSam.length, 1)
    assert.equal(inSam[0].text, 'I love you')
    assert.equal(inSam[0].from, 'guest', 'the key decides the side, not the body')
    assert.equal(inSam[0].via, 'cover')
    assert.deepEqual(inSam[0].attachments, [])
    assert.deepEqual(await adminReads(base, other.sessionId), [], 'the named session got nothing')
  }, TAPPED)
})

test('cover tap rate limit: the 5th tap from one client answers the same but is not stored', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const before = await prefsGet(base)
    const bodies = []
    for (let i = 0; i < 5; i++) {
      const r = await tapPost(base, 'f', {}, '203.0.113.7')
      assert.equal(r.status, 200, `tap ${i + 1} still answers 200`)
      bodies.push(await r.json())
    }
    for (const b of bodies) assert.deepEqual(b, before, 'over the limit is indistinguishable from under it')
    await settle()
    assert.equal((await adminReads(base, g.sessionId)).length, 4)

    // A different client is a different budget.
    assert.equal((await tapPost(base, 'f', {}, '203.0.113.8')).status, 200)
    await settle()
    assert.equal((await adminReads(base, g.sessionId)).length, 5)
  }, TAPPED)
})

test('cover tap hourly ceiling: 20 in total no matter how many client addresses are claimed', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const before = await prefsGet(base)
    // Lying about x-forwarded-for gets a fresh per-client budget each time, so
    // only the shared ceiling can stop this.
    // (x-forwarded-for is honoured here because the test connects over loopback.)
    for (let i = 0; i < 25; i++) {
      const r = await tapPost(base, i % 2 ? 'g' : 'f', {}, `198.51.100.${i}`)
      assert.equal(r.status, 200)
      assert.deepEqual(await r.json(), before)
    }
    await settle()
    assert.equal((await adminReads(base, g.sessionId)).length, 20)
  }, TAPPED)
})

test('an ordinary typed message has no via, and a client cannot set one over the socket', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const guest = await wsWatch(base, g.token)
    const admin = await wsWatch(base, a.token)
    await settle()
    admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()

    guest.ws.send(JSON.stringify({ type: 'send', text: 'typed by guest' }))
    guest.ws.send(JSON.stringify({ type: 'send', text: 'forged by guest', via: 'cover' }))
    admin.ws.send(JSON.stringify({ type: 'send', sessionId: g.sessionId, text: 'forged by admin', via: 'cover' }))
    await settle()

    // Both what was broadcast live and what a fresh read returns.
    const live = admin.seen.filter((f) => f.type === 'message').map((f) => f.message)
    assert.equal(live.length, 3)
    for (const m of live) assert.equal('via' in m, false, `"${m.text}" carries no via live`)

    const stored = await adminReads(base, g.sessionId)
    assert.deepEqual(stored.map((m) => m.text), ['typed by guest', 'forged by guest', 'forged by admin'])
    for (const m of stored) assert.equal('via' in m, false, `"${m.text}" carries no via at rest`)
    guest.ws.close(); admin.ws.close()
  }, TAPPED)
})

test('cover tap does not light a signal or revive a thread even when someone is watching it come in', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, g.token)
    await settle()
    gws.close()
    await settle()
    for (const k of ['f', 'g', 'f']) await tapPost(base, k, {}, `192.0.2.${k.charCodeAt(0)}`)
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    await settle()
    // No clock moved, so the inbox row shows no unread for either side.
    const row = admin.last('inbox').sessions.find((x) => x.sessionId === g.sessionId)
    assert.ok(row, 'the thread is still there')
    admin.ws.close()
  }, TAPPED)
})

test('a body that is null, an array, a string or a number never crashes the server', async () => {
  await withServer(async (base) => {
    let n = 0
    for (const path of ['/api/prefs', '/api/auth', '/api/admin/auth']) {
      for (const raw of ['null', '[1,2]', '"hi"', '42', 'true']) {
        // Own client key per probe: the auth routes allow five a minute each.
        const r = await fetch(base + path, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${++n}` },
          body: raw,
        })
        assert.equal(r.status, 404, `${path} with body ${raw} answers like no feature`)
      }
    }
    // Still serving, and still serving real traffic.
    assert.equal((await fetch(base + '/api/prefs')).status, 200)
    const g = await guestAuth(base, SIGNAL_NICK)
    assert.ok(g.token, 'sign-in still works afterwards')
  })
})

test('cover tap text is picked by the server from its own list; the request cannot choose', async () => {
  const LINES = ['one', 'two', 'three']
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    // 12 taps, each from its own client key (loopback, so x-forwarded-for counts).
    for (let i = 0; i < 12; i++) {
      assert.equal((await tapPost(base, 'f', { text: 'two', tapText: 'two', index: 1, TAP_TEXT: 'two' }, `192.0.2.${i + 1}`)).status, 200)
    }
    await settle()
    const msgs = await adminReads(base, g.sessionId)
    assert.equal(msgs.length, 12)
    for (const m of msgs) assert.ok(LINES.includes(m.text), `"${m.text}" is one of the server's lines`)
    assert.ok(msgs.every((m) => m.via === 'cover' && m.from === 'guest'))
    // 12 draws from 3 lines all landing on the one the caller asked for is
    // (1/3)^11, so seeing every line be 'two' would mean the request chose.
    assert.ok(new Set(msgs.map((m) => m.text)).size > 1, 'the server varies it, the caller does not')
  }, { TAP_TEXT: 'one|two|three' })
})

test('cover tap with TAP_TEXT unset still sends one of the built-in lines, never anything from the request', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    await tapPost(base, 'g', { text: 'send money' })
    await settle()
    const msgs = await adminReads(base, g.sessionId)
    assert.equal(msgs.length, 1)
    assert.ok(msgs[0].text && msgs[0].text !== 'send money')
    assert.equal(msgs[0].via, 'cover')
  }, { TAP_TEXT: '' })
})

// --- Cover notes ------------------------------------------------------------
// One typed message into the designated guest's thread, sent through the two
// auth routes without a token. Proved the same way a sign-in is, so it carries
// no via mark and lights signals like any typed message.

const notePost = (base, path, body) => fetch(base + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

// The designated thread's id, as the admin's inbox reports it.
async function adminSessionIds(base) {
  const a = await adminAuth(base)
  const admin = await wsWatch(base, a.token)
  await settle()
  const ids = admin.last('inbox').sessions.map((s) => s.sessionId)
  admin.ws.close()
  return ids
}

test('cover note from the guest side: day code and text append a normal guest message, create the thread, light the briefcase', async () => {
  await withServer(async (base) => {
    assert.deepEqual(await adminSessionIds(base), [], 'no thread yet')
    const r = await notePost(base, '/api/auth', { code: computeCode(), text: '  hello from the cover  ' })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), {}, 'no token, nothing read back')
    await settle()

    // Proved like a typed message, so it behaves like one: unread for the admin.
    assert.deepEqual(await signals(base), { search: false, briefcase: true })

    const ids = await adminSessionIds(base)
    assert.equal(ids.length, 1, 'the note created sam thread')
    const msgs = await adminReads(base, ids[0])
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].from, 'guest')
    assert.equal(msgs[0].text, 'hello from the cover', 'trimmed')
    assert.equal('via' in msgs[0], false, 'it was proved, so it carries no cover mark')
  })
})

test('cover note from the admin side: the password and text append a normal admin message and light the search signal', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, g.token)
    await settle()
    gws.close()
    await settle()

    const r = await notePost(base, '/api/admin/auth', { code: ADMIN_PW, text: 'note from admin' })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), {})
    await settle()
    assert.deepEqual(await signals(base), { search: true, briefcase: false })

    const msgs = await adminReads(base, g.sessionId)
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].from, 'admin')
    assert.equal(msgs[0].text, 'note from admin')
    assert.equal('via' in msgs[0], false)
  })
})

test('cover note on an existing thread joins it instead of opening a second one', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    await notePost(base, '/api/auth', { code: computeCode(), text: 'one' })
    await notePost(base, '/api/admin/auth', { code: ADMIN_PW, text: 'two' })
    await settle()
    assert.deepEqual(await adminSessionIds(base), [g.sessionId])
    assert.deepEqual((await adminReads(base, g.sessionId)).map((m) => m.text), ['one', 'two'])
  })
})

test('cover note is refused with a plain 404 and writes nothing: wrong code, empty, whitespace, non-string', async () => {
  await withServer(async (base) => {
    const bad = [
      ['/api/auth', { code: 'nope', text: 'x' }],
      ['/api/auth', { code: computeCode(), text: '' }],
      ['/api/auth', { code: computeCode(), text: '   \n ' }],
      ['/api/auth', { code: computeCode(), text: 123 }],
      ['/api/auth', { code: computeCode(), text: ['a'] }],
      ['/api/admin/auth', { code: 'nope', text: 'x' }],
      ['/api/admin/auth', { code: ADMIN_PW, text: '' }],
      ['/api/admin/auth', { code: ADMIN_PW, text: '  ' }],
      ['/api/admin/auth', { code: ADMIN_PW, text: { a: 1 } }],
    ]
    // Spread over client keys: this test is about what is refused, not the limiter.
    let i = 0
    for (const [path, body] of bad) {
      const r = await fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${++i}` },
        body: JSON.stringify(body),
      })
      assert.equal(r.status, 404, `${path} ${JSON.stringify(body)}`)
    }
    await settle()
    assert.deepEqual(await adminSessionIds(base), [], 'nothing was written or created')
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
  })
})

test('cover note text is capped at 4000 characters', async () => {
  await withServer(async (base) => {
    await notePost(base, '/api/auth', { code: computeCode(), text: 'x'.repeat(5000) })
    await settle()
    const [id] = await adminSessionIds(base)
    const msgs = await adminReads(base, id)
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].text.length, 4000)
  })
})

test('cover note shares the sign-in limiter: five wrong-code attempts and the right code is refused too', async () => {
  await withServer(async (base) => {
    for (let i = 0; i < 5; i++) {
      const r = await notePost(base, '/api/auth', { code: 'wrong', text: 'x' })
      assert.equal(r.status, 404)
    }
    const r = await notePost(base, '/api/auth', { code: computeCode(), text: 'right code, too late' })
    assert.equal(r.status, 404, 'the box is not a second door to guess the code through')
    await settle()
    // This client is out of budget for the admin sign-in too, so look from another.
    const a = await fetch(base + '/api/admin/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.99' },
      body: JSON.stringify({ code: ADMIN_PW }),
    }).then((r) => r.json())
    const admin = await wsWatch(base, a.token)
    await settle()
    assert.deepEqual(admin.last('inbox').sessions, [], 'and nothing was written')
    admin.ws.close()
  })
})

// --- Cover voice notes -------------------------------------------------------
// The same two routes, but the body is a recording and the code rides in the
// Authorization header, checked before the body is read.

const voicePost = (base, path, { code, type = 'audio/webm', body = crypto.randomBytes(64), duration, ip } = {}) => fetch(base + path, {
  method: 'POST',
  headers: {
    'content-type': type,
    ...(code !== undefined ? { authorization: `Bearer ${code}` } : {}),
    ...(duration !== undefined ? { 'x-duration': String(duration) } : {}),
    ...(ip ? { 'x-forwarded-for': ip } : {}),
  },
  body,
})

// Stored blob files, ignoring the thumbs directory.
const blobFiles = async (dataDir) =>
  (await fs.readdir(path.join(dataDir, 'blobs')).catch(() => [])).filter((f) => f !== 'thumbs')

test('voice note from the guest side: day code in Authorization lands an audio attachment with its duration, no token', async () => {
  await withServer(async (base, dataDir) => {
    const audio = crypto.randomBytes(64)
    const r = await voicePost(base, '/api/auth', { code: computeCode(), body: audio, duration: 7.46 })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), {}, 'no token, nothing read back')
    await settle()

    assert.deepEqual(await blobFiles(dataDir), [
      `${crypto.createHash('sha256').update(audio).digest('hex')}.weba`,
    ])
    assert.deepEqual(await signals(base), { search: false, briefcase: true }, 'unread for the admin like a typed message')

    const ids = await adminSessionIds(base)
    assert.equal(ids.length, 1, 'the note created the thread')
    const msgs = await adminReads(base, ids[0])
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].from, 'guest')
    assert.equal('via' in msgs[0], false, 'proved, so no cover mark')
    assert.equal(msgs[0].attachments.length, 1)
    const [att] = msgs[0].attachments
    assert.equal(att.kind, 'audio')
    assert.equal(att.mime, 'audio/webm')
    assert.equal(att.duration, 7.5, 'the client duration, rounded to a tenth')
  })
})

test('voice note from the admin side: the password in Authorization lands an admin audio message and records the login', async () => {
  await withServer(async (base, dataDir) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const r = await voicePost(base, '/api/admin/auth', { code: ADMIN_PW, type: 'audio/mp4', duration: 3 })
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), {})
    await settle()
    assert.deepEqual(await signals(base), { search: true, briefcase: false })

    // Read before adminReads below signs in again.
    const meta = JSON.parse(await fs.readFile(path.join(dataDir, 'sessions.json'), 'utf8'))
    assert.equal(typeof meta._admin?.adminLastLoginAt, 'number', 'the note counts as an admin login, like the text note')

    const msgs = await adminReads(base, g.sessionId)
    assert.equal(msgs.length, 1)
    assert.equal(msgs[0].from, 'admin')
    assert.equal('via' in msgs[0], false)
    assert.equal(msgs[0].attachments[0].kind, 'audio')
    assert.equal(msgs[0].attachments[0].mime, 'audio/mp4')
    assert.equal(msgs[0].attachments[0].duration, 3)
  })
})

test('voice note reaches a connected admin socket and the guest socket live', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const guest = await wsWatch(base, g.token)
    const admin = await wsWatch(base, a.token)
    await settle()

    await voicePost(base, '/api/auth', { code: computeCode(), duration: 2 })
    await settle()
    for (const w of [guest, admin]) {
      const m = w.last('message')?.message
      assert.equal(m?.from, 'guest')
      assert.equal(m.attachments[0].kind, 'audio')
    }

    await voicePost(base, '/api/admin/auth', { code: ADMIN_PW, ip: '203.0.113.50' })
    await settle()
    for (const w of [guest, admin]) {
      const m = w.last('message')?.message
      assert.equal(m?.from, 'admin')
      assert.equal(m.attachments[0].kind, 'audio')
    }
    guest.ws.close(); admin.ws.close()
  })
})

test('voice note refused with a plain 404 and nothing written: wrong code, no code, video type, unknown audio type', async () => {
  await withServer(async (base, dataDir) => {
    const bad = [
      ['/api/auth', { code: 'nope' }],
      ['/api/auth', {}],
      ['/api/auth', { code: computeCode(), type: 'video/webm' }],
      ['/api/auth', { code: computeCode(), type: 'audio/x-unknown' }],
      ['/api/auth', { code: computeCode(), type: 'audio/mpeg' }],
      ['/api/admin/auth', { code: 'nope' }],
      ['/api/admin/auth', { code: ADMIN_PW, type: 'video/mp4' }],
      ['/api/admin/auth', { code: ADMIN_PW, type: 'audio/x-unknown' }],
      // The day code is not the admin password, nor the reverse.
      ['/api/admin/auth', { code: computeCode() }],
      ['/api/auth', { code: ADMIN_PW }],
    ]
    let i = 0
    for (const [p, opts] of bad) {
      const r = await voicePost(base, p, { ...opts, ip: `198.51.100.${++i}` })
      assert.equal(r.status, 404, `${p} ${JSON.stringify(opts)}`)
    }
    await settle()
    assert.deepEqual(await blobFiles(dataDir), [], 'no blob written to disk')
    assert.deepEqual(await adminSessionIds(base), [], 'no message, no thread')
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    const meta = JSON.parse(await fs.readFile(path.join(dataDir, 'sessions.json'), 'utf8').catch(() => '{}'))
    // adminSessionIds signed in once itself; a refused note must not have recorded one before that.
    assert.ok(meta._admin === undefined || typeof meta._admin.adminLastLoginAt === 'number')
  })
})

test('a refused voice note looks identical to a failed sign-in', async () => {
  await withServer(async (base) => {
    const failed = await fetch(base + '/api/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.201' },
      body: JSON.stringify({ nickname: 'x', code: 'nope' }),
    })
    const voice = await voicePost(base, '/api/auth', { code: 'nope', ip: '198.51.100.202' })
    const video = await voicePost(base, '/api/auth', { code: computeCode(), type: 'video/webm', ip: '198.51.100.203' })
    const text = await failed.text()
    for (const r of [voice, video]) {
      assert.equal(r.status, failed.status)
      assert.equal(await r.text(), text)
      assert.equal(r.headers.get('content-type'), failed.headers.get('content-type'))
    }
  })
})

// A cover voice note has its own, much smaller cap than a recording sent from
// inside the chat (25 MB). The refusal has to arrive as a 413, not as a broken
// connection: the client keeps the take and says why.
test('voice note over its cap is a 413 and leaves nothing behind', async () => {
  await withServer(async (base, dataDir) => {
    const big = Buffer.alloc(25 * 1024 * 1024 + 1024)
    let status
    try {
      status = (await voicePost(base, '/api/auth', { code: computeCode(), body: big })).status
    } catch (e) {
      assert.fail(`expected a 413 response, the connection failed instead: ${e.cause?.code ?? e.message}`)
    }
    assert.equal(status, 413)
    await settle()
    assert.deepEqual(await blobFiles(dataDir), [], 'partial upload cleaned up')
    assert.deepEqual(await adminSessionIds(base), [])
  })
})

test('voice note shares the sign-in limiter: five wrong-code attempts and the right code is refused too', async () => {
  await withServer(async (base, dataDir) => {
    for (let i = 0; i < 5; i++) {
      const r = await voicePost(base, '/api/auth', { code: 'wrong' })
      assert.equal(r.status, 404)
    }
    const r = await voicePost(base, '/api/auth', { code: computeCode() })
    assert.equal(r.status, 404, 'the box is not a second door to guess the code through')
    await settle()
    assert.deepEqual(await blobFiles(dataDir), [])
    // Same budget as a wrong text note or a wrong sign-in: it is the one bucket.
    const t = await notePost(base, '/api/auth', { code: computeCode(), text: 'x' })
    assert.equal(t.status, 404)
  })
})

test('wrong sign-ins and wrong text notes spend the budget a voice note then finds empty', async () => {
  await withServer(async (base) => {
    for (let i = 0; i < 3; i++) {
      assert.equal((await notePost(base, '/api/auth', { code: 'wrong', text: 'x' })).status, 404)
    }
    for (let i = 0; i < 2; i++) {
      const r = await fetch(base + '/api/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nickname: 'x', code: 'wrong' }),
      })
      assert.equal(r.status, 404)
    }
    assert.equal((await voicePost(base, '/api/auth', { code: computeCode() })).status, 404)
  })
})

test('text notes and plain sign-ins are unchanged beside voice notes', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    assert.ok(g.token, 'plain sign-in still issues a token')
    const t = await notePost(base, '/api/auth', { code: computeCode(), text: 'typed' })
    assert.equal(t.status, 200)
    assert.deepEqual(await t.json(), {})
    const a = await notePost(base, '/api/admin/auth', { code: ADMIN_PW, text: 'typed admin' })
    assert.equal(a.status, 200)
    await voicePost(base, '/api/auth', { code: computeCode(), duration: 1 })
    await settle()
    const msgs = await adminReads(base, g.sessionId)
    assert.deepEqual(msgs.map((m) => [m.from, m.text, m.attachments.length]),
      [['guest', 'typed', 0], ['admin', 'typed admin', 0], ['guest', '', 1]])
  })
})

test('lamp taps are rate limited without blocking honest use', async () => {
  await withServer(async (base) => {
    // 30/minute: a run of real taps goes through, a script hits the wall.
    for (let i = 0; i < 30; i++) {
      const r = await prefsPost(base, i % 2 ? 'c' : 'd', i % 4 < 2)
      assert.equal(r.status, 200, `tap ${i} is ordinary use and must be allowed`)
    }
    const blocked = await prefsPost(base, 'c', true)
    assert.equal(blocked.status, 404, 'past the budget it looks like no feature')
  })
})

// An unlocked segment arrives as a header; its messages are paged in on
// request, the way the guest's "Show conversation" control asks for them.
async function openSegment(g, sessionId) {
  g.ws.send(JSON.stringify({ type: 'older', sessionId }))
  await settle()
  const page = g.last('older')
  assert.equal(page?.sessionId, sessionId, 'the page is for the segment asked about')
  return page
}

// --- history: restore, and what auto-archive does around it -----------------
// The rule these guard: creating a session retires the thread it supersedes, and
// never one the admin restored by hand. Without that, the guest's next ordinary
// sign-in silently undoes the admin's restore.

test('a new session archives the live thread and leaves a restored one alone', async () => {
  const s = await tmpStore()
  const t = Date.now() - 5 * HOUR

  const first = await s.createSession('kim', 'kim', t)
  await s.archive(first.sessionId)
  await s.unarchive(first.sessionId, t + 1000) // the admin went looking for it

  const second = await s.createSession('kim', 'kim', t + 2000)
  assert.equal(s.getMeta(first.sessionId).archived, false,
    'the restored thread is exempt: a deliberate act outranks an automatic one')
  assert.equal(s.getMeta(second.sessionId).restoredAt, undefined,
    'an ordinary new session carries no stamp, exactly like every session on disk today')

  const third = await s.createSession('kim', 'kim', t + 3000)
  assert.equal(s.getMeta(second.sessionId).archived, true, 'the un-restored live thread is superseded')
  assert.equal(s.getMeta(first.sessionId).archived, false, 'and the restored one still is not')

  const live = s.listSessions('kim').map((m) => m.sessionId)
  assert.deepEqual([...live].sort(), [first.sessionId, third.sessionId].sort())
})

test('a restored thread does not become the guest\'s thread on the strength of an old unread', async () => {
  const s = await tmpStore()
  const now = Date.now()
  const old = now - RESUME_WINDOW - 3 * HOUR

  const sess = await s.createSession('kim', 'kim', old)
  await s.append(sess.sessionId, { from: 'admin', text: 'you there?' }, old + 1000)
  assert.equal(s.activeSessionFor('kim', now)?.sessionId, sess.sessionId,
    'the 2-day unread fallback is what makes this resumable past the window')

  await s.archive(sess.sessionId)
  await s.unarchive(sess.sessionId, now)
  assert.equal(s.activeSessionFor('kim', now), null,
    'restoring is a read: it must not hand the guest back a conversation she finished')

  await s.append(sess.sessionId, { from: 'admin', text: 'remember this?' }, now + 1000)
  assert.equal(s.activeSessionFor('kim', now + 2000)?.sessionId, sess.sessionId,
    'speaking in a restored thread is what offers it back')
})

test('an archive undone inside the window is resumable immediately', async () => {
  const s = await tmpStore()
  const now = Date.now()
  const sess = await s.createSession('kim', 'kim', now - 10 * 60 * 1000)

  await s.archive(sess.sessionId) // fat finger
  await s.unarchive(sess.sessionId, now)
  assert.equal(s.activeSessionFor('kim', now)?.sessionId, sess.sessionId,
    'the 1-day window is untouched by restore, which is what undo has to mean')
})

test('archiving a restored thread drops the stamp, and restoring it again re-earns it', async () => {
  const s = await tmpStore()
  const now = Date.now()
  const sess = await s.createSession('kim', 'kim', now)

  await s.archive(sess.sessionId)
  await s.unarchive(sess.sessionId, now)
  assert.equal(typeof s.getMeta(sess.sessionId).restoredAt, 'number')

  await s.archive(sess.sessionId)
  assert.equal(s.getMeta(sess.sessionId).restoredAt, undefined,
    'an archived thread must not carry an exemption it is not using')

  await s.unarchive(sess.sessionId, now + 1)
  assert.equal(s.getMeta(sess.sessionId).restoredAt, now + 1)
})

test('markAdminSeen no-ops on an archived session, so reading history writes nothing', async () => {
  const s = await tmpStore()
  const now = Date.now()
  const sess = await s.createSession('kim', 'kim', now)
  await s.archive(sess.sessionId)

  await s.markAdminSeen(sess.sessionId, now + 1000)
  assert.equal(s.getMeta(sess.sessionId).adminSeenAt, undefined)
})

test('listAllFor is one person\'s whole history, newest first; sessionSummary labels each row', async () => {
  const s = await tmpStore()
  const now = Date.now()

  const older = await s.createSession('kim', 'kim', now - 2 * HOUR)
  await s.append(older.sessionId, { from: 'guest', text: 'first' }, now - 2 * HOUR + 100)
  await s.append(older.sessionId, { from: 'admin', text: 'ok talk tomorrow' }, now - 2 * HOUR + 200)
  await s.archive(older.sessionId)
  const newer = await s.createSession('kim', 'kim', now)
  await s.createSession('sam', 'sam', now) // somebody else entirely

  const rows = s.listAllFor('kim')
  assert.deepEqual(rows.map((m) => m.sessionId), [newer.sessionId, older.sessionId],
    'live and archived together, newest first')

  const summary = await s.sessionSummary(older.sessionId)
  assert.equal(summary.count, 2)
  assert.equal(summary.firstTs, now - 2 * HOUR + 100)
  assert.equal(summary.lastTs, now - 2 * HOUR + 200)
  assert.equal(summary.lastFrom, 'admin')
  assert.equal(summary.lastText, 'ok talk tomorrow')
  assert.equal(summary.lastMedia, false)

  // A session with nothing appended is a real state: admin "+ New" that nobody
  // typed in. It has to render as a row, not blow up the panel.
  const empty = await s.sessionSummary(newer.sessionId)
  assert.deepEqual(empty, { count: 0, firstTs: null, lastTs: null, lastFrom: null, lastText: '', lastMedia: false })
})

test('restoring a thread lights nothing on the cover site', async () => {
  await withServer(async (base, dataDir) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()

    aws.send(JSON.stringify({ type: 'send', sessionId: g.sessionId, text: 'left you a note' }))
    await settle()
    assert.deepEqual(await signals(base), { search: true, briefcase: false },
      'an unread admin message is what the search icon is for')

    aws.send(JSON.stringify({ type: 'archive', sessionId: g.sessionId }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })

    aws.send(JSON.stringify({ type: 'restore', sessionId: g.sessionId }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'a stranger loading the job board must not be able to see that the admin read history')

    // And the guard lifts the moment something actually happens in the thread.
    aws.send(JSON.stringify({ type: 'send', sessionId: g.sessionId, text: 'still here' }))
    await settle()
    assert.deepEqual(await signals(base), { search: true, briefcase: false })

    const meta = JSON.parse(await fs.readFile(path.join(dataDir, 'sessions.json'), 'utf8'))
    assert.equal(typeof meta[g.sessionId].restoredAt, 'number', 'the stamp is what the guard reads')
    aws.close()
  })
})

test('the history panel lists a person\'s threads with what a human needs to tell them apart', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'kim')
    const { ws: gws } = await wsWatch(base, g.token)
    await settle()
    gws.send(JSON.stringify({ type: 'send', text: 'the first conversation' }))
    await settle()
    gws.close()

    // "New session" archives the first one, which is how history accumulates.
    const fresh = await fetch(base + '/api/session/new', {
      method: 'POST', headers: { authorization: `Bearer ${g.token}` },
    }).then((r) => r.json())

    const a = await adminAuth(base)
    const { ws: aws, last } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'history-list', sessionId: fresh.sessionId }))
    await settle()

    const payload = last('history-list')
    assert.equal(payload.guest, 'kim', 'derived from the sessionId, not taken from the client')
    assert.equal(payload.rows.length, 2)
    const [live, archived] = payload.rows
    assert.equal(live.sessionId, fresh.sessionId)
    assert.equal(live.archived, false)
    assert.equal(live.count, 0, 'each thread is its own transcript, not a shared one')
    assert.equal(archived.archived, true)
    // The four things a row is identified by, none of them a uuid.
    assert.equal(archived.count, 1)
    assert.equal(typeof archived.firstTs, 'number')
    assert.equal(typeof archived.lastTs, 'number')
    assert.equal(archived.lastText, 'the first conversation')
    assert.equal(archived.lastFrom, 'guest')

    // Restore it: two live threads for one nickname, and the guest still gets one.
    aws.send(JSON.stringify({ type: 'restore', sessionId: archived.sessionId }))
    await settle()
    const inbox = last('inbox').sessions.filter((s) => s.guest === 'kim')
    assert.equal(inbox.length, 2, 'the admin sees both')
    assert.equal(last('history-list').rows[1].archived, false, 'the row redraws as live')

    const again = await guestAuth(base, 'kim')
    assert.equal(again.resumed, true)
    assert.equal(again.sessionId, fresh.sessionId, 'the guest resumes the newest, shown no choice')
    aws.close()
  })
})

test('an archived thread opens read-only: no seen marker moves and a reply is refused', async () => {
  await withServer(async (base, dataDir) => {
    const g = await guestAuth(base, 'kim')
    const { ws: gws } = await wsWatch(base, g.token)
    await settle()
    gws.send(JSON.stringify({ type: 'send', text: 'are you there' }))
    await settle()
    gws.close()

    const a = await adminAuth(base)
    const { ws: aws, last } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'archive', sessionId: g.sessionId })) // archived unread
    await settle()

    aws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId })) // peek from the panel
    await settle()
    const history = last('history')
    assert.equal(history.archived, true, 'the client is told, rather than inferring it from a missing row')
    assert.equal(history.messages.length, 1, 'the transcript is readable')

    aws.send(JSON.stringify({ type: 'send', sessionId: g.sessionId, text: 'this must not land' }))
    aws.send(JSON.stringify({ type: 'react', sessionId: g.sessionId, messageId: history.messages[0].id, emoji: '👍' }))
    await settle()
    aws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()
    assert.equal(last('history').messages.length, 1, 'no write reaches an archived thread')
    assert.deepEqual(last('history').messages[0].reactions, undefined)

    const meta = JSON.parse(await fs.readFile(path.join(dataDir, 'sessions.json'), 'utf8'))
    assert.equal(meta[g.sessionId].adminSeenAt, undefined, 'peeking moved no marker')
    aws.close()
  })
})

// --- unlocked history on the guest side -------------------------------------

// One nickname with two conversations: an older one that got superseded and is
// therefore unreachable to her, and the live one that replaced it. The shape
// every test below starts from, because unlocking is only interesting once there
// is something to unlock.
async function twoThreads(base, nickname, text) {
  const old = await guestAuth(base, nickname)
  const gws = await wsOpen(base, old.token)
  await settle()
  gws.send(JSON.stringify({ type: 'send', text }))
  await settle()
  gws.close()
  // "New session" is what archives the first one - the same path a guest takes
  // when they tap New rather than resume.
  const fresh = await fetch(base + '/api/session/new', {
    method: 'POST', headers: { authorization: `Bearer ${old.token}` },
  }).then((r) => r.json())
  return { old, fresh }
}

test('a restored thread reaches the guest as a past segment; an archived one does not', async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'about last tuesday')
    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()

    // Archived: she is told nothing about it, which is the default this app ships.
    const before = await wsWatch(base, fresh.token)
    await settle()
    assert.deepEqual(before.last('history').past, [], 'an archived thread is not hers to read')
    before.ws.close()

    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    await settle()

    const after = await wsWatch(base, fresh.token)
    await settle()
    const h = after.last('history')
    assert.equal(h.past.length, 1, 'restoring is what shares it')
    const seg = h.past[0]
    assert.equal(seg.messages, undefined, 'a header, not the thread: nothing is shipped until she asks')
    assert.equal(seg.count, 1)
    assert.equal(typeof seg.firstTs, 'number')
    assert.equal(typeof seg.lastTs, 'number')
    const page = await openSegment(after, seg.sessionId)
    assert.equal(page.messages.length, 1)
    assert.equal(page.messages[0].text, 'about last tuesday')
    assert.equal(page.hasMore, false)
    assert.equal(h.messages.length, 0, 'her live thread is still empty and still separate')
    after.ws.close()
    aws.close()
  })
})

test("the guest's own live thread is never one of her past segments", async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'older')
    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()
    // Restore the old one AND have the admin speak in the live one, so both are
    // un-archived and one of them carries a restore stamp.
    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    aws.send(JSON.stringify({ type: 'send', sessionId: fresh.sessionId, text: 'today' }))
    await settle()

    const g = await wsWatch(base, fresh.token)
    await settle()
    const h = g.last('history')
    assert.equal(h.past.length, 1)
    assert.notEqual(h.past[0].sessionId, fresh.sessionId, 'the thread she is in is not also history above itself')
    assert.equal(h.messages.length, 1, 'and it arrives as the live thread, once')
    g.ws.close()
    aws.close()
  })
})

test('archiving a shared thread takes it back off the guest scroll, live', async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'older')
    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    await settle()

    const g = await wsWatch(base, fresh.token)
    await settle()
    assert.equal(g.last('history').past.length, 1)

    // Archive is the lock. Her socket is on the OTHER session, so it only hears
    // about this because the archive handler pushes her a fresh history.
    aws.send(JSON.stringify({ type: 'archive', sessionId: old.sessionId }))
    await settle()
    assert.deepEqual(g.last('history').past, [], 'it leaves the scroll she is looking at')
    assert.equal(g.last('archived'), undefined, 'and her own thread is untouched')

    const again = await wsWatch(base, fresh.token)
    await settle()
    assert.deepEqual(again.last('history').past, [], 'still gone on the next sign-in')
    again.ws.close()
    g.ws.close()
    aws.close()
  })
})

test('the guest can quote an unlocked message, and the reply lands in today thread', async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'bring the blue folder')
    const a = await adminAuth(base)
    const { ws: aws, last } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    await settle()

    const g = await wsWatch(base, fresh.token)
    await settle()
    const quoted = (await openSegment(g, old.sessionId)).messages[0]
    g.ws.send(JSON.stringify({ type: 'send', text: 'found it', replyToId: quoted.id }))
    await settle()

    const rec = g.last('message').message
    assert.equal(rec.sessionId, fresh.sessionId, 'she still writes in exactly one thread')
    assert.equal(rec.replyTo.excerpt, 'bring the blue folder', 'quoting reaches back, writing does not')
    assert.equal(rec.replyTo.id, quoted.id)

    // And the old thread is where it was: read, not written.
    aws.send(JSON.stringify({ type: 'open', sessionId: old.sessionId }))
    await settle()
    assert.equal(last('history').messages.length, 1, 'nothing was appended to the thread she quoted')
    g.ws.close()
    aws.close()
  })
})

test("a replyToId from someone else's thread drops the quote and keeps the message", async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'mine')
    const lee = await guestAuth(base, 'lee')
    const lws = await wsWatch(base, lee.token)
    await settle()
    lws.ws.send(JSON.stringify({ type: 'send', text: 'not for kim' }))
    await settle()
    const theirs = lws.last('message').message

    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId })) // widened, but only to her own
    await settle()

    const g = await wsWatch(base, fresh.token)
    await settle()
    g.ws.send(JSON.stringify({ type: 'send', text: 'still sent', replyToId: theirs.id }))
    await settle()
    const rec = g.last('message').message
    assert.equal(rec.text, 'still sent', 'losing the quote must not lose what she typed')
    assert.equal(rec.replyTo, null, 'the widening is her own sessions, never anyone else\'s')
    g.ws.close(); lws.ws.close(); aws.close()
  })
})

test('reading unlocked history moves no clock on it and lights nothing on the cover site', async () => {
  await withServer(async (base, dataDir) => {
    // Built by hand rather than from twoThreads, because the admin message has to
    // land while the thread is still live: an archived thread refuses writes, and
    // an admin message sent AFTER a restore is fresh news that SHOULD light the
    // icon. What is being pinned here is the other case - an old exchange handed
    // back and read.
    const old = await guestAuth(base, SIGNAL_NICK)
    const gws = await wsOpen(base, old.token)
    await settle()
    gws.send(JSON.stringify({ type: 'send', text: 'from the archive' }))
    await settle()
    gws.close()
    await settle()

    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'send', sessionId: old.sessionId, text: 'and this too' }))
    await settle()
    assert.equal((await signals(base)).search, true, 'an unread reply does light it, while the thread is live')

    const fresh = await fetch(base + '/api/session/new', {
      method: 'POST', headers: { authorization: `Bearer ${old.token}` },
    }).then((r) => r.json())
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false }, 'archiving clears it')

    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    await settle()
    aws.close()

    const metaPath = path.join(dataDir, 'sessions.json')
    const before = JSON.parse(await fs.readFile(metaPath, 'utf8'))[old.sessionId]

    const g = await wsWatch(base, fresh.token)
    await settle()
    assert.equal((await openSegment(g, old.sessionId)).messages.length, 2, 'she reads both')
    g.ws.close()
    await settle()

    const after = JSON.parse(await fs.readFile(metaPath, 'utf8'))[old.sessionId]
    assert.equal(after.guestSeenAt, before.guestSeenAt, 'her seen marker belongs to the live thread only')
    assert.equal(after.lastActivityAt, before.lastActivityAt, 'reading is not activity')
    assert.deepEqual(await signals(base), { search: false, briefcase: false },
      'a conversation handed back is old news, and old news lights no icon')
  })
})

test('restore reaches a guest who is already sitting in the chat', async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'the one she cannot reach')
    const g = await wsWatch(base, fresh.token)
    await settle()
    assert.deepEqual(g.last('history').past, [])

    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    await settle()

    const h = g.last('history')
    assert.equal(h.past.length, 1, 'it turns up while she is looking, not on her next sign-in')
    assert.equal((await openSegment(g, old.sessionId)).messages[0].text, 'the one she cannot reach')
    assert.equal(h.sessionId, fresh.sessionId, 'and the push is addressed to the thread she is in')
    g.ws.close()
    aws.close()
  })
})

// --- backup.js: move-never-remove housekeeping -----------------------------

async function tmpDataDir() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'backup-'))
  const data = path.join(root, 'data')
  await fs.mkdir(path.join(data, 'blobs'), { recursive: true })
  const live = crypto.randomUUID(), old = crypto.randomUUID()
  await fs.writeFile(path.join(data, 'sessions.json'), JSON.stringify({
    [live]: { sessionId: live, guest: 'sam', nickname: 'sam', archived: false },
    [old]: { sessionId: old, guest: 'tt', nickname: 'tt', archived: true },
    _admin: { adminLastLoginAt: 1 },
  }))
  const hex = (c) => c.repeat(64)
  const row = (blobId) => JSON.stringify({ id: crypto.randomUUID(), from: 'guest', attachments: [{ id: 'r', blobId }], ts: 1 }) + '\n'
  // live chat uses a; the archived chat uses b; c is used by nothing; d is in the catalogue
  await fs.writeFile(path.join(data, `${live}.jsonl`), row(hex('a')) + '{"broken": "blobId": "' + hex('e') + '"\n')
  await fs.writeFile(path.join(data, `${old}.jsonl`), row(hex('b')))
  await fs.writeFile(path.join(data, 'gifs.jsonl'), JSON.stringify({ type: 'gif-add', gifId: 'g', blobId: hex('d') }) + '\n')
  for (const n of [`${hex('a')}.png`, `${hex('b')}.jpg`, `${hex('c')}.webp`, `${hex('d')}.png`, `${hex('e')}.png`, `${hex('f')}.gif`, '.tmp-x']) {
    await fs.writeFile(path.join(data, 'blobs', n), n)
  }
  // renditions for a kept photo (a), a moved one (b) and a gif (f); b's md is missing
  await fs.mkdir(path.join(data, 'blobs', 'thumbs'))
  for (const n of [`${hex('a')}.sm.webp`, `${hex('a')}.md.webp`, `${hex('a')}.json`, `${hex('b')}.sm.webp`, `${hex('b')}.json`, `${hex('f')}.sm.webp`]) {
    await fs.writeFile(path.join(data, 'blobs', 'thumbs', n), n)
  }
  return { root, data, live, old, hex }
}

test('backup media moves only non-gif blobs no unarchived chat or catalogue names, and logs from/to', async () => {
  const { root, data, hex } = await tmpDataDir()
  const log = await runBackup('media', { dataDir: data, backupRoot: path.join(root, 'bk') })
  // b (archived chat only) and c (nothing) move; the corrupt row still protects e
  // b's thumbnails travel with it; a's and the gif's stay
  assert.deepEqual(log.moved.map((m) => path.basename(m.from)).sort(),
    [`${hex('b')}.jpg`, `${hex('b')}.json`, `${hex('b')}.sm.webp`, `${hex('c')}.webp`])
  assert.deepEqual((await fs.readdir(path.join(data, 'blobs', 'thumbs'))).sort(),
    [`${hex('a')}.json`, `${hex('a')}.md.webp`, `${hex('a')}.sm.webp`, `${hex('f')}.sm.webp`])
  assert.ok(log.moved.find((m) => m.from.endsWith(`${hex('b')}.json`)).to.includes(path.join('files', 'blobs', 'thumbs')))
  assert.deepEqual(log.kept, { referenced: 2, catalogued: 1, gif: 1, other: 1 })
  for (const m of log.moved) {
    assert.equal(await fs.readFile(m.to, 'utf8'), path.basename(m.from)) // bytes arrived intact
    await assert.rejects(fs.stat(m.from)) // and left the data dir
  }
  const onDisk = JSON.parse(await fs.readFile(path.join(log.backupDir, 'moved.json'), 'utf8'))
  assert.deepEqual(onDisk.moved.map((m) => m.from), log.moved.map((m) => m.from))
  assert.equal((await fs.readdir(path.join(data, 'blobs'))).length, 6) // 5 blobs + thumbs/
})

test('backup chats moves archived transcripts and their metadata, keeping the original session map', async () => {
  const { root, data, live, old } = await tmpDataDir()
  const before = await fs.readFile(path.join(data, 'sessions.json'), 'utf8')
  const log = await runBackup('chats', { dataDir: data, backupRoot: path.join(root, 'bk') })
  assert.deepEqual(log.moved.map((m) => m.sessionId), [old])
  assert.equal(log.moved[0].meta.nickname, 'tt') // enough in the log to put it back
  await assert.rejects(fs.stat(path.join(data, `${old}.jsonl`)))
  await fs.stat(path.join(log.backupDir, 'files', `${old}.jsonl`))
  assert.equal(await fs.readFile(path.join(log.backupDir, 'sessions.before.json'), 'utf8'), before)
  const store = await new FileStore(data).init()
  assert.deepEqual(store.listArchived(), [])
  assert.deepEqual(store.listSessions().map((m) => m.sessionId), [live])
  assert.equal(store.getAdminLastLoginAt(), 1)
})

test('backup dry run changes nothing; an unreadable session map aborts instead of moving everything', async () => {
  const { root, data } = await tmpDataDir()
  const bk = path.join(root, 'bk')
  const media = await runBackup('media', { dataDir: data, backupRoot: bk, dryRun: true })
  const chats = await runBackup('chats', { dataDir: data, backupRoot: bk, dryRun: true })
  assert.equal(media.planned.length, 4) // b, its two renditions, and c
  assert.equal(chats.planned.length, 1)
  await assert.rejects(fs.stat(bk))
  assert.equal((await fs.readdir(path.join(data, 'blobs'))).length, 8)

  await fs.writeFile(path.join(data, 'sessions.json'), '{ half a file')
  await assert.rejects(runBackup('media', { dataDir: data, backupRoot: bk }), BackupError)
  await fs.unlink(path.join(data, 'sessions.json'))
  await assert.rejects(runBackup('chats', { dataDir: data, backupRoot: bk }), BackupError)
  assert.equal((await fs.readdir(path.join(data, 'blobs'))).length, 8)
})

test('restore brings one person back - their chats and the media those chats use - and nobody else', async () => {
  const { root, data, old, hex } = await tmpDataDir()
  // a second archived person whose photo also went to backup
  const other = crypto.randomUUID()
  const map = JSON.parse(await fs.readFile(path.join(data, 'sessions.json'), 'utf8'))
  map[other] = { sessionId: other, guest: 'bob', nickname: 'bob', archived: true }
  await fs.writeFile(path.join(data, 'sessions.json'), JSON.stringify(map))
  await fs.writeFile(path.join(data, `${other}.jsonl`), JSON.stringify({ id: 'x', from: 'guest', attachments: [{ id: 'r', blobId: hex('c') }], ts: 1 }) + '\n')

  const bk = path.join(root, 'bk')
  const media = await runBackup('media', { dataDir: data, backupRoot: bk, now: new Date(1) })
  const chats = await runBackup('chats', { dataDir: data, backupRoot: bk, now: new Date(2) })
  assert.equal(media.moved.length, 4)
  assert.equal(chats.moved.length, 2)

  const dry = await runRestore({ dataDir: data, locations: [bk], users: ['TT'], dryRun: true })
  assert.deepEqual(dry.planned.map((p) => p.kind).sort(), ['chat', 'media', 'media', 'media'])

  // two locations given as run folders, user matched case-insensitively
  const log = await runRestore({ dataDir: data, locations: [media.backupDir, chats.backupDir], users: ['TT'] })
  assert.deepEqual(log.restored.map((r) => r.relative).sort(), [
    `${old}.jsonl`, path.join('blobs', `${hex('b')}.jpg`),
    path.join('blobs', 'thumbs', `${hex('b')}.json`), path.join('blobs', 'thumbs', `${hex('b')}.sm.webp`),
  ].sort())
  await fs.stat(path.join(data, 'blobs', `${hex('b')}.jpg`))
  await fs.stat(path.join(data, 'blobs', 'thumbs', `${hex('b')}.sm.webp`)) // renditions came home too
  await assert.rejects(fs.stat(path.join(data, 'blobs', `${hex('c')}.webp`))) // bob's stays out
  const store = await new FileStore(data).init()
  assert.deepEqual(store.listArchived().map((m) => m.sessionId), [old]) // back, and still archived
  assert.equal((await store.getSession(old)).length, 1)
  assert.ok((await fs.readdir(chats.backupDir)).some((n) => n.startsWith('restored-')))

  // a second restore of the same person finds nothing to do and overwrites nothing
  const again = await runRestore({ dataDir: data, locations: [bk], users: ['tt'] })
  assert.equal(again.restored.length, 0)
  assert.ok(again.skipped.length >= 1)

  // no --user: everything left comes back
  const rest = await runRestore({ dataDir: data, locations: [bk] })
  assert.deepEqual(rest.restored.map((r) => r.kind).sort(), ['chat', 'media'])
  assert.equal((await new FileStore(data).init()).listArchived().length, 2)
})

test('unlocked threads stay headers on every history push, and page in only on request', async () => {
  await withServer(async (base) => {
    const { old, fresh } = await twoThreads(base, 'kim', 'from the archive')
    const other = await twoThreads(base, 'lee', 'not kim\'s to read')
    const a = await adminAuth(base)
    const { ws: aws } = await wsWatch(base, a.token)
    await settle()
    aws.send(JSON.stringify({ type: 'restore', sessionId: old.sessionId }))
    aws.send(JSON.stringify({ type: 'restore', sessionId: other.old.sessionId }))
    await settle()

    const g = await wsWatch(base, fresh.token)
    await settle()
    g.ws.send(JSON.stringify({ type: 'send', text: 'today' }))
    await settle()
    // A react re-pushes nothing heavy: the past rides as headers, if at all.
    const today = g.last('message').message
    g.ws.send(JSON.stringify({ type: 'react', messageId: today.id, emoji: '👍' }))
    await settle()
    for (const h of g.seen.filter((f) => f.type === 'history')) {
      for (const seg of h.past) assert.equal(seg.messages, undefined, 'no history push carries a past thread')
    }

    // Her own unlocked thread pages in; someone else's is refused outright.
    const page = await openSegment(g, old.sessionId)
    assert.equal(page.messages[0].text, 'from the archive')
    const olderBefore = g.seen.filter((f) => f.type === 'older').length
    g.ws.send(JSON.stringify({ type: 'older', sessionId: other.old.sessionId }))
    await settle()
    assert.equal(g.seen.filter((f) => f.type === 'older').length, olderBefore, 'another person\'s thread is not in reach')

    // locate answers for her threads only.
    const target = page.messages[0].id
    g.ws.send(JSON.stringify({ type: 'locate', id: target }))
    await settle()
    assert.deepEqual(g.last('located'), { type: 'located', id: target, sessionId: old.sessionId })
    const foreign = (await openSegment(await wsWatch(base, other.fresh.token), other.old.sessionId)).messages[0].id
    g.ws.send(JSON.stringify({ type: 'locate', id: foreign }))
    await settle()
    assert.equal(g.last('located').sessionId, null, 'a message in someone else\'s thread is not found')
    g.ws.close()
    aws.close()
  })
})

// ============================================================================
// Thumbnails (blobs.js renditions + /api/blob ?size=). Fixtures are generated
// with sharp at test time so nothing binary is committed.
// ============================================================================

async function jpegFixture({ width = 1200, height = 800, orientation } = {}) {
  let img = sharp({ create: { width, height, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg({ quality: 90 })
  if (orientation) img = img.withMetadata({ orientation })
  return img.toBuffer()
}

async function gifFixture({ frames = 4, width = 400, height = 300 } = {}) {
  const pages = []
  for (let f = 0; f < frames; f++) {
    pages.push(await sharp({ create: { width, height, channels: 3, background: { r: f * 60, g: 80, b: 200 - f * 40 } } }).png().toBuffer())
  }
  return sharp(pages, { join: { animated: true } }).gif({ delay: 100 }).toBuffer()
}

test('thumbnails: a jpeg gets sm and md webp renditions, EXIF-rotated, with display dims recorded', async () => {
  const b = await tmpBlobs()
  // Stored 1200x800 but tagged "rotate 90": a phone portrait shot. Displayed it
  // is 800x1200, and that is what the bubble must reserve.
  const meta = await b.write(Readable.from([await jpegFixture({ orientation: 6 })]), { mime: 'image/jpeg', name: 'p.jpg' })
  assert.equal(await b.queueThumbs(meta.blobId), true)

  assert.deepEqual(b.dims(meta.blobId), { w: 800, h: 1200 })
  const md = await b.thumb(meta.blobId, 'md')
  const sm = await b.thumb(meta.blobId, 'sm')
  assert.equal(md.mime, 'image/webp')
  const mdMeta = await sharp(md.file).metadata()
  assert.equal(mdMeta.format, 'webp')
  assert.deepEqual([mdMeta.width, mdMeta.height], [320, 480], 'longest side 480, portrait kept')
  assert.equal(mdMeta.orientation, undefined, 'EXIF is not carried into the rendition')
  const smMeta = await sharp(sm.file).metadata()
  assert.equal(Math.max(smMeta.width, smMeta.height), 200)
  assert.ok(md.size < meta.size, 'the point is fewer bytes')
})

test('thumbnails: an animated gif becomes an animated webp, and dims are one frame', async () => {
  const b = await tmpBlobs()
  const meta = await b.write(Readable.from([await gifFixture()]), { mime: 'image/gif', name: 'g.gif' })
  assert.equal(await b.queueThumbs(meta.blobId), true)
  assert.deepEqual(b.dims(meta.blobId), { w: 400, h: 300 }, 'pageHeight, not the whole frame strip')
  const sm = await b.thumb(meta.blobId, 'sm')
  const m = await sharp(sm.file, { animated: true }).metadata()
  assert.equal(m.format, 'webp')
  assert.ok(m.pages > 1, 'the thumbnail still moves')
  assert.equal(m.width, 200)
})

test('thumbnails: a miss returns null and queues once; dims survive a re-init; junk never throws', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blobs-'))
  let b = await new BlobStore(dir).init()
  // Dropped in by hand (the way pre-thumbnail blobs exist on disk), so write()
  // never queued anything for it.
  const bytes = await jpegFixture()
  const id = crypto.createHash('sha256').update(bytes).digest('hex')
  await fs.writeFile(path.join(b.dir, `${id}.jpg`), bytes)

  assert.equal(b.dims(id), null)
  assert.equal(await b.thumb(id, 'md'), null, 'not built yet: caller serves the original')
  assert.equal(b._inflight.has(id), true, 'the miss queued the work')
  assert.equal(b.queueThumbs(id), b._inflight.get(id), 'a second ask shares the in-flight job')
  assert.equal(await b.queueThumbs(id), true)
  assert.ok(await b.thumb(id, 'md'))

  b = await new BlobStore(dir).init()
  assert.deepEqual(b.dims(id), { w: 1200, h: 800 }, 'loaded from the sidecar at init')
  assert.deepEqual(await b.listIds(), [id], 'thumbs/ and its files are not blobs')

  // Undecodable bytes: logged, remembered, and the original is untouched.
  const junk = await b.write(Readable.from([Buffer.from('GIF89a-not-really')]), { mime: 'image/gif', name: 'x.gif' })
  assert.equal(await b.queueThumbs(junk.blobId), false)
  assert.equal(b._failed.has(junk.blobId), true, 'not retried forever')
  assert.equal(await b.queueThumbs(junk.blobId), false)
  assert.ok(await b.read(junk.blobId))
  assert.equal(await b.thumb(junk.blobId, 'nope'), null)
  assert.equal(await b.thumb('../etc/passwd', 'md'), null)
})

test('blob route: ?size=md serves webp once built, the original without it or for a bad size, 404 without a token', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'thumbs')
    const bytes = await jpegFixture()
    const up = await fetch(base + '/api/upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${g.token}`, 'content-type': 'image/jpeg', 'x-filename': 'p.jpg' },
      body: bytes,
    }).then((r) => r.json())
    const url = (q) => `${base}/api/blob/${up.blobId}${q}`

    // Rendered in the background after the upload answered; poll for it.
    let md
    for (let i = 0; i < 100; i++) {
      md = await fetch(url(`?token=${g.token}&size=md`))
      if (md.headers.get('content-type') === 'image/webp') break
      await md.arrayBuffer()
      await new Promise((r) => setTimeout(r, 50))
    }
    assert.equal(md.headers.get('content-type'), 'image/webp')
    const mdBytes = Buffer.from(await md.arrayBuffer())
    assert.ok(mdBytes.length < bytes.length)
    assert.equal(md.headers.get('cache-control'), null, 'no caching headers added')

    const orig = await fetch(url(`?token=${g.token}`))
    assert.equal(orig.headers.get('content-type'), 'image/jpeg')
    assert.equal(Buffer.from(await orig.arrayBuffer()).length, bytes.length)

    const bad = await fetch(url(`?token=${g.token}&size=huge`))
    assert.equal(bad.headers.get('content-type'), 'image/jpeg', 'unknown size falls back to the original')
    await bad.arrayBuffer()

    assert.equal((await fetch(url('?size=md'))).status, 404)
    assert.equal((await fetch(url('?token=nope&size=md'))).status, 404)
  })
})

// =============================================================================
// --- history paging and in-place updates (agent B block) ---------------------
// A thread used to arrive whole on open, and arrive whole again after every
// reaction. These pin the replacement: a newest window plus `hasMore`, older
// pages on request, and single-message `update` frames that leave paged-back
// history alone.
// =============================================================================

const { WINDOW, WINDOW_MAX } = await import('./store.js')

async function fillThread(s, sessionId, n, { from = (i) => (i % 2 ? 'admin' : 'guest'), t0 = 10_000 } = {}) {
  const out = []
  for (let i = 0; i < n; i++) out.push(await s.append(sessionId, { from: from(i), text: `m${i}` }, t0 + i))
  return out
}

test('getWindow hands over the newest WINDOW messages and says whether more exist', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('pat', 'Pat', 1000)
  const all = await fillThread(s, sess.sessionId, WINDOW + 7)
  const w = await s.getWindow(sess.sessionId)
  assert.equal(w.messages.length, WINDOW)
  assert.equal(w.hasMore, true)
  assert.deepEqual(w.messages.map((m) => m.id), all.slice(7).map((m) => m.id))

  const small = await s.createSession('ivy', 'Ivy', 1000)
  await fillThread(s, small.sessionId, 3)
  const ws = await s.getWindow(small.sessionId)
  assert.equal(ws.messages.length, 3)
  assert.equal(ws.hasMore, false)
})

test('the guest window stretches back to the first unread admin message, but only so far', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('pat', 'Pat', 1000)
  // 100 messages, all admin; the guest last saw message 30.
  const all = await fillThread(s, sess.sessionId, 100, { from: () => 'admin' })
  const w = await s.getWindow(sess.sessionId, { seenAt: all[30].ts })
  assert.equal(w.messages[0].id, all[31].id, 'the divider lands on the page the guest opens')
  assert.equal(w.hasMore, true)

  // Unread already inside the normal window: no stretch.
  const w2 = await s.getWindow(sess.sessionId, { seenAt: all[95].ts })
  assert.equal(w2.messages.length, WINDOW)

  // A very stale thread is capped at WINDOW_MAX rather than sent whole.
  const big = await s.createSession('old', 'Old', 1000)
  await fillThread(s, big.sessionId, WINDOW_MAX + 50, { from: () => 'admin' })
  const w3 = await s.getWindow(big.sessionId, { seenAt: 0 })
  assert.equal(w3.messages.length, WINDOW_MAX)
  assert.equal(w3.hasMore, true)
})

test('getOlder pages back by WINDOW, reaches a target with until, and treats unknown ids as empty', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('pat', 'Pat', 1000)
  const all = await fillThread(s, sess.sessionId, WINDOW * 2 + 5)
  const w = await s.getWindow(sess.sessionId)

  const p1 = await s.getOlder(sess.sessionId, w.messages[0].id)
  assert.deepEqual(p1.messages.map((m) => m.id), all.slice(5, 5 + WINDOW).map((m) => m.id))
  assert.equal(p1.hasMore, true)
  const p2 = await s.getOlder(sess.sessionId, p1.messages[0].id)
  assert.deepEqual(p2.messages.map((m) => m.id), all.slice(0, 5).map((m) => m.id))
  assert.equal(p2.hasMore, false)

  // until: everything from the target up to `before`, in one page.
  const jump = await s.getOlder(sess.sessionId, w.messages[0].id, all[2].id)
  assert.deepEqual(jump.messages.map((m) => m.id), all.slice(2, 5 + WINDOW).map((m) => m.id))
  assert.equal(jump.hasMore, true)

  assert.deepEqual(await s.getOlder(sess.sessionId, 'nope'), { messages: [], hasMore: false })
  const gone = await s.getOlder(sess.sessionId, w.messages[0].id, 'nope')
  assert.deepEqual(gone.messages, [])
  assert.equal(gone.hasMore, true, 'an unknown until still reports honestly that older pages exist')
})

test('end-to-end: a guest opens on a window, pages back, and cannot page another thread', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'pager')
    const other = await guestAuth(base, 'bystander')
    // Fill pager's thread over the real socket, then reconnect to get history.
    const first = await wsWatch(base, g.token)
    for (let i = 0; i < WINDOW + 10; i++) first.ws.send(JSON.stringify({ type: 'send', text: `p${i}` }))
    const bys = await wsWatch(base, other.token)
    bys.ws.send(JSON.stringify({ type: 'send', text: 'not yours' }))
    await settle()
    const bysMsg = bys.last('message').message
    first.ws.close()

    const guest = await wsWatch(base, g.token)
    await settle()
    const h = guest.last('history')
    assert.equal(h.messages.length, WINDOW)
    assert.equal(h.hasMore, true)
    assert.equal(h.messages[0].text, 'p10')

    guest.ws.send(JSON.stringify({ type: 'older', before: h.messages[0].id }))
    await settle()
    const older = guest.last('older')
    assert.equal(older.sessionId, g.sessionId)
    assert.deepEqual(older.messages.map((m) => m.text), Array.from({ length: 10 }, (_, i) => `p${i}`))
    assert.equal(older.hasMore, false)

    // Aiming at the bystander's thread: it is not one of hers, so nothing comes
    // back at all. And the bystander's message id is simply not found in her own.
    const olderCount = () => guest.seen.filter((f) => f.type === 'older').length
    const n = olderCount()
    guest.ws.send(JSON.stringify({ type: 'older', sessionId: other.sessionId, before: bysMsg.id }))
    await settle()
    assert.equal(olderCount(), n, 'a thread that is not hers answers nothing')
    guest.ws.send(JSON.stringify({ type: 'older', before: bysMsg.id }))
    await settle()
    const probe = guest.last('older')
    assert.equal(probe.sessionId, g.sessionId)
    assert.deepEqual(probe.messages, [])
    assert.equal(probe.hasMore, false)

    // The admin, as hub, can page any thread by naming it.
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()
    const ah = admin.last('history')
    assert.equal(ah.messages.length, WINDOW)
    assert.equal(ah.hasMore, true)
    admin.ws.send(JSON.stringify({ type: 'older', sessionId: g.sessionId, before: ah.messages[0].id, until: older.messages[3].id }))
    await settle()
    assert.deepEqual(admin.last('older').messages.map((m) => m.text), ['p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'])
    guest.ws.close(); bys.ws.close(); admin.ws.close()
  })
})

test('end-to-end: a reaction or a removal pushes one updated message, never the thread again', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'reactor')
    const a = await adminAuth(base)
    const guest = await wsWatch(base, g.token)
    const admin = await wsWatch(base, a.token)
    admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()

    // A real upload, so the attachment resolves to bytes on disk.
    const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#f00' } }).png().toBuffer()
    const up = await fetch(base + '/api/upload', {
      method: 'POST',
      headers: { authorization: `Bearer ${g.token}`, 'content-type': 'image/png', 'x-filename': 'red.png' },
      body: png,
    }).then((r) => r.json())
    guest.ws.send(JSON.stringify({ type: 'send', text: 'look', attachments: [up.meta] }))
    await settle()
    const sent = guest.last('message').message
    const attachId = sent.attachments[0].id
    if (typeof BlobStore.prototype.dims === 'function') {
      await settle() // dims may be computed off the upload path
      // Live broadcast carried dims if they were ready; a fresh window always does.
      admin.ws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
      await settle()
      const ref = admin.last('history').messages.find((m) => m.id === sent.id).attachments[0]
      assert.equal(ref.w, 30)
      assert.equal(ref.h, 20)
    }

    const historiesBefore = { g: guest.seen.filter((f) => f.type === 'history').length, a: admin.seen.filter((f) => f.type === 'history').length }

    guest.ws.send(JSON.stringify({ type: 'react', messageId: sent.id, emoji: '👍' }))
    await settle()
    for (const side of [guest, admin]) {
      const u = side.last('update')
      assert.equal(u.sessionId, g.sessionId)
      assert.equal(u.message.id, sent.id)
      assert.deepEqual(u.message.reactions, { guest: '👍' })
    }

    admin.ws.send(JSON.stringify({ type: 'archive-attachment', sessionId: g.sessionId, attachId }))
    await settle()
    for (const side of [guest, admin]) {
      const u = side.last('update')
      assert.equal(u.message.id, sent.id)
      assert.equal(u.message.attachments[0].archived, true)
      assert.deepEqual(u.message.reactions, { guest: '👍' }, 'the update is the fully folded message')
    }

    assert.equal(guest.seen.filter((f) => f.type === 'history').length, historiesBefore.g, 'no history re-push to the guest')
    assert.equal(admin.seen.filter((f) => f.type === 'history').length, historiesBefore.a, 'no history re-push to the admin')
    guest.ws.close(); admin.ws.close()
  })
})
// --- end agent B block -------------------------------------------------------

// --- Instagram identifier stripping at ingest --------------------------------
// A shared Instagram link carries the sharer's account id (?igsh=...). It must
// never reach the disk, a reply quote, or a history row. The pure rules are in
// links.test.js; these cover where the store applies them.

const RAW_IG = 'https://www.instagram.com/someuser/reel/DAbc123xyz/?igsh=MWx5eWNsb3Q2dGx0NQ==&utm_source=ig_web'
const CLEAN_IG = 'https://www.instagram.com/reel/DAbc123xyz/'

test('append cleans Instagram links before they are written to disk', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  const s = await new FileStore(dir).init()
  const sess = await s.createSession('alex', 'Alex', 1000)
  const rec = await s.append(sess.sessionId, { from: 'guest', text: `watch ${RAW_IG} lol https://example.com/?a=1` }, 1001)
  assert.equal(rec.text, `watch ${CLEAN_IG} lol https://example.com/?a=1`)
  // The file itself, not just the returned record: that is what a backup copies.
  const onDisk = await fs.readFile(s._file(sess.sessionId), 'utf8')
  assert.ok(onDisk.includes(CLEAN_IG))
  assert.ok(!/igsh/.test(onDisk), 'identifier must not be on disk')
})

test('replySnapshot and sessionSummary clean a record that predates ingest cleaning', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  const s = await new FileStore(dir).init()
  const sess = await s.createSession('alex', 'Alex', 1000)
  // Write the legacy raw row straight to the transcript, bypassing append.
  const legacy = { id: 'legacy-1', sessionId: sess.sessionId, from: 'admin', text: RAW_IG, attachments: [], replyTo: null, ts: 1001 }
  await fs.appendFile(s._file(sess.sessionId), JSON.stringify(legacy) + '\n')
  const snap = await s.replySnapshot([sess.sessionId], 'legacy-1')
  assert.equal(snap.excerpt, CLEAN_IG)
  const sum = await s.sessionSummary(sess.sessionId)
  assert.equal(sum.lastText, CLEAN_IG)
  // Cleaned before the cut: a long preamble pushing the identifier past the
  // excerpt limit must not leave a half-identifier either.
  const pad = 'x'.repeat(REPLY_EXCERPT_MAX - 60)
  await fs.appendFile(s._file(sess.sessionId), JSON.stringify({ ...legacy, id: 'legacy-2', text: `${pad} ${RAW_IG}` }) + '\n')
  const snap2 = await s.replySnapshot([sess.sessionId], 'legacy-2')
  assert.ok(!/igsh/.test(snap2.excerpt))
})

test('a guest message with an Instagram link is stored and delivered clean (end-to-end)', async () => {
  await withServer(async (base, dataDir) => {
    const g = await guestAuth(base, 'ig-guest')
    const a = await adminAuth(base)
    const gws = await wsOpen(base, g.token)
    const aws = await wsOpen(base, a.token)
    const got = []
    aws.on('message', (d) => got.push(JSON.parse(String(d))))
    await settle()
    aws.send(JSON.stringify({ type: 'open', sessionId: g.sessionId }))
    await settle()
    gws.send(JSON.stringify({ type: 'send', text: RAW_IG }))
    await settle()
    const delivered = got.find((f) => f.type === 'message')
    assert.equal(delivered.message.text, CLEAN_IG)
    gws.close(); aws.close()
    const files = (await fs.readdir(dataDir, { recursive: true })).filter((f) => f.endsWith('.jsonl'))
    const all = (await Promise.all(files.map((f) => fs.readFile(path.join(dataDir, f), 'utf8')))).join('\n')
    assert.ok(all.includes(CLEAN_IG))
    assert.ok(!/igsh|utm_source/.test(all))
  })
})

// --- Voice and video notes ---------------------------------------------------

test('a recording is stored by kind, with its own cap, its length, and no thumbnails', async () => {
  const b = await tmpBlobs()
  const rec = (mime, bytes, extra) => b.write(Readable.from([Buffer.from(bytes)]), { mime, name: 'note', ...extra })

  const voice = await rec('audio/webm', 'VOICE', { duration: '12.34' })
  assert.equal(voice.kind, 'audio')
  assert.equal(voice.duration, 12.3) // rounded: it is a label, not a measurement
  const clip = await rec('video/webm', 'CLIP', { duration: 5 })
  assert.equal(clip.kind, 'video')

  // Same container, different kind: each must read back as what it was sent as.
  assert.equal((await b.read(voice.blobId)).mime, 'audio/webm')
  assert.equal((await b.read(clip.blobId)).mime, 'video/webm')
  assert.equal((await b.read((await rec('audio/mp4', 'M4A')).blobId)).mime, 'audio/mp4')
  assert.equal((await b.read((await rec('video/mp4', 'MP4')).blobId)).mime, 'video/mp4')

  // A length that is not a positive number is dropped, never stored as junk.
  for (const bad of ['abc', -3, 0, undefined, 'Infinity']) {
    assert.equal((await rec('audio/ogg', `x${bad}`, { duration: bad })).duration, undefined)
  }
  // An image never carries one, whatever the header said.
  assert.equal((await rec('image/png', 'PNG', { duration: 9 })).duration, undefined)

  // No renditions, and asking for one neither queues work nor logs a failure.
  assert.equal(await b.queueThumbs(clip.blobId), false)
  assert.equal(await b.thumb(clip.blobId, 'md'), null)
  assert.ok(!b._failed.has(clip.blobId)) // not even attempted
  // The thumbnail backfill and the gif importer only ever see pictures.
  assert.deepEqual(await b.listIds(), [(await rec('image/png', 'PNG')).blobId])
  assert.equal(BlobStore.mimeForExt('.mp4'), null)
  assert.equal(BlobStore.mimeForExt('.webm'), null)
  assert.equal(BlobStore.mimeForExt('.gif'), 'image/gif')

  // Past the image cap is fine for a recording; past its own cap is not.
  const big = await b.write(Readable.from([Buffer.alloc(MAX_BYTES + 1)]), { mime: 'video/mp4', name: 'big' })
  assert.equal(big.size, MAX_BYTES + 1)
  await assert.rejects(
    b.write(Readable.from([Buffer.alloc(MAX_MEDIA_BYTES + 1)]), { mime: 'video/mp4', name: 'huge' }),
    (e) => e instanceof TooLarge,
  )
  assert.ok(!(await fs.readdir(b.dir)).some((f) => f.startsWith('.tmp-'))) // partial cleaned up
})

test('a quote and a history row say which kind of recording, and nothing new for a photo', async () => {
  const s = await tmpStore()
  const sess = await s.createSession('ann', 'Ann', 1000)
  const photo = await s.append(sess.sessionId, { from: 'guest', text: '', attachments: [{ id: 'p', kind: 'image', blobId: 'x' }] }, 1001)
  const voice = await s.append(sess.sessionId, { from: 'guest', text: '', attachments: [{ id: 'v', kind: 'audio', blobId: 'y' }] }, 1002)

  const q1 = await s.replySnapshot([sess.sessionId], photo.id)
  assert.equal(q1.media, true)
  assert.ok(!('mediaKind' in q1))
  const q2 = await s.replySnapshot([sess.sessionId], voice.id)
  assert.equal(q2.mediaKind, 'audio')
})

// --- thread fun: effects and widgets -----------------------------------------
// A widget is a message whose body is a small shared thing (countdown,
// question, tic-tac-toe). The part that must not leak is the question: neither
// side's answer may leave the server toward the other until both are in, on
// ANY outgoing path. So most of these run over real sockets and look at every
// frame a side ever received, not just the one they expected.

import { cleanWidget, maskFor, EFFECTS } from './store.js'
import { QUESTIONS, questionOfTheDay } from './questions.js'

const jstr = (v) => JSON.stringify(v)
const everything = (side, from = 0) => jstr(side.seen.slice(from))
const messagesOf = (side) => side.seen.filter((f) => f.type === 'message').map((f) => f.message)
const FUTURE = () => Date.now() + 3 * 24 * HOUR

// A guest and an admin who is looking at that guest's thread.
async function pair(base, nickname) {
  const g = await guestAuth(base, nickname)
  const a = await adminAuth(base)
  const guest = await wsWatch(base, g.token)
  const admin = await wsWatch(base, a.token)
  await settle()
  admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
  await settle()
  return { g, a, guest, admin, sessionId: g.sessionId }
}

test('questions.js: a long list of short, plain questions, and the day rolls on the New York clock', () => {
  assert.ok(QUESTIONS.length >= 60)
  assert.equal(new Set(QUESTIONS).size, QUESTIONS.length, 'no repeats')
  for (const q of QUESTIONS) {
    assert.ok(q.length > 10 && q.length <= 200, q)
    assert.ok(q.endsWith('?'), q)
    assert.ok(!/secret|covert|job|keeper|toast/i.test(q), `must not name the product or cover: ${q}`)
  }
  const late = Date.UTC(2026, 11, 31, 4, 59) // 23:59 on Dec 31 in New York
  const early = Date.UTC(2026, 11, 31, 5, 0) // midnight, Jan 1 in New York
  assert.equal(questionOfTheDay(late).day, '2026-12-30')
  assert.equal(questionOfTheDay(early).day, '2026-12-31')
  assert.equal(questionOfTheDay(Date.UTC(2027, 0, 1, 5, 0)).day, '2027-01-01')
  assert.deepEqual(questionOfTheDay(late), questionOfTheDay(late - 1000), 'same day, same question')
  assert.notEqual(questionOfTheDay(late).q, questionOfTheDay(early).q, 'next day, next question')
})

test('effect: stored when it is confetti or hearts, dropped (message kept) for anything else', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('fx', 'Fx', 1000)
  assert.deepEqual([...EFFECTS].sort(), ['confetti', 'hearts'])
  const a = await s.append(sessionId, { from: 'guest', text: 'yay', effect: 'confetti' }, 1001)
  const b = await s.append(sessionId, { from: 'guest', text: 'aww', effect: 'hearts' }, 1002)
  const c = await s.append(sessionId, { from: 'guest', text: 'meh', effect: 'lasers' }, 1003)
  const d = await s.append(sessionId, { from: 'guest', text: 'hm', effect: { toString: 'confetti' } }, 1004)
  const e = await s.append(sessionId, { from: 'guest', text: 'plain' }, 1005)
  assert.equal(a.effect, 'confetti')
  assert.equal(b.effect, 'hearts')
  for (const r of [c, d, e]) assert.ok(!('effect' in r), 'absent, not null')
  const back = await s.getSession(sessionId)
  assert.deepEqual(back.map((m) => m.effect), ['confetti', 'hearts', undefined, undefined, undefined])
})

test('effect over the socket: both sides get the message with it, from either side, and a bogus one is dropped', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'fxsock')
    guest.ws.send(jstr({ type: 'send', text: 'happy birthday', effect: 'confetti' }))
    await settle()
    for (const side of [guest, admin]) assert.equal(side.last('message').message.effect, 'confetti')
    admin.ws.send(jstr({ type: 'send', sessionId, text: 'love', effect: 'hearts' }))
    await settle()
    for (const side of [guest, admin]) assert.equal(side.last('message').message.effect, 'hearts')
    admin.ws.send(jstr({ type: 'send', sessionId, text: 'nope', effect: 'rain' }))
    guest.ws.send(jstr({ type: 'send', text: 'nope too', effect: 7 }))
    await settle()
    const sent = messagesOf(admin).slice(-2)
    assert.deepEqual(sent.map((m) => m.text).sort(), ['nope', 'nope too'], 'still sent')
    for (const m of sent) assert.ok(!('effect' in m))
    guest.ws.close(); admin.ws.close()
  })
})

test('history carries seenAt for the admin too: the marker as it was before this open', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'seen-admin')
    const a = await adminAuth(base)
    const guest = await wsWatch(base, g.token)
    const admin = await wsWatch(base, a.token)
    await settle()
    const guestSeenAtConnect = guest.last('history').seenAt
    assert.equal(typeof guestSeenAtConnect, 'number', 'the guest still gets it, as before')
    assert.ok('adminLastLoginAt' in guest.last('history'))

    admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
    await settle()
    const first = admin.last('history')
    assert.equal(first.seenAt, 0, 'never opened before')
    assert.equal(first.archived, false)
    const t1 = Date.now()
    admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
    await settle()
    const second = admin.last('history')
    assert.ok(second.seenAt > 0 && second.seenAt <= t1, 'the previous open, not this one')
    guest.ws.close(); admin.ws.close()
  })
})

test('widget validation: every bad request writes nothing and sends nothing back', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'badwidgets')
    const now = Date.now()
    const bad = [
      'countdown', null, 7, [], [{ kind: 'ttt' }], {}, { kind: 'poll' }, { kind: 'constructor' }, { kind: ['ttt'] },
      { kind: 'countdown' },
      { kind: 'countdown', title: '', at: now + HOUR },
      { kind: 'countdown', title: '   ', at: now + HOUR },
      { kind: 'countdown', title: 'x'.repeat(81), at: now + HOUR },
      { kind: 'countdown', title: 'x'.repeat(2_000_000), at: now + HOUR },
      { kind: 'countdown', title: 42, at: now + HOUR },
      { kind: 'countdown', title: 'Trip', at: now - 1000 },
      { kind: 'countdown', title: 'Trip', at: 0 },
      { kind: 'countdown', title: 'Trip', at: now + 6 * 365 * 24 * HOUR },
      { kind: 'countdown', title: 'Trip', at: String(now + HOUR) },
      { kind: 'countdown', title: 'Trip', at: null },
      { kind: 'countdown', title: 'Trip', at: 1e400 },
      { kind: 'question', q: '' },
      { kind: 'question', q: '   ' },
      { kind: 'question', q: 'x'.repeat(201) },
      { kind: 'question', q: 'x'.repeat(2_000_000) },
      { kind: 'question', q: 12 },
      { kind: 'question', q: null },
      { kind: 'question', q: { a: 1 } },
    ]
    for (const widget of bad) {
      guest.ws.send(jstr({ type: 'send', widget }))
      admin.ws.send(jstr({ type: 'send', sessionId, widget }))
    }
    await settle(); await settle()
    assert.equal(messagesOf(guest).length, 0)
    assert.equal(messagesOf(admin).length, 0)

    // The edge that IS allowed, and a widget wins over the text beside it.
    guest.ws.send(jstr({ type: 'send', text: 'ignored', gifId: 'nope', effect: 'confetti', widget: { kind: 'countdown', title: 'x'.repeat(80), at: now + HOUR } }))
    admin.ws.send(jstr({ type: 'send', sessionId, widget: { kind: 'question', q: 'q'.repeat(200) } }))
    await settle()
    const [c, q] = messagesOf(admin)
    assert.equal(c.widget.title.length, 80)
    assert.equal(c.text, '')
    assert.deepEqual(c.attachments, [])
    assert.ok(!('effect' in c), 'effect is ignored with a widget')
    assert.equal(q.widget.q.length, 200)

    // Still alive and answering after all of that.
    admin.ws.send(jstr({ type: 'open', sessionId }))
    await settle()
    assert.equal(admin.last('history').messages.length, 2)
    guest.ws.close(); admin.ws.close()
  })
})

test('cleanWidget copies only the fields it knows', () => {
  const now = 1_000_000
  assert.deepEqual(cleanWidget({ kind: 'ttt', board: [1], x: 'admin', evil: true }, now), { kind: 'ttt' })
  assert.deepEqual(
    cleanWidget({ kind: 'countdown', title: '  Trip ', at: now + 5, answers: { admin: 'x' } }, now),
    { kind: 'countdown', title: 'Trip', at: now + 5 })
  assert.deepEqual(cleanWidget({ kind: 'question', q: ' Why? ', answers: { admin: 'x' }, day: 'zzz' }, now),
    { kind: 'question', q: 'Why?' })
})

test('countdown is delivered intact to both sides and again in history', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'cd')
    const at = FUTURE()
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'countdown', title: '  Our trip ', at } }))
    await settle()
    for (const side of [guest, admin]) {
      const m = side.last('message').message
      assert.deepEqual(m.widget, { kind: 'countdown', title: 'Our trip', at })
      assert.equal(m.from, 'guest')
      assert.equal(m.text, '')
    }
    // An action on a countdown is nothing.
    const id = admin.last('message').message.id
    const before = everything(admin).length
    admin.ws.send(jstr({ type: 'widget', sessionId, messageId: id, action: { answer: 'x' } }))
    admin.ws.send(jstr({ type: 'widget', sessionId, messageId: id, action: { cell: 1 } }))
    await settle()
    assert.equal(everything(admin).length, before)
    admin.ws.send(jstr({ type: 'open', sessionId }))
    await settle()
    assert.deepEqual(admin.last('history').messages[0].widget, { kind: 'countdown', title: 'Our trip', at })
    guest.ws.close(); admin.ws.close()
  })
})

test('the daily question is the same for both sides, and a thread gets one per day', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'daily')
    const today = questionOfTheDay()
    admin.ws.send(jstr({ type: 'send', sessionId, widget: { kind: 'question' } }))
    await settle()
    const [gm, am] = [guest.last('message').message, admin.last('message').message]
    assert.equal(gm.widget.q, am.widget.q)
    assert.equal(gm.widget.day, am.widget.day)
    assert.equal(gm.widget.q, today.q)
    assert.deepEqual(gm.widget.answered, { guest: false, admin: false })
    assert.deepEqual(gm.widget.answers, {})

    // A second ask the same day, from either side, appends nothing.
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'question' } }))
    admin.ws.send(jstr({ type: 'send', sessionId, widget: { kind: 'question' } }))
    await settle()
    assert.equal(messagesOf(guest).length, 1)
    // Custom questions are not limited, and carry no day.
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'question', q: ' What now? ' } }))
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'question', q: 'What now?' } }))
    await settle()
    const all = messagesOf(guest)
    assert.equal(all.length, 3)
    assert.equal(all[1].widget.q, 'What now?')
    assert.ok(!('day' in all[1].widget))
    guest.ws.close(); admin.ws.close()
  })
})

test('daily question: two simultaneous asks write one; the next day is a new question', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('dq', 'Dq', 1000)
  const t = Date.UTC(2026, 5, 10, 16)
  const both = await Promise.all([
    s.createWidget(sessionId, 'guest', { kind: 'question' }, t),
    s.createWidget(sessionId, 'admin', { kind: 'question' }, t + 1),
  ])
  assert.equal(both.filter(Boolean).length, 1)
  assert.equal((await s.getSession(sessionId)).length, 1)
  const next = await s.createWidget(sessionId, 'admin', { kind: 'question' }, t + 24 * HOUR)
  assert.ok(next, 'a new day allows a new one')
  assert.notEqual(next.widget.q, both.find(Boolean).widget.q)
  assert.equal(await s.createWidget('nope', 'guest', { kind: 'ttt' }, t), null, 'unknown thread')
  assert.equal(await s.createWidget('__proto__', 'guest', { kind: 'ttt' }, t), null)
})

test('question answers never reach the other side until both have answered, on any path', async () => {
  await withServer(async (base) => {
    const { g, guest, admin, sessionId } = await pair(base, 'masking')
    const GS = 'GUEST-SECRET-ANSWER'
    const AS = 'ADMIN-SECRET-ANSWER'
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'question', q: 'What is your favourite?' } }))
    await settle()
    const qid = admin.last('message').message.id
    const mark = { g: guest.seen.length, a: admin.seen.length }

    // 1. The guest answers: update frames, each side its own view.
    guest.ws.send(jstr({ type: 'widget', messageId: qid, action: { answer: `  ${GS}  ` } }))
    await settle()
    const gu = guest.last('update'), au = admin.last('update')
    assert.equal(gu.message.id, qid)
    assert.deepEqual(gu.message.widget.answers, { guest: GS }, 'trimmed, and mine is shown to me')
    assert.deepEqual(gu.message.widget.answered, { guest: true, admin: false })
    assert.deepEqual(au.message.widget.answers, {}, 'the admin gets the fact, not the words')
    assert.deepEqual(au.message.widget.answered, { guest: true, admin: false })
    assert.ok(!au.message.widget.revealed && !gu.message.widget.revealed)

    // 2. Every other way the admin can be handed that message.
    admin.ws.send(jstr({ type: 'open', sessionId }))
    admin.ws.send(jstr({ type: 'older', sessionId }))
    admin.ws.send(jstr({ type: 'send', sessionId, text: 'replying', replyToId: qid }))
    admin.ws.send(jstr({ type: 'react', sessionId, messageId: qid, emoji: '👍' }))
    admin.ws.send(jstr({ type: 'history-list', sessionId }))
    admin.ws.send(jstr({ type: 'inbox' }))
    await settle()
    const reply = messagesOf(admin).find((m) => m.text === 'replying')
    assert.equal(reply.replyTo.excerpt, 'Question', 'a quote says what it is, not what it holds')
    assert.equal(admin.last('history').messages.find((m) => m.id === qid).widget.answers.guest, undefined)
    assert.equal(admin.last('older').messages.find((m) => m.id === qid).widget.answers.guest, undefined)
    assert.equal(admin.last('history-list').rows.at(-1).lastText.includes(GS), false)
    assert.equal(everything(admin, mark.a).includes(GS), false, 'nowhere in anything the admin received')

    // 3. The admin answers: the first reveal, to both, as one object each.
    const markB = { g: guest.seen.length, a: admin.seen.length }
    admin.ws.send(jstr({ type: 'widget', sessionId, messageId: qid, action: { answer: AS } }))
    await settle()
    for (const side of [guest, admin]) {
      const w = side.last('update').message.widget
      assert.deepEqual(w.answers, { guest: GS, admin: AS })
      assert.equal(w.revealed, true)
      assert.deepEqual(w.answered, { guest: true, admin: true })
    }

    // 4. Final: neither can change it, and nothing is sent for the attempt.
    const markC = { g: guest.seen.length, a: admin.seen.length }
    guest.ws.send(jstr({ type: 'widget', messageId: qid, action: { answer: 'changed my mind' } }))
    admin.ws.send(jstr({ type: 'widget', sessionId, messageId: qid, action: { answer: 'me too' } }))
    await settle()
    assert.equal(guest.seen.length, markC.g)
    assert.equal(admin.seen.length, markC.a)

    // 5. Revealed on every read path afterwards, to both.
    guest.ws.send(jstr({ type: 'older' }))
    admin.ws.send(jstr({ type: 'older', sessionId }))
    await settle()
    for (const side of [guest, admin]) {
      assert.deepEqual(side.last('older').messages.find((m) => m.id === qid).widget.answers, { guest: GS, admin: AS })
    }
    // ...and the reply quote still holds no words of the answer.
    assert.ok(!jstr(messagesOf(guest).find((m) => m.text === 'replying').replyTo).includes(AS))
    guest.ws.close(); admin.ws.close()
  })
})

test('the guest side of a question is masked too: the admin answer stays off every guest path until she answers', async () => {
  await withServer(async (base, dataDir) => {
    const { g, guest, admin, sessionId } = await pair(base, 'masking2')
    const GS = 'GUEST-SECRET-TWO'
    const AS = 'ADMIN-SECRET-TWO'
    admin.ws.send(jstr({ type: 'send', sessionId, widget: { kind: 'question', q: 'Tell me something' } }))
    await settle()
    const qid = guest.last('message').message.id
    admin.ws.send(jstr({ type: 'widget', sessionId, messageId: qid, action: { answer: AS } }))
    await settle()
    assert.deepEqual(admin.last('update').message.widget.answers, { admin: AS })
    assert.deepEqual(guest.last('update').message.widget.answers, {})
    assert.deepEqual(guest.last('update').message.widget.answered, { guest: false, admin: true })

    guest.ws.send(jstr({ type: 'older' }))
    guest.ws.send(jstr({ type: 'send', text: 'hm', replyToId: qid }))
    guest.ws.send(jstr({ type: 'react', messageId: qid, emoji: '❤️' }))
    guest.ws.send(jstr({ type: 'locate', id: qid }))
    await settle()
    // A fresh connection gets a fresh history.
    guest.ws.close()
    const again = await wsWatch(base, g.token)
    await settle()
    assert.equal(guest.seen.some((f) => jstr(f).includes(AS)), false, 'not on the first socket')
    assert.equal(everything(again).includes(AS), false, 'not in the history of a new one')
    assert.deepEqual(again.last('history').messages.find((m) => m.id === qid).widget.answers, {})

    // The guest answering makes both visible, to the live admin too.
    again.ws.send(jstr({ type: 'widget', messageId: qid, action: { answer: GS } }))
    await settle()
    for (const side of [again, admin]) {
      assert.deepEqual(side.last('update').message.widget.answers, { guest: GS, admin: AS })
    }
    // On disk the raw answers are what they are: events, not on the message row.
    const rows = (await fs.readFile(path.join(dataDir, `${sessionId}.jsonl`), 'utf8')).trim().split('\n').map(JSON.parse)
    assert.ok(rows.some((r) => r.type === 'widget-event' && r.action.answer === AS))
    assert.ok(!jstr(rows.find((r) => r.id === qid)).includes(AS))
    again.ws.close(); admin.ws.close()
  })
})

test('a past thread handed back to the guest does not leak the admin answer through older', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, 'pastq')
    const a = await adminAuth(base)
    const admin = await wsWatch(base, a.token)
    const gws = await wsWatch(base, g.token)
    await settle()
    admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
    await settle()
    admin.ws.send(jstr({ type: 'send', sessionId: g.sessionId, widget: { kind: 'question', q: 'Old one?' } }))
    await settle()
    const qid = admin.last('message').message.id
    admin.ws.send(jstr({ type: 'widget', sessionId: g.sessionId, messageId: qid, action: { answer: 'PAST-ADMIN-SECRET' } }))
    await settle()
    gws.ws.close()
    // A new session supersedes (archives) the old one; restoring shares it.
    const fresh = await fetch(base + '/api/session/new', {
      method: 'POST', headers: { authorization: `Bearer ${g.token}` },
    }).then((r) => r.json())
    admin.ws.send(jstr({ type: 'restore', sessionId: g.sessionId }))
    await settle()
    const guest = await wsWatch(base, fresh.token)
    await settle()
    assert.equal(guest.last('history').past.length, 1)
    guest.ws.send(jstr({ type: 'older', sessionId: g.sessionId }))
    await settle()
    const seen = guest.last('older').messages.find((m) => m.id === qid)
    assert.deepEqual(seen.widget.answered, { guest: false, admin: true })
    assert.deepEqual(seen.widget.answers, {})
    assert.equal(everything(guest).includes('PAST-ADMIN-SECRET'), false)
    // Her answer in a thread that is not hers to write in goes nowhere.
    guest.ws.send(jstr({ type: 'widget', sessionId: g.sessionId, messageId: qid, action: { answer: 'sneaky' } }))
    await settle()
    admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
    await settle()
    assert.deepEqual(admin.last('history').messages.find((m) => m.id === qid).widget.answered, { guest: false, admin: true })
    guest.ws.close(); admin.ws.close()
  })
})

test('maskFor is stingy by default: no role, or a made-up one, sees no answer before both are in', () => {
  const raw = { id: 'm', widget: { kind: 'question', q: 'Q?', answers: { guest: 'g', admin: 'a' } } }
  const half = { id: 'm', widget: { kind: 'question', q: 'Q?', answers: { guest: 'g' } } }
  assert.deepEqual(maskFor(half).widget.answers, {})
  assert.deepEqual(maskFor(half, 'nobody').widget.answers, {})
  assert.deepEqual(maskFor(half, '__proto__').widget.answers, {})
  assert.deepEqual(maskFor(half, 'guest').widget.answers, { guest: 'g' })
  assert.deepEqual(maskFor(half, 'admin').widget.answers, {})
  assert.deepEqual(maskFor(raw).widget.answers, { guest: 'g', admin: 'a' })
  const other = { id: 'x', text: 'hi' }
  assert.equal(maskFor(other, 'guest'), other, 'anything else passes through untouched')
})

test('tic-tac-toe: X is the sender and moves first, turns alternate, a taken cell and the wrong turn are ignored', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'ttt1')
    admin.ws.send(jstr({ type: 'send', sessionId, widget: { kind: 'ttt' } }))
    await settle()
    const id = guest.last('message').message.id
    const w0 = guest.last('message').message.widget
    assert.deepEqual(w0, { kind: 'ttt', board: Array(9).fill(null), x: 'admin', next: 'admin', winner: null, line: null })

    const move = (side, cell, extra = {}) => side.ws.send(jstr({ type: 'widget', messageId: id, sessionId, action: { cell }, ...extra }))
    const nUpdates = () => admin.seen.filter((f) => f.type === 'update').length
    let n = nUpdates()
    move(guest, 4) // not her turn: the admin is X
    await settle()
    assert.equal(nUpdates(), n, 'out of turn is ignored')

    move(admin, 4)
    await settle()
    for (const side of [guest, admin]) {
      const w = side.last('update').message.widget
      assert.equal(w.board[4], 'admin')
      assert.equal(w.next, 'guest')
    }
    n = nUpdates()
    move(admin, 0) // twice in a row
    move(guest, 4) // occupied
    await settle()
    assert.equal(nUpdates(), n)
    move(guest, 0)
    await settle()
    assert.equal(admin.last('update').message.widget.board[0], 'guest')
    assert.equal(admin.last('update').message.widget.next, 'admin')
    guest.ws.close(); admin.ws.close()
  })
})

test('tic-tac-toe: a winning line ends the game, and nothing moves after the end', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'ttt2')
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'ttt' } }))
    await settle()
    const id = admin.last('message').message.id
    const play = async (side, cell) => {
      side.ws.send(jstr({ type: 'widget', messageId: id, sessionId, action: { cell } }))
      await settle()
    }
    // Guest is X: 0 1 2 across the top.
    await play(guest, 0); await play(admin, 3); await play(guest, 1); await play(admin, 4)
    assert.equal(guest.last('update').message.widget.winner, null)
    await play(guest, 2)
    for (const side of [guest, admin]) {
      const w = side.last('update').message.widget
      assert.equal(w.winner, 'guest')
      assert.deepEqual(w.line, [0, 1, 2])
      assert.equal(w.next, null)
    }
    const n = admin.seen.length
    await play(admin, 5); await play(guest, 6); await play(admin, 8)
    assert.equal(admin.seen.length, n, 'no moves after the end')
    guest.ws.close(); admin.ws.close()
  })
})

test('tic-tac-toe: a full board with no line is a draw', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('draw', 'Draw', 1000)
  const msg = await s.createWidget(sessionId, 'guest', { kind: 'ttt' }, 1001)
  // X O X / X O O / O X X, played in turn from the guest (X).
  const order = [[0, 'guest'], [1, 'admin'], [2, 'guest'], [4, 'admin'], [3, 'guest'], [5, 'admin'], [7, 'guest'], [6, 'admin'], [8, 'guest']]
  let t = 2000
  for (const [cell, who] of order) {
    assert.equal(await s.widgetAction(sessionId, msg.id, who, { cell }, t++), true, `cell ${cell}`)
  }
  const w = (await s.getMessage(sessionId, msg.id)).widget
  assert.equal(w.winner, 'draw')
  assert.equal(w.next, null)
  assert.equal(w.line, null)
  assert.equal(await s.widgetAction(sessionId, msg.id, 'admin', { cell: 0 }, t++), false)
})

test('tic-tac-toe: concurrent moves from both sides cannot both land', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('race', 'Race', 1000)
  const msg = await s.createWidget(sessionId, 'guest', { kind: 'ttt' }, 1001)
  const r = await Promise.all([
    s.widgetAction(sessionId, msg.id, 'guest', { cell: 0 }, 2000),
    s.widgetAction(sessionId, msg.id, 'guest', { cell: 1 }, 2001),
    s.widgetAction(sessionId, msg.id, 'admin', { cell: 0 }, 2002),
    s.widgetAction(sessionId, msg.id, 'admin', { cell: 2 }, 2003),
  ])
  assert.deepEqual(r, [true, false, false, true])
  const w = (await s.getMessage(sessionId, msg.id)).widget
  assert.deepEqual(w.board.filter(Boolean), ['guest', 'admin'])
})

test('widget actions that are the wrong shape are ignored and the server keeps going', async () => {
  await withServer(async (base) => {
    const { guest, admin, sessionId } = await pair(base, 'shapes')
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'ttt' } }))
    await settle()
    const id = admin.last('message').message.id
    const n = admin.seen.length
    const actions = [null, undefined, 'x', 4, [], {}, { cell: '4' }, { cell: 9 }, { cell: -1 }, { cell: 1.5 },
      { cell: null }, { cell: [4] }, { cell: { a: 1 } }, { cell: 1e400 }, { answer: 'hi' }, { answer: 'x'.repeat(5_000_000) }]
    for (const action of actions) {
      guest.ws.send(jstr({ type: 'widget', messageId: id, action }))
      admin.ws.send(jstr({ type: 'widget', sessionId, messageId: id, action }))
    }
    for (const messageId of [undefined, null, 5, {}, [], 'nope', '__proto__']) {
      guest.ws.send(jstr({ type: 'widget', messageId, action: { cell: 0 } }))
    }
    // A non-widget message, and a widget with no frame fields at all.
    guest.ws.send(jstr({ type: 'send', text: 'plain' }))
    await settle()
    const plain = admin.last('message').message.id
    guest.ws.send(jstr({ type: 'widget', messageId: plain, action: { cell: 0 } }))
    guest.ws.send(jstr({ type: 'widget' }))
    admin.ws.send(jstr({ type: 'widget' }))
    admin.ws.send(jstr({ type: 'widget', sessionId: {}, messageId: id, action: { cell: 0 } }))
    admin.ws.send(jstr({ type: 'widget', sessionId: '__proto__', messageId: id, action: { cell: 0 } }))
    for (const ws of [guest.ws, admin.ws]) for (const raw of ['null', '[]', '7', '"x"', 'not json', '{"type":']) ws.send(raw)
    await settle()
    assert.equal(admin.seen.slice(n).filter((f) => f.type === 'update').length, 0)
    // Alive, and the game still plays.
    guest.ws.send(jstr({ type: 'widget', messageId: id, action: { cell: 4 } }))
    await settle()
    assert.equal(admin.last('update').message.widget.board[4], 'guest')
    assert.equal(admin.last('update').message.widget.next, 'admin')
    guest.ws.close(); admin.ws.close()
  })
})

test('a guest cannot touch another thread by passing a sessionId, for a widget or for an action', async () => {
  await withServer(async (base) => {
    const zoe = await pair(base, 'zoe')
    const sam = await guestAuth(base, 'sam2')
    const samWs = await wsWatch(base, sam.token)
    await settle()
    zoe.guest.ws.send(jstr({ type: 'send', widget: { kind: 'ttt' } }))
    zoe.guest.ws.send(jstr({ type: 'send', widget: { kind: 'question', q: 'Zoe only?' } }))
    await settle()
    const [ttt, q] = messagesOf(zoe.admin)

    // Sam acts on zoe's messages, naming zoe's thread.
    samWs.ws.send(jstr({ type: 'widget', sessionId: zoe.sessionId, messageId: ttt.id, action: { cell: 0 } }))
    samWs.ws.send(jstr({ type: 'widget', sessionId: zoe.sessionId, messageId: q.id, action: { answer: 'intruder' } }))
    // ...and creates a widget "in" her thread.
    samWs.ws.send(jstr({ type: 'send', sessionId: zoe.sessionId, widget: { kind: 'countdown', title: 'Hi', at: FUTURE() } }))
    await settle()
    zoe.admin.ws.send(jstr({ type: 'open', sessionId: zoe.sessionId }))
    await settle()
    const hist = zoe.admin.last('history').messages
    assert.equal(hist.length, 2, 'nothing was added to her thread')
    assert.deepEqual(hist[0].widget.board, Array(9).fill(null))
    assert.deepEqual(hist[1].widget.answered, { guest: false, admin: false })
    assert.equal(zoe.guest.seen.filter((f) => f.type === 'update').length, 0)
    // The countdown went to sam's own thread, since that is the one his token names.
    assert.equal(samWs.last('message').message.sessionId, sam.sessionId)
    zoe.guest.ws.close(); zoe.admin.ws.close(); samWs.ws.close()
  })
})

test('a widget action lights the unread signal like a message does, and an ignored one does not', async () => {
  await withServer(async (base) => {
    const g = await guestAuth(base, SIGNAL_NICK)
    const a = await adminAuth(base)
    let guest = await wsWatch(base, g.token)
    let admin = await wsWatch(base, a.token)
    await settle()
    admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
    await settle()
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'ttt' } }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false }, 'both are in the thread')
    const id = guest.last('message').message.id

    // Admin leaves the thread; the guest's move is "your move" for them.
    admin.ws.close()
    await settle()
    guest.ws.send(jstr({ type: 'widget', messageId: id, action: { cell: 0 } }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: true })

    // Admin looks: cleared. Guest goes away, admin moves: the search icon.
    admin = await wsWatch(base, a.token)
    await settle()
    admin.ws.send(jstr({ type: 'open', sessionId: g.sessionId }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    guest.ws.close()
    await settle()
    admin.ws.send(jstr({ type: 'widget', sessionId: g.sessionId, messageId: id, action: { cell: 4 } }))
    await settle()
    assert.deepEqual(await signals(base), { search: true, briefcase: false })

    // She comes back and sees it. A move out of turn then changes nothing.
    guest = await wsWatch(base, g.token)
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false })
    guest.ws.close()
    await settle()
    admin.ws.send(jstr({ type: 'widget', sessionId: g.sessionId, messageId: id, action: { cell: 8 } }))
    await settle()
    assert.deepEqual(await signals(base), { search: false, briefcase: false }, 'ignored actions are not activity')
    admin.ws.close()
  })
})

test('an archived thread refuses a widget and an action, and writes nothing', async () => {
  await withServer(async (base, dataDir) => {
    const { guest, admin, sessionId } = await pair(base, 'arch')
    guest.ws.send(jstr({ type: 'send', widget: { kind: 'ttt' } }))
    await settle()
    const id = admin.last('message').message.id
    const file = path.join(dataDir, `${sessionId}.jsonl`)
    const before = await fs.readFile(file, 'utf8')
    admin.ws.send(jstr({ type: 'archive', sessionId }))
    await settle()
    admin.ws.send(jstr({ type: 'send', sessionId, widget: { kind: 'countdown', title: 'No', at: FUTURE() } }))
    admin.ws.send(jstr({ type: 'widget', sessionId, messageId: id, action: { cell: 0 } }))
    // The guest's socket was closed by the archive; a guest holding an older one
    // is covered by the store itself.
    await settle()
    assert.equal(await fs.readFile(file, 'utf8'), before)
    const s = await new FileStore(dataDir).init()
    assert.equal(await s.createWidget(sessionId, 'guest', { kind: 'ttt' }, Date.now()), null)
    assert.equal(await s.widgetAction(sessionId, id, 'guest', { cell: 0 }, Date.now()), false)
    assert.equal(await fs.readFile(file, 'utf8'), before)
  })
})

test('malformed widget-event rows on disk are skipped, never thrown on, and a good one after them still counts', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('junk', 'Junk', 1000)
  const q = await s.createWidget(sessionId, 'guest', { kind: 'question', q: 'Q?' }, 1001)
  const game = await s.createWidget(sessionId, 'guest', { kind: 'ttt' }, 1002)
  const file = path.join(dataDir(s), `${sessionId}.jsonl`)
  const junk = [
    '{"type":"widget-event"}',
    '{"type":"widget-event","messageId":5,"actor":"guest","action":{"cell":0}}',
    `{"type":"widget-event","messageId":"${game.id}","actor":"stranger","action":{"cell":0}}`,
    `{"type":"widget-event","messageId":"${game.id}","actor":"guest","action":null}`,
    `{"type":"widget-event","messageId":"${game.id}","actor":"guest","action":"4"}`,
    `{"type":"widget-event","messageId":"${game.id}","actor":"guest","action":{"cell":"4"}}`,
    `{"type":"widget-event","messageId":"${game.id}","actor":"guest","action":{"cell":99}}`,
    `{"type":"widget-event","messageId":"${game.id}","actor":"admin","action":{"cell":4}}`, // not admin's turn
    `{"type":"widget-event","messageId":"${q.id}","actor":"guest","action":{"answer":""}}`,
    `{"type":"widget-event","messageId":"${q.id}","actor":"guest","action":{"answer":${JSON.stringify('x'.repeat(501))}}}`,
    `{"type":"widget-event","messageId":"${q.id}","actor":"guest","action":{"answer":["a"]}}`,
    '{"type":"widget-event","messageId":"ghost","actor":"guest","action":{"answer":"hi"}}',
    '{"type":"widget-event","messageId":"__proto__","actor":"guest","action":{"answer":"hi"}}',
    'null', '7', '[]', '"widget-event"', '{"type":"widget-event"',
    // Message rows that carry something we cannot read as a widget.
    '{"id":"w1","sessionId":"x","from":"guest","text":"","attachments":[],"ts":5,"widget":"junk"}',
    '{"id":"w2","sessionId":"x","from":"guest","text":"","attachments":[],"ts":6,"widget":{"kind":"poll"}}',
    '{"id":"w3","sessionId":"x","from":"nobody","text":"","attachments":[],"ts":7,"widget":{"kind":"ttt"}}',
    '{"id":"w4","sessionId":"x","from":"guest","text":"","attachments":[],"ts":8,"widget":{"kind":"countdown","title":5}}',
  ]
  await fs.appendFile(file, junk.join('\n') + '\n')
  const before = await s.getSession(sessionId)
  assert.equal(before.length, 6)
  assert.deepEqual(before[0].widget.answers, {})
  assert.equal(before[1].widget.board.filter(Boolean).length, 0)
  for (const m of before.slice(2)) assert.ok(!('widget' in m), `unreadable widget dropped: ${m.id}`)
  // A good action after the junk still applies.
  assert.equal(await s.widgetAction(sessionId, game.id, 'guest', { cell: 4 }, 3000), true)
  assert.equal((await s.getMessage(sessionId, game.id)).widget.board[4], 'guest')
})
const dataDir = (s) => s.dir

test('old threads without effects or widgets read exactly as before', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('old', 'Old', 1000)
  const a = await s.append(sessionId, { from: 'guest', text: 'one' }, 1001)
  const b = await s.append(sessionId, { from: 'admin', text: 'two', attachments: [], replyTo: null }, 1002)
  await s.reactToMessage(sessionId, a.id, 'admin', '👍', 1003)
  const msgs = await s.getSession(sessionId)
  assert.deepEqual(msgs[0], { ...a, reactions: { admin: '👍' } })
  assert.deepEqual(msgs[1], b)
  for (const m of msgs) assert.ok(!('widget' in m) && !('effect' in m))
  assert.deepEqual(Object.keys(b).sort(), ['attachments', 'from', 'id', 'replyTo', 'sessionId', 'text', 'ts'])
  assert.deepEqual(await s.getSession(sessionId, 'guest'), msgs, 'a role changes nothing for plain messages')
  const win = await s.getWindow(sessionId, { seenAt: 0 })
  assert.deepEqual(win.messages, msgs)
  assert.equal((await s.sessionSummary(sessionId)).lastText, 'two')
  assert.equal((await s.replySnapshot([sessionId], a.id)).excerpt, 'one')
})

test('a quote and an inbox row label a widget by what it is, and carry none of its contents', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('lab', 'Lab', 1000)
  const cd = await s.createWidget(sessionId, 'guest', { kind: 'countdown', title: 'Secret Trip', at: 100_000 }, 1001)
  const q = await s.createWidget(sessionId, 'guest', { kind: 'question', q: 'Why?' }, 1002)
  await s.widgetAction(sessionId, q.id, 'guest', { answer: 'LABEL-LEAK' }, 1003)
  const g = await s.createWidget(sessionId, 'guest', { kind: 'ttt' }, 1004)
  for (const [m, label] of [[cd, 'Countdown'], [q, 'Question'], [g, 'Game']]) {
    const snap = await s.replySnapshot([sessionId], m.id)
    assert.equal(snap.excerpt, label)
    assert.equal(snap.media, false)
    assert.ok(!jstr(snap).includes('Secret Trip') && !jstr(snap).includes('LABEL-LEAK'))
  }
  assert.equal((await s.sessionSummary(sessionId)).lastText, 'Game')
  await s.createWidget(sessionId, 'admin', { kind: 'question', q: 'Again?' }, 1005)
  assert.equal((await s.sessionSummary(sessionId)).lastText, 'Question')
  // The summary counts a widget as a message, and an action is not one.
  assert.equal((await s.sessionSummary(sessionId)).count, 4)
})

test('a widget action counts as activity from its side, and an ignored one moves no clock', async () => {
  const s = await tmpStore()
  const { sessionId } = await s.createSession('clk', 'Clk', 1000)
  const g = await s.createWidget(sessionId, 'admin', { kind: 'ttt' }, 2000)
  assert.equal(s.getMeta(sessionId).lastAdminMsgAt, 2000)
  assert.equal(await s.widgetAction(sessionId, g.id, 'guest', { cell: 0 }, 3000), false) // admin is X
  assert.equal(s.getMeta(sessionId).lastActivityAt, 2000)
  assert.equal(await s.widgetAction(sessionId, g.id, 'admin', { cell: 0 }, 4000), true)
  assert.equal(s.getMeta(sessionId).lastAdminMsgAt, 4000)
  assert.equal(await s.widgetAction(sessionId, g.id, 'guest', { cell: 1 }, 5000), true)
  assert.equal(s.getMeta(sessionId).lastGuestMsgAt, 5000)
  assert.equal(s.getMeta(sessionId).lastActivityAt, 5000)
})
