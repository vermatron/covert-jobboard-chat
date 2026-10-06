// Inspector self-checks. Driven end-to-end - the real process, spawned against
// a seeded data directory, talked to over HTTP the way the browser does - because
// the two properties worth guarding are properties of the running service:
// that it shows what the app hides, and that looking never writes.
//
// The fixture is built with the app's own WRITABLE stores, so the transcripts
// and blobs under test are the real thing rather than hand-written JSON that
// could drift from what the server actually produces.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FileStore } from '../store.js'
import { BlobStore } from '../blobs.js'
import { GifCatalogue, GENERAL, CURATED } from '../gifs.js'
import { openReadOnly, ReadOnlyViolation, MissingDataDir } from './readonly.js'
import { isPrivate, bindIsOpen } from './net.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ENTRY = path.join(__dirname, 'index.js')
const PW = 'inspector-test-pw'

// Timestamps chosen so sam's two sessions INTERLEAVE. The app can produce this
// (an admin-started thread alongside a resumed one), and it's the case where a
// merged timeline differs from "session A's messages then session B's".
const T = { a1: 1_000_000, b1: 2_000_000, a2: 3_500_000, b2: 4_000_000 }

const bytes = (s) => Buffer.from(s)

// A data directory with everything the inspector is supposed to surface:
// a person with two sessions (one archived), an archived attachment, a blob
// nothing references, and a retired catalogue entry.
async function seed() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'inspector-data-'))
  const store = await new FileStore(dir).init()
  const blobs = await new BlobStore(dir).init()
  const catalogue = await new GifCatalogue(dir).init()

  // createSession supersedes a nickname's previous session, so this is exactly
  // how a person ends up with one archived thread and one live one.
  const a = await store.createSession('sam', 'Sam', T.a1)
  const b = await store.createSession('sam', 'sam', T.b1)

  const photo = await blobs.write(Readable.from([bytes('photo-bytes')]),
    { mime: 'image/png', name: 'holiday.png' })
  const gif = await blobs.write(Readable.from([bytes('gif-bytes')]),
    { mime: 'image/gif', name: 'shrug.gif' })
  const orphan = await blobs.write(Readable.from([bytes('nobody-points-at-me')]),
    { mime: 'image/webp', name: 'orphan.webp' })
  const retired = await blobs.write(Readable.from([bytes('retired-gif-bytes')]),
    { mime: 'image/gif', name: 'old.gif' })

  await store.append(a.sessionId, { from: 'guest', text: 'first, in the old thread' }, T.a1)
  await store.append(b.sessionId, { from: 'admin', text: 'second, in the new thread' }, T.b1)
  const withPhoto = await store.append(a.sessionId,
    { from: 'guest', text: 'third, back in the old thread', attachments: [photo] }, T.a2)
  await store.append(b.sessionId,
    { from: 'guest', text: 'fourth', attachments: [gif] }, T.b2)

  // Deleting an attachment is an append-only tombstone; the app renders it as
  // "removed". The inspector must show it, not honour the hiding.
  await store.archiveAttachment(a.sessionId, photo.id, 'admin', T.a2 + 1)

  // A second person, whose whole thread is archived.
  const c = await store.createSession('bob', 'bob', T.b1)
  await store.append(c.sessionId, { from: 'guest', text: 'bob was here' }, T.b1)
  await store.archive(c.sessionId)

  await catalogue.add({ blobId: gif.blobId, set: GENERAL, by: 'guest', mime: 'image/gif', size: gif.size, name: 'shrug.gif', now: T.b2 })
  const old = await catalogue.add({ blobId: retired.blobId, set: CURATED, by: 'admin', mime: 'image/gif', size: retired.size, name: 'old.gif', now: T.b2 })
  await catalogue.retire(old.gifId, T.b2 + 1)

  return {
    dir,
    sessions: { a: a.sessionId, b: b.sessionId, bob: c.sessionId },
    blobIds: { photo: photo.blobId, gif: gif.blobId, orphan: orphan.blobId, retired: retired.blobId },
    attachIds: { photo: photo.id, gif: gif.id },
  }
}

// Every file under the data directory, with its bytes hashed. Comparing this
// before and after a browsing session is the actual read-only guarantee: not
// "we didn't call a write method" but "nothing on disk moved".
async function diskState(dir) {
  const out = {}
  const walk = async (d, prefix) => {
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      const rel = prefix + e.name
      if (e.isDirectory()) { await walk(full, rel + '/'); continue }
      const buf = await fs.readFile(full)
      const st = await fs.stat(full)
      out[rel] = `${st.size}:${st.mtimeMs}:${crypto.createHash('sha256').update(buf).digest('hex')}`
    }
  }
  await walk(dir, '')
  return out
}

