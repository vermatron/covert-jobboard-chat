// Date-derived passcode + rate limiting + in-memory tokens.
// Threat model is deniability, not security (owner chose pure formula + plain
// HTTP). Rate limiting is the one real guard against brute-forcing a short code
// on an open port.

import crypto from 'node:crypto'

const TZ = 'America/New_York' // ponytail: pin the rollover TZ; change to yours.

// Today's date key in the pinned timezone, e.g. "2026-07-25".
export function dateKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now))
}

// computeCode(date) — SWAPPABLE. v1: a rule friends can compute in their head.
//   code = day * month + year   (e.g. 2026-07-25 -> 25*7 + 2026 = 2201)
// Tell friends the rule once; they work it out each day. Pinned to one TZ so
// everyone agrees on "today".
// ponytail: hand-computable by design (owner's call) => guessable. Rate
// limiting below is what stops trivial brute-force. Upgrade path: return
// HMAC(sharedSecret, key) truncated — same signature, no call-site changes.
export function computeCode(now = Date.now()) {
  const [y, m, d] = dateKey(now).split('-').map(Number)
  return String(d * m + y)
}

// Admin password: fixed, set once via env. Single admin (you), never rotates.
// Set ADMIN_PASSWORD in the environment; the default is only for local dev.
export function adminPassword() {
  return process.env.ADMIN_PASSWORD || 'change-me-admin'
}

// Per-client attempt limiter: N attempts per window, then cool-down.
export class RateLimiter {
  constructor({ max = 5, windowMs = 60_000 } = {}) {
    this.max = max
    this.windowMs = windowMs
    this.hits = new Map() // key -> [timestamps]
  }

  allow(key, now = Date.now()) {
    // Keys are whatever the network says they are, so the map is swept before
    // it can be grown without bound by a caller inventing a new one each time.
    if (this.hits.size > 5000) {
      for (const [k, ts] of this.hits) {
        if (!ts.some((t) => now - t < this.windowMs)) this.hits.delete(k)
      }
      if (this.hits.size > 5000) this.hits.clear() // still full of live keys: start over
    }
    const recent = (this.hits.get(key) || []).filter((t) => now - t < this.windowMs)
    if (recent.length >= this.max) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    return true
  }
}

// Tokens live in memory only (server restart or process exit wipes them).
export class TokenStore {
  constructor() {
    this.tokens = new Map() // token -> {role, guest, nickname}
  }

  issue(payload) {
    const token = crypto.randomBytes(24).toString('hex')
    this.tokens.set(token, payload)
    return token
  }

  get(token) {
    return this.tokens.get(token) || null
  }

  revoke(token) {
    this.tokens.delete(token)
  }
}
