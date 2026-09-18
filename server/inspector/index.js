#!/usr/bin/env node
// Inspector - an internal, read-only viewer for everything on disk.
//
// Separate process, separate port, started by hand. It is NOT part of the app:
// the cover site does not link to it, the main server does not know it exists,
// and nothing here can write. Start it when you want to look at the archive,
// stop it when you're done.
//
//   cd server && ADMIN_PASSWORD='…' npm run inspect
//
// Three properties it is built to keep, in order:
//
//   Read-only.  The stores it holds are the app's own classes with their write
//               chokepoints replaced by a throw (see readonly.js). It cannot
//               archive, un-archive, react, mark-seen, or touch a blob - not by
//               policy but because those methods raise ReadOnlyViolation.
//   Isolated.   Own port, own process, no shared process state, no new
//               dependencies, does not serve the cover site, never creates the
//               data directory. Running or crashing it cannot affect a chat.
//   Complete.   Shows what the app hides: archived threads, archived
//               attachments, retired catalogue gifs, superseded sessions, and
//               blobs nothing references any more.
//
// Private-network-bound AND password-gated, deliberately both. It binds loopback
// by default; `INSPECTOR_HOST` opens it to a LAN, and when it is open the
// caller's address must still be a private one. The password is what keeps
// anything else on that network - or with a shell on the box - from reading every
// conversation over a plain GET.

import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { promises as fs, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { adminPassword, RateLimiter } from '../auth.js'
import { openReadOnly, MissingDataDir, ReadOnlyViolation } from './readonly.js'
import { buildSnapshot } from './snapshot.js'
import { isPrivate, bindIsOpen } from './net.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.INSPECTOR_PORT || 8081)
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data')
const APP_FILE = path.join(__dirname, 'app.html')

// Loopback unless you ask for otherwise, and asking is a deliberate act: the
// default is the safe one, and the variable has to be set on the command line
// that starts the process. Opening it is for reading the archive from a phone or
// a laptop on the same wifi, which an SSH forward cannot do.
//
// Once the bind is open it is no longer the control keeping this off the
// internet, so two others take over: the caller's address must be private
// (checked per request, below), and the dev-default password is refused
// outright. See net.js.
const HOST = process.env.INSPECTOR_HOST || '127.0.0.1'
const OPEN_BIND = bindIsOpen(HOST)

const COOKIE = 'sk_inspect'
const SESSION_MS = 30 * 60 * 1000 // sliding; a forgotten open tab expires

let opened
try {
  opened = await openReadOnly(DATA_DIR)
} catch (e) {
  if (e instanceof MissingDataDir) {
    console.error(`inspector: ${e.message}`)
    process.exit(1)
  }
  throw e
}
const { store, blobs, catalogue } = opened

// --- login sessions ---------------------------------------------------------
// In memory only, like the main server's tokens: stopping the inspector logs
// everyone out, and nothing about who looked at what is written to disk.
const sessions = new Map() // token -> expiresAt
const limiter = new RateLimiter({ max: 5, windowMs: 60_000 })

const PASSWORD = adminPassword()
const DEV_PASSWORD = PASSWORD === 'change-me-admin'

// Opening the bind while the login is the published dev default would put every
// conversation ever held on the wifi behind a password anyone can read in this
// repo. Refuse, rather than warn and do it anyway.
if (OPEN_BIND && DEV_PASSWORD) {
  console.error(`inspector: refusing to bind ${HOST} with the dev-default password.`)
  console.error('           Set ADMIN_PASSWORD to the one the chat server uses.')
  process.exit(1)
}

function issueSession() {
  const token = crypto.randomBytes(24).toString('hex')
  sessions.set(token, Date.now() + SESSION_MS)
  return token
}

function validSession(token) {
  if (!token) return false
  const expires = sessions.get(token)
  if (!expires) return false
  if (expires < Date.now()) { sessions.delete(token); return false }
  sessions.set(token, Date.now() + SESSION_MS) // sliding while you're browsing
  return true
}

// Equal-length digests so the comparison can't be timed to learn the password's
// length, then timingSafeEqual for the bytes.
function passwordMatches(given) {
  const a = crypto.createHash('sha256').update(String(given ?? '')).digest()
  const b = crypto.createHash('sha256').update(PASSWORD).digest()
  return crypto.timingSafeEqual(a, b)
}

function cookieToken(req) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=')
    if (k === COOKIE) return decodeURIComponent(v.join('='))
  }
  return null
}

