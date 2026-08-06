// Covert job-board chat — Node service.
// Serves the built job board (cover) over plain HTTP, hides a chat behind a
// token-gated WebSocket that 404s to anyone without a valid auth token.

import http from 'node:http'
import path from 'node:path'
import { promises as fs, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'
import { FileStore, REACTIONS } from './store.js'
import { BlobStore, TooLarge, BadType } from './blobs.js'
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
const SIGNAL_NICKNAME = (process.env.SIGNAL_NICKNAME || 'friend').toLowerCase()

const store = await new FileStore(DATA_DIR).init()
const blobs = await new BlobStore(DATA_DIR).init()
const tokens = new TokenStore()
const limiter = new RateLimiter({ max: 5, windowMs: 60_000 })

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}

const clientKey = (req) =>
  (req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim()

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// A 404 that looks identical whether the feature is absent or auth failed.
const notFound = (res) => { res.writeHead(404); res.end('Not found') }

function bearer(req) {
  const h = req.headers['authorization'] || ''
  return h.startsWith('Bearer ') ? h.slice(7) : null
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  try { return JSON.parse(Buffer.concat(chunks).toString() || '{}') } catch { return {} }
}

// --- WebSocket hub: star topology, admin is the hub -------------------------
const wss = new WebSocketServer({ noServer: true })
const adminSockets = new Set()               // every open admin connection
const guestSockets = new Map()               // sessionId -> Set<ws>

function sendTo(set, obj) {
  const data = JSON.stringify(obj)
  for (const ws of set || []) if (ws.readyState === ws.OPEN) ws.send(data)
}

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
// 2-minute away timer is what makes an open socket a fair proxy for presence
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

wss.on('connection', (ws, req, auth) => {
  if (auth.role === 'admin') {
    adminSockets.add(ws)
    ws.on('close', () => adminSockets.delete(ws))
    ws.on('message', async (raw) => {
      const m = JSON.parse(raw)
      if (m.type === 'inbox') {
        ws.send(JSON.stringify({ type: 'inbox', sessions: store.listSessions() }))
      } else if (m.type === 'open') {
        ws.openSessionId = m.sessionId // this socket is now watching this thread
        await store.markAdminSeen(m.sessionId, Date.now())
        ws.send(JSON.stringify({ type: 'history', sessionId: m.sessionId, messages: await store.getSession(m.sessionId) }))
      } else if (m.type === 'send') {
        const rec = await store.append(m.sessionId, { from: 'admin', text: m.text, attachments: m.attachments }, Date.now())
        // A guest sitting in the thread reads this the moment it lands, so the
        // search icon must not claim it is waiting for them.
        if (guestIsLive(m.sessionId)) await store.markGuestSeen(m.sessionId, Date.now())
        sendTo(guestSockets.get(m.sessionId), { type: 'message', message: rec })
        sendTo(adminSockets, { type: 'message', message: rec }) // sync other admin tabs
      } else if (m.type === 'archive-attachment') {
        // Either side can archive any attachment they see. Append a tombstone,
        // then push fresh history so both sides re-render it as "removed".
        await store.archiveAttachment(m.sessionId, m.attachId, 'admin', Date.now())
        const messages = await store.getSession(m.sessionId)
        const seenAt = store.getMeta(m.sessionId)?.guestSeenAt ?? 0
        sendTo(guestSockets.get(m.sessionId), { type: 'history', sessionId: m.sessionId, messages, seenAt })
        sendTo(adminSockets, { type: 'history', sessionId: m.sessionId, messages })
      } else if (m.type === 'react') {
        // Admin sends an explicit sessionId (it's the hub for every thread).
        // Reject anything outside the fixed six before touching the store.
        if (!REACTIONS.has(m.emoji)) return
        await store.reactToMessage(m.sessionId, m.messageId, 'admin', m.emoji, Date.now())
        const messages = await store.getSession(m.sessionId)
        const seenAt = store.getMeta(m.sessionId)?.guestSeenAt ?? 0
        sendTo(guestSockets.get(m.sessionId), { type: 'history', sessionId: m.sessionId, messages, seenAt, adminLastLoginAt: store.getAdminLastLoginAt() })
        sendTo(adminSockets, { type: 'history', sessionId: m.sessionId, messages })
      } else if (m.type === 'new') {
        // Admin starts a chat with a not-yet-present user by nickname. When that
        // person later auths with the same name, they resume this thread.
        const nick = String(m.nickname || '').trim()
        if (nick) {
          const guest = nick.toLowerCase()
          const existing = store.activeSessionFor(guest, Date.now())
          const sess = existing || await store.createSession(guest, nick, Date.now())
          ws.send(JSON.stringify({ type: 'inbox', sessions: store.listSessions() }))
          ws.send(JSON.stringify({ type: 'history', sessionId: sess.sessionId, messages: await store.getSession(sess.sessionId) }))
        }
      } else if (m.type === 'archive') {
        await store.archive(m.sessionId)
        // Kick the guest out of this thread on their side too, then close them.
        const guests = guestSockets.get(m.sessionId)
        sendTo(guests, { type: 'archived' })
        for (const g of guests || []) g.close()
        sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() })
      }
    })
    ws.send(JSON.stringify({ type: 'inbox', sessions: store.listSessions() }))
    return
  }

  // guest: bound to exactly one session, blind to all others
  const { sessionId } = auth
  bindGuest(ws, sessionId)
  ws.on('message', async (raw) => {
    const m = JSON.parse(raw)
    if (m.type === 'send') {
      const rec = await store.append(sessionId, { from: 'guest', text: m.text, attachments: m.attachments }, Date.now())
      // Only if the admin has THIS thread open - a connected admin looking at
      // someone else's thread has not seen this, and the briefcase should stay
      // green for them.
      if (adminIsWatching(sessionId)) await store.markAdminSeen(sessionId, Date.now())
      sendTo(guestSockets.get(sessionId), { type: 'message', message: rec })
      sendTo(adminSockets, { type: 'message', message: rec })
      sendTo(adminSockets, { type: 'inbox', sessions: store.listSessions() }) // unread bump
    } else if (m.type === 'archive-attachment') {
      // Guest deletes an attachment in their own thread (any, either side's).
      await store.archiveAttachment(sessionId, m.attachId, 'guest', Date.now())
      const messages = await store.getSession(sessionId)
      const seenAt = store.getMeta(sessionId)?.guestSeenAt ?? 0
      sendTo(guestSockets.get(sessionId), { type: 'history', sessionId, messages, seenAt, adminLastLoginAt: store.getAdminLastLoginAt() })
      sendTo(adminSockets, { type: 'history', sessionId, messages })
    } else if (m.type === 'react') {
      // sessionId comes from the guest's own auth token (bound at connection),
      // NEVER from the client payload - a guest must not be able to react in
      // someone else's thread. m.sessionId, if present, is ignored.
      if (!REACTIONS.has(m.emoji)) return
      await store.reactToMessage(sessionId, m.messageId, 'guest', m.emoji, Date.now())
      const messages = await store.getSession(sessionId)
      const seenAt = store.getMeta(sessionId)?.guestSeenAt ?? 0
      sendTo(guestSockets.get(sessionId), { type: 'history', sessionId, messages, seenAt, adminLastLoginAt: store.getAdminLastLoginAt() })
      sendTo(adminSockets, { type: 'history', sessionId, messages })
    }
  })
  // Load history + the guest's prior "seen" marker (for the unread divider),
  // advance the marker to now, and touch presence so the activity clock
  // reflects "someone connected", not just "someone typed". adminLastLoginAt
  // rides along on the same payload rather than a new message type - it's
  // the admin's last LOGIN time, not derived from messages.
  Promise.all([
    store.getSession(sessionId),
    store.markGuestSeen(sessionId, Date.now()),
    store.touch(sessionId, Date.now()),
  ]).then(([messages, seenAt]) =>
    ws.send(JSON.stringify({ type: 'history', sessionId, messages, seenAt, adminLastLoginAt: store.getAdminLastLoginAt() })))
})

