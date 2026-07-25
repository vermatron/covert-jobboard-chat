// Self-checks for the non-trivial logic: store ordering/archive, code
// determinism, rate limiting, and the 60-min session window.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Readable } from 'node:stream'
import { FileStore, SIXTY_MIN } from './store.js'
import { BlobStore, TooLarge, BadType, MAX_BYTES } from './blobs.js'
import { computeCode, RateLimiter } from './auth.js'

async function tmpStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'store-'))
  return new FileStore(dir).init()
}

async function tmpBlobs() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'blobs-'))
  return new BlobStore(dir).init()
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

test('unread admin messages keep a session resumable up to 2 days', async () => {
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

test('rate limiter refuses after max attempts in window', () => {
  const rl = new RateLimiter({ max: 3, windowMs: 1000 })
  assert.equal(rl.allow('ip', 0), true)
  assert.equal(rl.allow('ip', 1), true)
  assert.equal(rl.allow('ip', 2), true)
  assert.equal(rl.allow('ip', 3), false)      // 4th within window blocked
  assert.equal(rl.allow('ip', 1500), true)    // window elapsed, allowed again
})