// --- snapshot cache ---------------------------------------------------------
// The live server may be writing this directory while we read it, so the
// snapshot is invalidated by a fingerprint of the directory rather than by a
// timer. Cheap: one readdir plus a stat per file, and the transcripts are small.
let cached = null // { fingerprint, snapshot }

async function fingerprint() {
  const parts = []
  for (const dir of [DATA_DIR, path.join(DATA_DIR, 'blobs')]) {
    let names
    try { names = (await fs.readdir(dir)).sort() } catch { continue }
    for (const name of names) {
      try {
        const st = await fs.stat(path.join(dir, name))
        if (st.isDirectory()) continue
        parts.push(`${name}:${st.size}:${st.mtimeMs}`)
      } catch { /* vanished mid-scan; the next request rebuilds */ }
    }
  }
  return parts.join('|')
}

async function snapshot() {
  const fp = await fingerprint()
  if (cached?.fingerprint === fp) return cached.snapshot
  await store.reload() // sessions.json is cached in memory by the store
  const built = await buildSnapshot({ store, blobs, catalogue })
  cached = { fingerprint: fp, snapshot: built }
  return built
}

// --- HTTP -------------------------------------------------------------------
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

const html = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

const redirect = (res, to, headers = {}) => {
  res.writeHead(302, { location: to, ...headers })
  res.end()
}

const LOGIN_PAGE = (error) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Inspector</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d10;
  color:#e6e8eb;font:14px/1.5 ui-sans-serif,system-ui,-apple-system,sans-serif}
