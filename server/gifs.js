// GifCatalogue: metadata about blobs, independent of any message.
//
// Everything else in this app describes bytes from inside a conversation - an
// attachment ref lives in the message record that sent it, so a gif exists
// only as an event in one thread. A catalogue is the first thing here that
// needs to say something about bytes on their own, which is what makes reuse,
// sets, and (later) tags possible.
//
// The file is append-only JSONL folded newest-wins, the same shape store.js
// already uses for attachment tombstones and reactions:
//
//   {"type":"gif-add","gifId":…,"blobId":"<sha256>","set":"general","tags":[],…}
//   {"type":"gif-move","gifId":…,"set":"curated","ts":…}     <- newest wins
//   {"type":"gif-retire","gifId":…,"ts":…}                   <- hidden, bytes kept
//   {"type":"gif-retag","gifId":…,"tags":["reaction"],"ts":…} <- folds today,
//                                                               nothing writes it
//
// `set` is a string, not a boolean: two shelves today ('general' crowd-sourced,
// 'curated' admin-write-only), and a third costs no schema change. Set
// membership is a FIELD, never a directory - the bytes stay in the one flat
// blobs/ bag so blobs.read() keeps resolving by id alone, the same bytes can be
// in two sets without a second copy, and catalogue gifs are not a
// distinguishable subset of the blobs already on disk.
//
// The fold is tolerant by construction, matching getSession's posture: a row
// that does not parse is skipped, an unrecognised control type is ignored, and
// a record naming an unknown gifId never matches anything. One bad row costs
// that row.
//
// Nothing here ever unlinks bytes. `retire` hides a gif from the picker and
// leaves every past send of it rendering - the two axes (archive a send in a
// thread, retire an entry in the catalogue) are independent and neither reaches
// the other.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const GENERAL = 'general'
export const CURATED = 'curated'

export class GifCatalogue {
  constructor(dataDir) {
    this.dir = dataDir
    this.file = path.join(dataDir, 'gifs.jsonl')
    // Same single in-process write queue as FileStore, for the same reason:
    // one Node process, so no cross-process locking is needed.
    this.queue = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true })
    return this // a missing gifs.jsonl is simply an empty catalogue
  }

  _serialize(fn) {
    this.queue = this.queue.then(fn, fn)
    return this.queue
  }

  async _rows() {
    let raw
    try {
      raw = await fs.readFile(this.file, 'utf8')
    } catch {
      return [] // no file yet: empty catalogue, not an error
    }
    const rows = []
    for (const line of raw.split('\n')) {
      if (!line) continue
      try { rows.push(JSON.parse(line)) } catch { /* unreadable row, skip it */ }
    }
    return rows
  }

  // Fold the log into gifId -> entry, newest record per field wins. Retired
  // entries are kept in the map (with `retired: true`) so callers can decide;
  // list() and get() both hide them.
  async _fold() {
    const byId = new Map()
    for (const r of await this._rows()) {
      if (!r || typeof r.gifId !== 'string' || !r.gifId) continue
      if (r.type === 'gif-add') {
        if (byId.has(r.gifId)) continue // duplicate add for the same id: first wins
        if (typeof r.blobId !== 'string' || !r.blobId) continue // useless without bytes
        byId.set(r.gifId, {
          gifId: r.gifId,
          blobId: r.blobId,
          set: typeof r.set === 'string' && r.set ? r.set : GENERAL,
          tags: Array.isArray(r.tags) ? r.tags : [],
          mime: r.mime,
          size: r.size,
          name: r.name,
          by: r.by,
          ts: r.ts ?? 0,
          retired: false,
        })
        continue
      }
      // Every other control type acts on an existing entry. A record naming an
      // unknown gifId matches nothing and is dropped here.
      const e = byId.get(r.gifId)
      if (!e) continue
      if (r.type === 'gif-move') {
        if (typeof r.set === 'string' && r.set) e.set = r.set
      } else if (r.type === 'gif-retire') {
        e.retired = true
      } else if (r.type === 'gif-retag') {
        if (Array.isArray(r.tags)) e.tags = normalizeTags(r.tags)
      }
      // Anything else: an unrecognised type, ignored rather than thrown on.
    }
    return byId
  }

  // Live entries, newest first, restricted to `sets` when given. Callers pass
  // the sets the requester is allowed to see; a set that is not asked for is
  // absent entirely, with no hint that it exists.
  async list({ sets } = {}) {
    const want = Array.isArray(sets) ? new Set(sets) : null
    const out = []
    for (const e of (await this._fold()).values()) {
      if (e.retired) continue
      if (want && !want.has(e.set)) continue
      out.push(e)
    }
    return out.sort((a, b) => b.ts - a.ts)
  }

  // Resolve one gif for the send path. Null for unknown or retired, so a
  // retired gifId cannot be sent even by a client that still has it on screen.
  async get(gifId) {
    if (typeof gifId !== 'string' || !gifId) return null
    const e = (await this._fold()).get(gifId)
    if (!e || e.retired) return null
    return e
  }

  // Register bytes already in the blob store. Idempotent on bytes: because
  // blobIds are content hashes, the same gif arriving from ten people is one
  // entry. An already-catalogued blob returns its existing entry and appends
  // nothing - including when that entry is retired, so a resend cannot quietly
  // undo a retire.
  add({ blobId, set, by, mime, size, name, now }) {
    return this._serialize(async () => {
      const byId = await this._fold()
      for (const e of byId.values()) if (e.blobId === blobId) return { ...e, created: false }
      const record = {
        type: 'gif-add',
        gifId: crypto.randomUUID(),
        blobId,
        set: typeof set === 'string' && set ? set : GENERAL,
        tags: [], // reserved: the fold understands gif-retag, nothing writes tags
        mime,
        size,
        name,
        by, // 'guest' | 'admin' | 'cli'
        ts: now,
      }
      await fs.appendFile(this.file, JSON.stringify(record) + '\n')
      return { ...record, retired: false, created: true }
    })
  }

  // Move / retire / retag all append a control record; no line is ever
  // rewritten. Each returns false for an unknown gifId so the CLI can say so,
  // rather than writing a record that would fold to nothing.
  move(gifId, set, now) {
    return this._serialize(async () => {
      if (!(await this._fold()).has(gifId)) return false
      if (typeof set !== 'string' || !set) return false
      await fs.appendFile(this.file,
        JSON.stringify({ type: 'gif-move', gifId, set, ts: now }) + '\n')
      return true
    })
  }

  retire(gifId, now) {
    return this._serialize(async () => {
      if (!(await this._fold()).has(gifId)) return false
      await fs.appendFile(this.file,
        JSON.stringify({ type: 'gif-retire', gifId, ts: now }) + '\n')
      return true // bytes untouched, past sends still render
    })
  }

  // Reserved for the keyword search that is not built yet. Kept so the schema
  // does not have to move when it lands - see design.md decision 8, including
  // the requirement that search be scoped to the sets the caller can see and
  // never report that matches exist elsewhere.
  retag(gifId, tags, now) {
    return this._serialize(async () => {
      if (!(await this._fold()).has(gifId)) return false
      await fs.appendFile(this.file,
        JSON.stringify({ type: 'gif-retag', gifId, tags: normalizeTags(tags), ts: now }) + '\n')
      return true
    })
  }
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  return [...new Set(tags
    .filter((t) => typeof t === 'string')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean))]
}