// Spawn the inspector, log in, and hand the test a fetch that carries the
// session cookie. Also asserts the process bound loopback only.
async function withInspector(fixture, fn, extraEnv = {}) {
  const port = 30000 + Math.floor(Math.random() * 10000)
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, INSPECTOR_PORT: String(port), DATA_DIR: fixture.dir, ADMIN_PASSWORD: PW, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  let stdout = ''
  child.stderr.on('data', (c) => { stderr += c })
  child.stdout.on('data', (c) => { stdout += c })
  const base = `http://127.0.0.1:${port}`
  try {
    for (let i = 0; i < 60; i++) {
      try { await fetch(base + '/'); break } catch { await new Promise((r) => setTimeout(r, 100)) }
    }
    let cookie = null
    const call = (p, opts = {}) => fetch(base + p, {
      redirect: 'manual',
      ...opts,
      headers: { ...(opts.headers || {}), ...(cookie ? { cookie } : {}) },
    })
    const login = async (password) => {
      const r = await call('/login', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ password }).toString(),
      })
      const set = r.headers.get('set-cookie')
      if (r.status === 302 && set) cookie = set.split(';')[0]
      return r
    }
    await fn({ base, call, login, stderr: () => stderr, stdout: () => stdout })
  } finally {
    child.kill()
  }
}

const jsonOf = (r) => r.json()

test('inspector: unauthenticated requests get nothing', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call }) => {
    const api = await call('/api/snapshot')
    assert.equal(api.status, 401)

    // The root serves the login form rather than the app, and the app's data
    // never rides along with it.
    const page = await call('/').then((r) => r.text())
    assert.match(page, /name="password"/)
    assert.doesNotMatch(page, /Sam|api\/snapshot/)

    const blob = await call('/api/blob/' + fx.blobIds.photo)
    assert.equal(blob.status, 401)
  })
})

test('inspector: wrong password is refused, right password opens it', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    assert.equal((await login('not-the-password')).status, 401)
    assert.equal((await call('/api/snapshot')).status, 401, 'a failed login must not set a session')

    assert.equal((await login(PW)).status, 302)
    assert.equal((await call('/api/snapshot')).status, 200)
  })
})

test('inspector: one person, every session, archived included', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const snap = await call('/api/snapshot').then(jsonOf)

    // Two sessions for one nickname collapse into ONE person - the thing the
    // admin inbox cannot show, because it lists live sessions.
    assert.equal(snap.people.length, 2, 'sam and bob')
    const sam = snap.people.find((p) => p.guest === 'sam')
    assert.equal(sam.sessionCount, 2)
    assert.equal(sam.archivedCount, 1)
    assert.equal(sam.messageCount, 4)
    assert.equal(sam.nickname, 'sam', 'display name is the most recent session\'s')

    // A person whose only thread is archived is still a person here.
    const bob = snap.people.find((p) => p.guest === 'bob')
    assert.equal(bob.sessionCount, 1)
    assert.equal(bob.archivedCount, 1)
    assert.equal(bob.messageCount, 1)

    assert.equal(snap.totals.sessions, 3)
    assert.equal(snap.totals.archivedSessions, 2)
    assert.equal(snap.totals.messages, 5)

    // Message bodies are not shipped by the overview.
    assert.equal(sam.timeline, undefined)
  })
})

test('inspector: a person\'s sessions merge into one timeline ordered by timestamp', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const sam = await call('/api/person?guest=sam').then(jsonOf)

    assert.deepEqual(sam.timeline.map((m) => m.ts), [T.a1, T.b1, T.a2, T.b2],
      'ordered by timestamp, not grouped by session')
    // Interleaved, so every message must still name its own thread.
    assert.deepEqual(sam.timeline.map((m) => m.sessionId),
      [fx.sessions.a, fx.sessions.b, fx.sessions.a, fx.sessions.b])
    assert.deepEqual(sam.timeline.map((m) => m.sessionArchived), [true, false, true, false])

    assert.equal((await call('/api/person?guest=nobody')).status, 404)
  })
})

test('inspector: an archived attachment is shown, flagged, not hidden', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const sam = await call('/api/person?guest=sam').then(jsonOf)
    const withPhoto = sam.timeline.find((m) => m.ts === T.a2)
    assert.equal(withPhoto.attachments.length, 1)
    assert.equal(withPhoto.attachments[0].archived, true, 'tombstone folded, ref still present')
    assert.equal(withPhoto.attachments[0].blobId, fx.blobIds.photo)
  })
})