// --- HTTP -------------------------------------------------------------------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const p = url.pathname

  // Guest auth: nickname + date code. Wrong code and no-feature are identical.
  if (p === '/api/auth' && req.method === 'POST') {
    if (!limiter.allow(clientKey(req))) return notFound(res)
    const { code, nickname } = await readBody(req)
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
    const { code } = await readBody(req)
    if (code !== adminPassword()) return notFound(res)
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
      })
      return json(res, 200, { blobId: meta.blobId, meta })
    } catch (e) {
      if (e instanceof TooLarge) { res.writeHead(413); return res.end('Too large') }
      if (e instanceof BadType) return notFound(res) // wrong type looks like no feature
      res.writeHead(500); return res.end('Upload failed')
    }
  }

  // Serve a blob. <img> can't send an Authorization header, so the token rides
  // in ?token= (same mechanism the WS upgrade uses). No token => 404.
  if (p.startsWith('/api/blob/') && req.method === 'GET') {
    if (!tokens.get(url.searchParams.get('token'))) return notFound(res)
    const found = await blobs.read(p.slice('/api/blob/'.length))
    if (!found) return notFound(res)
    res.writeHead(200, { 'content-type': found.mime, 'content-length': found.size })
    return createReadStream(found.file).pipe(res)
  }

  // Static cover site. Everything not matched above is served from the UI build.
  return serveStatic(p, res)
})

const INDEX_FILE = path.join(UI_DIR, 'index.html')

// Bit A: the designated guest has admin messages newer than that guest's
// last-seen marker, in a non-archived thread. Bit B: any non-archived thread
// has guest messages newer than the admin's last-seen marker for it. Both are
// global (nobody is authenticated at page load) and identical for everyone.
function computeSignals() {
  let mailWaiting = false   // -> search icon
  let unopened = false      // -> briefcase icon
  for (const m of store.listSessions()) { // listSessions already excludes archived
    if (m.guest === SIGNAL_NICKNAME) {
      const lastAdmin = m.lastAdminMsgAt ?? 0
      const lastSeen = m.guestSeenAt ?? m.createdAt ?? 0
      if (lastAdmin > lastSeen) mailWaiting = true
    }
    const lastGuest = m.lastGuestMsgAt ?? 0
    const lastAdminSeen = m.adminSeenAt ?? 0
    if (lastGuest > lastAdminSeen) unopened = true
  }
  return { mailWaiting, unopened }
}

// Opaque boolean meta tags, no nickname/count/identifier - see design.md
// "Serve-time injection vs an endpoint". Fails open: if the marker below is
// absent from a rebuilt index.html, the replace is a no-op and the page
// serves exactly as built, icons in their normal colors.
const SIGNAL_MARKER = '</head>'
function injectSignals(html) {
  const { mailWaiting, unopened } = computeSignals()
  const tags = `<meta name="x-a" content="${mailWaiting}"><meta name="x-b" content="${unopened}"></head>`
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