form{width:min(320px,88vw);display:grid;gap:10px}
h1{margin:0 0 4px;font-size:15px;font-weight:600}
p{margin:0;color:#8b939c;font-size:12px}
input{padding:9px 11px;border:1px solid #262b31;border-radius:6px;background:#12151a;
  color:inherit;font:inherit}
input:focus{outline:none;border-color:#3d8b6d}
button{padding:9px 11px;border:0;border-radius:6px;background:#2f7d63;color:#fff;
  font:inherit;font-weight:600;cursor:pointer}
.err{color:#e0777b}
</style></head><body>
<form method="post" action="/login">
  <h1>Inspector</h1>
  <p>Internal, read-only. Admin password.</p>
  <input type="password" name="password" autofocus autocomplete="current-password" placeholder="password">
  <button type="submit">Open</button>
  ${error ? `<p class="err">${error}</p>` : ''}
</form></body></html>`

async function readForm(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > 4096) { req.destroy(); return new URLSearchParams() } // login form only
    chunks.push(c)
  }
  return new URLSearchParams(Buffer.concat(chunks).toString())
}

const clientKey = (req) => req.socket.remoteAddress || 'unknown'

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const p = url.pathname

  try {
    // Whatever the bind says, the caller has to be on a private network. This is
    // the control that survives a mistake made somewhere else: a forwarded port
    // on the router, or a tunnel pointed at the wrong number, still cannot hand
    // the archive to someone off the LAN.
    if (!isPrivate(req.socket.remoteAddress)) {
      console.error(`inspector: refused a non-private client ${req.socket.remoteAddress} for ${p}`)
      res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' })
      return res.end('Forbidden: private networks only\n')
    }

    if (p === '/login' && req.method === 'POST') {
      if (!limiter.allow(clientKey(req))) return html(res, 429, LOGIN_PAGE('Too many attempts. Wait a minute.'))
      const form = await readForm(req)
      if (!passwordMatches(form.get('password'))) return html(res, 401, LOGIN_PAGE('Wrong password.'))
      return redirect(res, '/', {
        'set-cookie': `${COOKIE}=${issueSession()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}`,
      })
    }

    if (p === '/logout') {
      sessions.delete(cookieToken(req))
      return redirect(res, '/', { 'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` })
    }

    // Everything past here needs a session. Honest 401s rather than the cover
    // site's 404-as-camouflage: only someone already on this private network can
    // reach the port, so pretending it isn't here buys nothing and only makes a
    // mistyped password harder to diagnose.
    if (!validSession(cookieToken(req))) {
      if (p.startsWith('/api/')) return json(res, 401, { error: 'unauthenticated' })
      return html(res, 200, LOGIN_PAGE(null))
    }

    if (p === '/' || p === '/index.html') {
      return html(res, 200, await fs.readFile(APP_FILE, 'utf8'))
    }

    // People (with their session lists), the image index, the gif catalogue,
    // and the totals - everything except the message bodies, which are fetched
    // per person so opening the tool doesn't ship every conversation at once.
    if (p === '/api/snapshot') {
      const s = await snapshot()
      return json(res, 200, {
        ...s,
        dataDir: DATA_DIR,
        people: s.people.map(({ timeline, ...rest }) => rest),
      })
    }

    // One person's merged timeline: every message from every session they ever
    // had, archived included, ordered by timestamp.
    if (p === '/api/person') {
      const guest = url.searchParams.get('guest')
      const person = (await snapshot()).people.find((x) => x.guest === guest)
      if (!person) return json(res, 404, { error: 'no such person' })
      return json(res, 200, person)
    }

    // Bytes for the gallery and the inline thumbnails. Cookie-authenticated, so
    // <img src> works without putting a token in the URL. Content-addressed
    // blobs never change under an id, hence immutable.
    if (p.startsWith('/api/blob/') && req.method === 'GET') {
      const found = await blobs.read(decodeURIComponent(p.slice('/api/blob/'.length)))
      if (!found) return json(res, 404, { error: 'no such blob' })
      res.writeHead(200, {
        'content-type': found.mime,
        'content-length': found.size,
        'cache-control': 'private, max-age=31536000, immutable',
        'content-disposition': 'inline',
      })
      return createReadStream(found.file).pipe(res)
    }

    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('Not found')
  } catch (e) {
    // A ReadOnlyViolation means the inspector tried to mutate the real data and
    // was stopped. That's a bug in this tool, not a bad request, so make it
    // impossible to miss.
    if (e instanceof ReadOnlyViolation) console.error('READ-ONLY VIOLATION:', e.message)
    else console.error('inspector error:', e)
    if (!res.headersSent) json(res, 500, { error: 'inspector error' })
    else res.end()
  }
})

// Every private IPv4 this box answers on, so an open bind can print the address
// to type on a phone instead of making you go and look it up.
function lanUrls() {
  const out = []
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue
      if (isPrivate(a.address)) out.push(`http://${a.address}:${PORT}`)
    }
  }
  return out
}

server.listen(PORT, HOST, () => {
  console.log(`inspector (read-only) on http://${HOST}:${PORT}`)
  if (OPEN_BIND) {
    for (const u of lanUrls()) console.log(`  reachable on this network at ${u}`)
    console.log('  open to the local network: anyone on this wifi can reach the')
    console.log('  login page, and traffic is plain HTTP. Do not forward this port.')
  }
  console.log(`reading ${DATA_DIR}`)
  if (DEV_PASSWORD) {
    console.log('WARNING: ADMIN_PASSWORD is unset, so the login is the dev default')
    console.log('         "change-me-admin". Set ADMIN_PASSWORD before using this.')
  }
})