test('inspector: every blob is listed with where it came from, orphans included', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const snap = await call('/api/snapshot').then(jsonOf)
    const byId = new Map(snap.images.map((i) => [i.blobId, i]))
    assert.equal(snap.images.length, 4)

    const photo = byId.get(fx.blobIds.photo)
    assert.equal(photo.sendCount, 1)
    assert.deepEqual(photo.guests, ['sam'])
    assert.equal(photo.allArchived, true, 'its only send was deleted')
    assert.equal(photo.usages[0].sessionId, fx.sessions.a)
    assert.equal(photo.usages[0].sessionArchived, true)
    assert.equal(photo.usages[0].from, 'guest')
    assert.equal(photo.catalogue, null, 'a png is never catalogued')

    // Bytes nothing points at: unreachable from the app, visible here.
    const orphan = byId.get(fx.blobIds.orphan)
    assert.equal(orphan.usages.length, 0)
    assert.equal(orphan.catalogue, null)
    assert.equal(orphan.allArchived, false, 'never sent is not the same as removed')
    assert.equal(snap.totals.orphanImages, 1)

    // Catalogued and still live in a thread.
    const gif = byId.get(fx.blobIds.gif)
    assert.equal(gif.catalogue.set, 'general')
    assert.equal(gif.catalogue.retired, false)
    assert.equal(gif.sendCount, 1)
    assert.equal(gif.allArchived, false)

    // Catalogued, retired, never sent: the picker hides it, the inspector does not.
    const retired = byId.get(fx.blobIds.retired)
    assert.equal(retired.catalogue.retired, true)
    assert.equal(retired.catalogue.set, 'curated')
    assert.equal(retired.usages.length, 0)
  })
})

test('inspector: the gif catalogue lists retired entries too', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const { gifs } = await call('/api/snapshot').then(jsonOf)
    assert.equal(gifs.length, 2)
    assert.equal(gifs.filter((g) => g.retired).length, 1)
    assert.deepEqual([...new Set(gifs.map((g) => g.set))].sort(), ['curated', 'general'])
  })
})

test('inspector: blob bytes are served with their real type', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const r = await call('/api/blob/' + fx.blobIds.photo)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('content-type'), 'image/png')
    assert.equal(Buffer.from(await r.arrayBuffer()).toString(), 'photo-bytes')

    // The traversal guard is the app's own; nothing new is exposed here.
    assert.equal((await call('/api/blob/..%2F..%2Fsessions.json')).status, 404)
  })
})

test('inspector: it is not a second front door to the cover site', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    // No static serving, no SPA fallback, no websocket - the things the main
    // server does are absent, so this port cannot stand in for it.
    for (const p of ['/index.js', '/assets/index.js', '/api/auth', '/ws', '/anything']) {
      assert.equal((await call(p)).status, 404, p)
    }
  })
})

test('inspector: repeated login attempts are rate limited', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    // The limiter is 5 per minute, shared by every attempt from this client, so
    // the sixth is refused before the password is even looked at.
    for (let i = 0; i < 5; i++) assert.equal((await login('wrong')).status, 401)
    assert.equal((await login('wrong')).status, 429)
    // And it holds even for the correct password - no bypass by guessing right
    // on the seventh try.
    assert.equal((await login(PW)).status, 429)
    assert.equal((await call('/api/snapshot')).status, 401)
  })
})

test('inspector: an in-flight upload is not listed as an image', async () => {
  const fx = await seed()
  // What the running server leaves in blobs/ mid-upload. It carries no
  // allowlisted extension precisely so it cannot be resolved as a blob.
  await fs.writeFile(path.join(fx.dir, 'blobs', '.tmp-' + crypto.randomUUID()), bytes('half a photo'))
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const snap = await call('/api/snapshot').then(jsonOf)
    assert.equal(snap.images.length, 4, 'the four real blobs, not the partial')
  })
})

test('inspector: a corrupt transcript row costs that row and nothing else', async () => {
  const fx = await seed()
  await fs.appendFile(path.join(fx.dir, fx.sessions.b + '.jsonl'), 'this is not json\n')
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    const sam = await call('/api/person?guest=sam').then(jsonOf)
    assert.equal(sam.messageCount, 4, 'all four real messages survive the bad line')
    assert.deepEqual(sam.timeline.map((m) => m.ts), [T.a1, T.b1, T.a2, T.b2])
  })
})

