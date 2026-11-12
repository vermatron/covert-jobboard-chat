// Signal lamps: two shared on/off lights in the cover site's footer, plus a
// third shared bit that paints the header red (toggled by triple-tapping the
// search button). All three are the same kind of thing - one global bit anyone
// can flip - so they share this store, the endpoint and the log.
//
// Not chat, and deliberately not built on the chat machinery. A lamp carries
// one bit, is global rather than per-thread, and is written by people who are
// not authenticated at all - so it gets its own tiny store rather than a third
// reserved key inside sessions.json (see the ADMIN_KEY comment in store.js for
// how that pattern already strains).
//
// Two files, mirroring the split the rest of the server already uses:
//   lamps.json   current state - one small object, read on every request
//   lamps.jsonl  append-only transition log - the durable record
//
// The log records `{ lamp, on, ts }` and NOTHING ELSE. No IP, no user agent,
// no cookie, no derived fingerprint. The whole point of the lamps is that
// either person can reach over and flip one without identifying themselves;
// writing down who tapped would quietly undo that. It also means the log is
// safe to read out loud - it says a lamp changed, never who changed it.

import { promises as fs } from 'node:fs'
import path from 'node:path'

export const BLUE = 'blue'
export const PINK = 'pink'
export const RED = 'red' // the header banner, not a footer dot
export const LAMPS = [BLUE, PINK, RED]

// Wire names. The browser says `c` and `d`; the server thinks `blue` and
// `pink`. Same reflex as the `x-a` / `x-b` meta tags in index.js: nothing that
// crosses the network should describe what it means. The mapping is
// intentionally boring to read here and meaningless to read in devtools.
//
// The letters line up with the meta tags the same state is injected as
// (`x-c` -> blue, `x-d` -> pink, `x-e` -> red), so there is one alphabet to
// remember, not two.
//
// A Map, not an object literal, because the inbound key comes straight off the
// wire: `{ c: BLUE }['__proto__']` hands back Object.prototype, which is truthy
// and would sail past a `?? null` guard. A Map has no inherited keys to find.
const WIRE_TO_LAMP = new Map([['c', BLUE], ['d', PINK], ['e', RED]])
const LAMP_TO_WIRE = { [BLUE]: 'c', [PINK]: 'd', [RED]: 'e' }

// Every lamp off. Built from LAMPS so a new bit cannot be forgotten in one place.
const allOff = () => Object.fromEntries(LAMPS.map((l) => [l, false]))

// null for anything that is not one of the known keys. Callers turn that into a
// 404 rather than a 400 - a bad key must look exactly like no feature.
export function lampFromWire(k) {
  return WIRE_TO_LAMP.get(k) ?? null
}

// { blue, pink, red } -> { c, d, e }. The only shape that goes out over HTTP.
export function toWire(state) {
  return Object.fromEntries(LAMPS.map((l) => [LAMP_TO_WIRE[l], !!state[l]]))
}

export class LampStore {
  constructor(dataDir) {
    this.dir = dataDir
    this.statePath = path.join(dataDir, 'lamps.json')
    this.logPath = path.join(dataDir, 'lamps.jsonl')
    this.state = null // { blue: bool, pink: bool, red: bool }
    // Same single in-process write queue as FileStore: one Node process, so
    // serializing here is enough and no file locking is needed.
    this.queue = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true })
    this.state = (await this._readState()) ?? (await this._foldLog()) ?? allOff()
    return this
  }

  async _readState() {
    try {
      const raw = JSON.parse(await fs.readFile(this.statePath, 'utf8'))
      // Coerce rather than trust: a hand-edited or half-written file yields
      // booleans, never undefined, and never an extra lamp. A file written
      // before a lamp existed reads that lamp as off.
      return Object.fromEntries(LAMPS.map((l) => [l, raw[l] === true]))
    } catch {
      return null
    }
  }

  // Rebuild from the transition log when lamps.json is missing or unreadable.
  // The log is the record; lamps.json is a cache of its last value, so losing
  // the cache costs nothing. Returns null when there is no log either, which
  // is how a first run is told apart from a damaged one.
  async _foldLog() {
    let raw
    try {
      raw = await fs.readFile(this.logPath, 'utf8')
    } catch {
      return null
    }
    const state = allOff()
    for (const line of raw.split('\n')) {
      if (!line) continue
      // One unreadable row costs that row, not the fold - same fail-safe
      // posture as getSession in store.js.
      try {
        const r = JSON.parse(line)
        if (r && LAMPS.includes(r.lamp)) state[r.lamp] = r.on === true
      } catch { /* unreadable row, skip it */ }
    }
    return state
  }

  _serialize(fn) {
    this.queue = this.queue.then(fn, fn)
    return this.queue
  }

  // Current state, straight from memory. Called on every page serve, so it
  // must not touch the disk.
  list() {
    return { ...this.state }
  }

  // Set one lamp to an explicit value.
  //
  // Explicit, not "toggle", because two people tapping the same lamp within a
  // second of each other is a normal thing here and toggle semantics make the
  // outcome depend on arrival order - both taps meaning "light it" could leave
  // it dark. An explicit target is idempotent: two people asking for `on` get
  // `on`.
  //
  // Returns the full state, or null for an unknown lamp (caller 404s).
  set(lamp, on, now) {
    if (!LAMPS.includes(lamp)) return Promise.resolve(null)
    const next = on === true
    return this._serialize(async () => {
      // A tap that changes nothing is not logged. The log is a history of
      // transitions - keeping it that way is what makes "when did it last come
      // on" answerable by reading the tail, instead of a stream of duplicates
      // from someone idly tapping an already-lit dot. State is still returned,
      // so the caller's client reconciles either way.
      if (this.state[lamp] === next) return this.list()
      this.state[lamp] = next
      await fs.appendFile(this.logPath, JSON.stringify({ lamp, on: next, ts: now }) + '\n')
      await fs.writeFile(this.statePath, JSON.stringify(this.state, null, 2))
      return this.list()
    })
  }

  // Transition history, newest first, for the CLI. Reads the whole log; it
  // grows by one line per actual change, so this stays small in practice.
  async history(limit = 50) {
    let raw
    try {
      raw = await fs.readFile(this.logPath, 'utf8')
    } catch {
      return []
    }
    const rows = []
    for (const line of raw.split('\n')) {
      if (!line) continue
      try {
        const r = JSON.parse(line)
        if (r && LAMPS.includes(r.lamp)) rows.push(r)
      } catch { /* unreadable row, skip it */ }
    }
    return rows.reverse().slice(0, limit)
  }
}
