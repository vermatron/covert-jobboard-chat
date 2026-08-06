// Self-checks for the non-trivial logic: store ordering/archive, code
// determinism, rate limiting, and the 60-min session window.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FileStore, SIXTY_MIN, REACTIONS } from './store.js'
import { BlobStore, TooLarge, BadType, MAX_BYTES } from './blobs.js'
import { computeCode, RateLimiter } from './auth.js'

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

// Boot the real server as a child process (the way a browser actually talks
// to it) so the /api/auth `resumed` flag is checked end-to-end, not just via
// the store it delegates to.
async function withServer(fn) {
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const base = `http://localhost:${port}`
  try {
    // Wait for the server to start accepting connections.
    for (let i = 0; i < 50; i++) {
      try { await fetch(base + '/'); break } catch { await new Promise((r) => setTimeout(r, 100)) }
    }
    await fn(base)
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

test('activeSessionFor respects the 60-min window', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('kim', 'Kim', t0)
  assert.equal(s.activeSessionFor('kim', t0 + 1000)?.sessionId, sess.sessionId)
  assert.equal(s.activeSessionFor('kim', t0 + SIXTY_MIN + 1), null) // aged out
})

test('unread admin messages keep a session resumable up to 2 days for a guest who never reconnects', async () => {
  const s = await tmpStore()
  const t0 = 1_000_000
  const sess = await s.createSession('leo', 'Leo', t0)
  const id = sess.sessionId
  // No unread + past 60 min => not resumable (normal rule).
  assert.equal(s.activeSessionFor('leo', t0 + SIXTY_MIN + 1), null)
  // Admin messages after the guest's seen mark => unread.
  await s.append(id, { from: 'admin', text: 'you around?' }, t0 + 10)
  const twoHrs = t0 + 2 * SIXTY_MIN
  assert.equal(s.activeSessionFor('leo', twoHrs)?.sessionId, id) // still resumable past 60 min
  // ...but not forever: past 2 days it finally drops.
  assert.equal(s.activeSessionFor('leo', t0 + 10 + 2 * 24 * SIXTY_MIN + 1), null)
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
  // have nothing left keeping it alive past 60 min of the ORIGINAL message.
  const m = s.getMeta(id)
  assert.ok(m.guestSeenAt >= m.lastAdminMsgAt) // fallback disarmed by the reconnect

  // Still within 60 min of the reconnect (not the original message) -> the
  // PRIMARY window carries it, driven by touch(), not the disarmed fallback.
  assert.equal(s.activeSessionFor('leo', reconnectAt + SIXTY_MIN - 1000)?.sessionId, id)
})

test('presence through a quiet stretch keeps the SAME session resumable past 60 min', async () => {
  // Regression test for the actual bug: an away-timer-driven guest reconnects
  // often without typing. touch() must keep lastActivityAt fresh so the
  // primary 60-min window never closes while someone is actually there.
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

  // Simulate ~20 re-auths across more than an hour, none of them typing -
  // just the away timer forcing reconnects, each touching presence and
  // marking seen (as the guest WS connect handler does on every reconnect).
  let t = t0 + 5 * 60_000
  for (let i = 0; i < 25; i++) {
    t += 3 * 60_000 // every 3 minutes, like the 2-min away timer forcing re-auth
    await s.touch(id, t)
    await s.markGuestSeen(id, t)
  }
  // t is now well past t0 + 5min + 75min, i.e. more than 60 min after the
  // last TYPED message - the old bug would have aged this out long ago.
  // guestSeenAt is also now past lastAdminMsgAt, so the 2-day fallback is
  // disarmed too - only touch() driven presence can keep this resumable.
  assert.ok(t - (t0 + 5 * 60_000) > SIXTY_MIN)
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
  // have made the window unconditionally longer than 60 minutes for an
  // actually-absent guest.
  assert.equal(s.activeSessionFor('nia', t0 + SIXTY_MIN + 1), null)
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

  await s.reactToMessage(sess.sessionId, rec.id, 'admin', emoji1, t0 + SIXTY_MIN + 1000)

  const after = s.getMeta(sess.sessionId)
  assert.equal(after.lastActivityAt, before.lastActivityAt) // unchanged - not presence
  assert.equal(after.lastGuestMsgAt, before.lastGuestMsgAt)
  assert.equal(after.lastAdminMsgAt, before.lastAdminMsgAt) // still undefined - reacting isn't sending
  // The session has aged out of the 60-min window and has no unread admin
  // message (the admin only reacted, never sent), so it correctly reads as
  // not resumable - a reaction must not keep a dead session alive either.
  assert.equal(s.activeSessionFor('finn', t0 + SIXTY_MIN + 1000), null)
})

test('rate limiter refuses after max attempts in window', () => {
  const rl = new RateLimiter({ max: 3, windowMs: 1000 })
  assert.equal(rl.allow('ip', 0), true)
  assert.equal(rl.allow('ip', 1), true)
  assert.equal(rl.allow('ip', 2), true)
  assert.equal(rl.allow('ip', 3), false)      // 4th within window blocked
  assert.equal(rl.allow('ip', 1500), true)    // window elapsed, allowed again
})