test('inspector: browsing everything leaves the data directory byte-identical', async () => {
  const fx = await seed()
  const before = await diskState(fx.dir)
  await withInspector(fx, async ({ call, login }) => {
    await login('wrong-on-purpose')
    await login(PW)
    // Touch every read path there is, including the ones whose live-server
    // equivalents write (opening a thread marks it seen; connecting touches
    // the activity clock).
    await call('/api/snapshot').then(jsonOf)
    for (const guest of ['sam', 'bob']) await call('/api/person?guest=' + guest).then(jsonOf)
    for (const id of Object.values(fx.blobIds)) await call('/api/blob/' + id)
    await call('/')
    await call('/logout')
  })
  assert.deepEqual(await diskState(fx.dir), before,
    'no file created, removed, rewritten, or even re-timestamped')
})

test('inspector: a change made by the live server shows up without a restart', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ call, login }) => {
    await login(PW)
    assert.equal((await call('/api/snapshot').then(jsonOf)).totals.messages, 5)

    // Same directory, written by a separate writable store - which is what the
    // running chat server is. `npm run chats restore` tells you to restart the
    // server for exactly this reason; the inspector must not need that.
    const live = await new FileStore(fx.dir).init()
    await live.append(fx.sessions.b, { from: 'admin', text: 'sent while you were looking' }, T.b2 + 1000)

    const after = await call('/api/snapshot').then(jsonOf)
    assert.equal(after.totals.messages, 6)
    const sam = await call('/api/person?guest=sam').then(jsonOf)
    assert.equal(sam.timeline.at(-1).text, 'sent while you were looking')
  })
})

test('inspector: pointed at the wrong directory it says so and exits', async () => {
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'inspector-empty-'))
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, INSPECTOR_PORT: '39999', DATA_DIR: empty, ADMIN_PASSWORD: PW },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let err = ''
  child.stderr.on('data', (c) => { err += c })
  const code = await new Promise((r) => child.on('exit', r))
  assert.equal(code, 1)
  assert.match(err, /sessions\.json/)
  // It must not have created the directory it was missing.
  assert.deepEqual(await fs.readdir(empty), [])
})

// --- the read-only guarantee, at the object level ---------------------------
// The end-to-end test above proves today's endpoints don't write. These prove
// that a future one CAN'T: the write methods raise instead of writing, so the
// mistake surfaces as a loud failure rather than an edit to a real conversation.
test('inspector: read-only stores refuse every write', async () => {
  const fx = await seed()
  const { store, blobs, catalogue } = await openReadOnly(fx.dir)

  const refuses = async (label, fn) => {
    await assert.rejects(async () => await fn(), ReadOnlyViolation, label)
  }
  await refuses('append', () => store.append(fx.sessions.b, { from: 'admin', text: 'x' }, Date.now()))
  await refuses('archive', () => store.archive(fx.sessions.b))
  await refuses('unarchive', () => store.unarchive(fx.sessions.a))
  await refuses('touch', () => store.touch(fx.sessions.b, Date.now()))
  await refuses('markGuestSeen', () => store.markGuestSeen(fx.sessions.b, Date.now()))
  await refuses('markAdminSeen', () => store.markAdminSeen(fx.sessions.b, Date.now()))
  await refuses('createSession', () => store.createSession('mallory', 'mallory', Date.now()))
  await refuses('recordAdminLogin', () => store.recordAdminLogin(Date.now()))
  await refuses('setCuratedActive', () => store.setCuratedActive(fx.sessions.b, true))
  await refuses('archiveAttachment', () => store.archiveAttachment(fx.sessions.b, fx.attachIds.gif, 'admin', Date.now()))
  await refuses('restoreAttachment', () => store.restoreAttachment(fx.sessions.a, fx.attachIds.photo, Date.now()))
  await refuses('reactToMessage', async () => {
    const [m] = await store.getSession(fx.sessions.b)
    return store.reactToMessage(fx.sessions.b, m.id, 'admin', '👍', Date.now())
  })
  await refuses('blob write', () => blobs.write(Readable.from([bytes('x')]), { mime: 'image/png', name: 'x.png' }))
  await refuses('catalogue add', () => catalogue.add({ blobId: fx.blobIds.orphan, set: GENERAL, by: 'cli', mime: 'image/webp', size: 1, now: Date.now() }))
  await refuses('catalogue retire', () => catalogue.retire('whatever', Date.now()))
  await refuses('catalogue move', () => catalogue.move('whatever', CURATED, Date.now()))

  // And the reads all still work.
  assert.equal(store.allSessions().length, 3)
  assert.equal((await store.getSession(fx.sessions.a)).length, 2)
  assert.equal((await blobs.list()).length, 4)
  assert.equal((await catalogue.all()).length, 2)
})

test('inspector: openReadOnly rejects a directory with no sessions.json', async () => {
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'inspector-nodata-'))
  await assert.rejects(() => openReadOnly(empty), MissingDataDir)
})

// --- the bind, and what guards it once it is opened -------------------------

test('inspector: address rules classify the shapes Node actually hands back', () => {
  // v4-mapped v6 and scoped v6 are the two that a plain string compare gets wrong.
  assert.equal(isPrivate('::ffff:192.168.1.40'), true, 'phone on the wifi')
  assert.equal(isPrivate('fe80::1%eth0'), true, 'scoped v6 link-local')
  for (const a of ['127.0.0.1', '::1', '10.0.0.5', '172.16.0.1', '172.31.255.254',
    '192.168.1.1', '169.254.1.1', 'fd00::1']) {
    assert.equal(isPrivate(a), true, a)
  }
  for (const a of ['8.8.8.8', '172.15.0.1', '172.32.0.1', '192.167.1.1',
    '100.64.0.1', '2606:4700::1', '', undefined]) {
    assert.equal(isPrivate(a), false, String(a))
  }

  // What counts as "other machines can reach this".
  assert.equal(bindIsOpen('127.0.0.1'), false)
  assert.equal(bindIsOpen('::1'), false)
  assert.equal(bindIsOpen('0.0.0.0'), true)
  assert.equal(bindIsOpen('::'), true)
  assert.equal(bindIsOpen('192.168.1.40'), true)
})

test('inspector: it binds loopback unless INSPECTOR_HOST says otherwise', async () => {
  const fx = await seed()
  await withInspector(fx, async ({ stdout }) => {
    assert.match(stdout(), /on http:\/\/127\.0\.0\.1:/)
    assert.doesNotMatch(stdout(), /reachable on this network/,
      'the default must not announce a LAN address, because it has none')
  })
})

test('inspector: an open bind with the dev-default password refuses to start', async () => {
  const fx = await seed()
  const child = spawn(process.execPath, [ENTRY], {
    env: { ...process.env, INSPECTOR_PORT: '39998', DATA_DIR: fx.dir,
      INSPECTOR_HOST: '0.0.0.0', ADMIN_PASSWORD: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let err = ''
  child.stderr.on('data', (c) => { err += c })
  assert.equal(await new Promise((r) => child.on('exit', r)), 1)
  assert.match(err, /refusing to bind/)
  // Loopback with the same password is only a warning, so the refusal has to be
  // about the bind rather than about the password on its own.
  assert.match(err, /dev-default password/)
})

// The interesting case is a real request from a real LAN address, because that
// is the one the operator wants and the one the guard has to let through.
const LAN_IP = Object.values(os.networkInterfaces()).flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal && /^(10|192\.168|172\.(1[6-9]|2[0-9]|3[01]))\./.test(a.address))?.address

test('inspector: opened to the LAN, it answers on the machine\'s own IP', { skip: LAN_IP ? false : 'no private IPv4 on this machine' }, async (t) => {
  const fx = await seed()
  await withInspector(fx, async ({ base, call, login, stdout }) => {
    // It tells you which address to type, so you do not have to go and look.
    assert.ok(stdout().includes(`reachable on this network at http://${LAN_IP}:`),
      `startup should print the LAN url, got: ${stdout()}`)
    assert.match(stdout(), /on http:\/\/0\.0\.0\.0:/, 'bound to every interface')

    // Opening the bind must not change the gate: loopback still needs a login.
    assert.equal((await call('/api/snapshot')).status, 401)
    await login(PW)
    assert.equal((await call('/api/snapshot')).status, 200)

    // The LAN leg itself. A host firewall can refuse inbound connections to the
    // test runner (macOS does), which says nothing about the inspector, so a
    // socket-level failure is reported rather than asserted on. On a Pi this is
    // the path the operator actually uses, and it runs for real.
    const lan = `http://${LAN_IP}:${new URL(base).port}`
    let reached
    try {
      reached = await fetch(lan + '/api/snapshot')
    } catch {
      t.diagnostic(`inbound to ${lan} blocked by this host; LAN request not exercised`)
      return
    }
    assert.equal(reached.status, 401, 'a LAN caller is allowed in but still has to log in')
    assert.match(await fetch(lan + '/').then((r) => r.text()), /name="password"/)
  }, { INSPECTOR_HOST: '0.0.0.0' })
})
