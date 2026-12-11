// BlobStore: local, non-commit storage for image/gif attachments. Bytes live
// under DATA_DIR/blobs; the chat transcript stores only a reference. Mirrors
// the store's "archive, never delete" rule - nothing here ever unlinks a blob
// except a partial write that failed its size guard.
//
// Blobs are content-addressed: blobId is the sha256 of the bytes, so uploading
// the same gif twice writes one file. That matters for the crowd-sourced gif
// catalogue, where the same reaction gif arrives over and over.
//
// ponytail: nothing is ever pruned, so disk still grows - content addressing
// slows that down but does not bound it. When a `prune-archived --older-than`
// CLI is written it MUST verify that no live reference to the blob remains
// anywhere (any session's JSONL, any catalogue entry) before unlinking: one
// blob can now back many sends, in many threads, so "this send was archived"
// no longer implies "these bytes are unreferenced".
//
// Thumbnails. A bubble draws a photo at most 240 CSS px tall and a picker tile
// at about 100, but used to pull the full original for both - a 3 MB phone
// photo or a 5 MB gif per tile, over a Pi's home upload. So every blob also
// gets two webp renditions under blobs/thumbs/:
//
//   <blobId>.sm.webp   200px longest side - the gif picker grid
//   <blobId>.md.webp   480px longest side - a chat bubble
//   <blobId>.json      { w, h } of the ORIGINAL, as displayed (EXIF-rotated)
//
// Gifs become ANIMATED webp, so a thumbnail still moves; it is just a fraction
// of the bytes. The original stays the source of truth and is what the
// full-screen viewer opens. Thumbnails are derived data: deleting the whole
// thumbs/ folder loses nothing, `npm run thumbs` rebuilds it, and until a
// rendition exists every caller simply gets the original.
//
// The { w, h } sidecar is what lets a bubble reserve its box before the bytes
// arrive, so a lazily loaded image does not shove the thread around as it
// lands. It is written LAST, so its presence means both renditions are done.

import { createWriteStream, readFileSync, promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import sharp from 'sharp'

const MAX_BYTES = 10 * 1024 * 1024 // 10 MB, images
// Voice and video notes recorded in the page. The client caps a video note at
// 3 minutes (a voice note at 10) and asks the encoder for about 1 Mbit/s,
// which lands near 24 MB, but a browser is free to ignore the bitrate hint
// (Safari has), so the cap leaves room for that instead of bouncing an honest
// recording.
const MAX_MEDIA_BYTES = 150 * 1024 * 1024
const EXT = { // allowlist: MIME -> extension. Anything not here is rejected.
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  // What MediaRecorder produces: mp4 from Safari (and Chrome when asked), webm
  // from Chrome and Firefox, ogg from Firefox for audio. read() maps an
  // extension back to exactly one MIME, so audio and video in the same
  // container need different extensions: an audio-only webm is `.weba`, an
  // audio-only mp4 is `.m4a`.
  'audio/webm': 'weba',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'video/webm': 'webm',
  'video/mp4': 'mp4',
}
// 'image' | 'audio' | 'video', from an allowlisted MIME. It decides the size
// cap, whether thumbnails are rendered, and which player the bubble draws.
export const kindOf = (mime) => String(mime || '').split('/')[0]
const capFor = (mime) => (kindOf(mime) === 'image' ? MAX_BYTES : MAX_MEDIA_BYTES)
// A recording's length in seconds, as the client measured it. Cosmetic - it is
// what the bubble shows before the bytes are fetched - so it is clamped to
// something sane and never trusted for anything else.
const MAX_DURATION_S = 60 * 60
function cleanDuration(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n * 10) / 10, MAX_DURATION_S) : undefined
}
// Two accepted id shapes: sha256 (written now) and the random UUIDs written by
// earlier versions. Both are hex-and-dashes only, so neither can carry a slash
// or ".." - accepting the legacy form means no blob on disk needs migrating.
const SHA256_RE = /^[0-9a-f]{64}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const validId = (id) => typeof id === 'string' && (SHA256_RE.test(id) || UUID_RE.test(id))

// Rendition name -> longest side in px. Anything not here is not a thumbnail
// size, and the route falls back to the original for it.
export const THUMB_SIZES = { sm: 200, md: 480 }
const THUMB_QUALITY = 70
// A dims miss is re-checked on disk at most this often, so a thumbnail written
// by the backfill CLI (another process) is picked up without a restart, but a
// thread full of not-yet-thumbnailed images does not stat the disk per row on
// every history push.
const DIMS_RECHECK_MS = 30_000

export class TooLarge extends Error {}
export class BadType extends Error {}

export class BlobStore {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'blobs')
    this.thumbDir = path.join(this.dir, 'thumbs')
    this._dims = new Map()     // blobId -> { w, h }
    this._dimsMiss = new Map() // blobId -> last time a disk lookup found nothing
    this._failed = new Set()   // blobIds sharp could not decode; never retried this process
    this._inflight = new Map() // blobId -> Promise, so one blob is never rendered twice at once
    // One rendition job at a time. A Pi has four slow cores and an SD card; a
    // burst of uploads (or the first picker open after a deploy) must queue,
    // not fan out into a dozen concurrent animated-webp encodes.
    this._thumbQueue = Promise.resolve()
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true })
    // Partials left by an upload that was cut off while a previous run was
    // going down. Nothing refers to a .tmp- file, so they are only disk.
    for (const f of await fs.readdir(this.dir)) {
      if (f.startsWith('.tmp-')) await fs.unlink(path.join(this.dir, f)).catch(() => {})
    }
    // thumbs/ is made on the first successful render, not here, so a store
    // that has never rendered anything looks exactly as it always did.
    let names = []
    try { names = await fs.readdir(this.thumbDir) } catch { /* none rendered yet */ }
    for (const f of names) {
      if (!f.endsWith('.json')) continue
      try {
        const d = JSON.parse(await fs.readFile(path.join(this.thumbDir, f), 'utf8'))
        if (d && d.w > 0 && d.h > 0) this._dims.set(f.slice(0, -'.json'.length), { w: d.w, h: d.h })
      } catch { /* unreadable sidecar: that blob just has no dims until re-rendered */ }
    }
    return this
  }

  isAllowed(mime) {
    return Object.prototype.hasOwnProperty.call(EXT, mime)
  }

  // Reverse of the allowlist, for the callers that have a filename instead of
  // a Content-Type: the gif import CLI and the thumbnail backfill. Null for
  // anything not allowed, so the extension can only ever pick a MIME already
  // on the list. Images only - both callers deal in pictures, and a stray
  // .mp4 in a gif drop folder must not be filed as a gif.
  static mimeForExt(ext) {
    let e = String(ext || '').replace(/^\./, '').toLowerCase()
    if (e === 'jpeg') e = 'jpg'
    for (const [mime, allowed] of Object.entries(EXT)) {
      if (allowed === e && kindOf(mime) === 'image') return mime
    }
    return null
  }

  // Stream `src` (an incoming request) to a new blob. Enforces the size cap as
  // bytes arrive; on overflow the partial file is deleted and TooLarge thrown.
  // Extension comes from the MIME allowlist, never the client filename.
  //
  // The final name is the content hash, which is not known until the last byte
  // arrives, so the write is stream-to-temp then rename. The temp name
  // deliberately carries no allowlisted extension, so read() cannot resolve an
  // in-flight upload as a blob no matter when it is called. The rename is a
  // create-time move rather than a mutation of anything already published, so
  // it does not fight the append-only grain of the rest of the store.
  // `maxBytes` lowers the size cap for a caller that wants less than the
  // type's own (the cover voice note); it never raises it.
  async write(src, { mime, name, duration, maxBytes }) {
    if (!this.isAllowed(mime)) throw new BadType(mime)
    const ext = EXT[mime]
    const kind = kindOf(mime)
    const cap = Math.min(capFor(mime), maxBytes ?? Infinity)
    const temp = path.join(this.dir, `.tmp-${crypto.randomUUID()}`)
    const hash = crypto.createHash('sha256')
    const out = createWriteStream(temp)
    let size = 0
    let ended = false // the source finished properly
    let over = false // the size cap was hit
    try {
      await new Promise((resolve, reject) => {
        src.on('data', (chunk) => {
          size += chunk.length
          if (over) return // already refused: the rest is not ours to keep
          if (size > cap) {
            // The source is left alone. Destroying it here took the socket
            // with it, so the caller's 413 never reached the client; the
            // caller answers and then decides what happens to the rest.
            over = true
            out.destroy()
            reject(new TooLarge())
            return
          }
          hash.update(chunk)
          out.write(chunk)
        })
        src.on('end', () => { ended = true; out.end(resolve) })
        src.on('error', reject)
        // A phone that loses its connection mid-upload: the request closes
        // without ever ending. After 'end' this is a no-op.
        src.on('close', () => { if (!ended && !over) reject(new Error('upload cut off')) })
        out.on('error', reject)
      })
    } catch (e) {
      // createWriteStream opens the fd asynchronously, so on a fast rejection
      // (the size guard fires on the very first chunk) the open can still be
      // in flight when we unlink - the file then gets created AFTER the
      // unlink and the partial survives. Wait for the stream to be fully
      // closed before deleting.
      // Destroyed here, not only on the size guard: a cut-off upload left the
      // stream open, which kept the partial on disk and this call waiting
      // for a 'close' that was never coming.
      out.destroy()
      if (!out.closed) await new Promise((r) => out.once('close', r))
      await fs.unlink(temp).catch(() => {}) // drop the partial
      throw e // no temp, and no target was ever named
    }

    const blobId = hash.digest('hex')
    const file = path.join(this.dir, `${blobId}.${ext}`)
    let deduped = false
    try {
      await fs.stat(file)
      // These exact bytes are already stored. Discard the temp and reuse.
      deduped = true
      await fs.unlink(temp).catch(() => {})
    } catch {
      await fs.rename(temp, file)
    }

    // Fire and forget: the upload answers now, and the bubble shows the
    // original until the renditions land. A no-op if they already exist.
    // Recordings get none: sharp cannot open them, and there is no ffmpeg here
    // to pull a frame with.
    if (kind === 'image') this.queueThumbs(blobId)

    const length = kind === 'image' ? undefined : cleanDuration(duration)
    return {
      id: crypto.randomUUID(), // attachment ref id (per send, distinct from blobId)
      kind,
      mime,
      ...(length ? { duration: length } : {}),
      name: name || `file.${ext}`,
      size,
      blobId,
      deduped,
    }
  }

  // Resolve a blobId to its on-disk file. Guards against path traversal: the
  // id must be a content hash or a legacy UUID, so it can never contain a
  // slash or "..".
  async read(blobId) {
    if (!validId(blobId)) return null
    for (const [mime, ext] of Object.entries(EXT)) {
      const file = path.join(this.dir, `${blobId}.${ext}`)
      try {
        const stat = await fs.stat(file)
        return { file, mime, size: stat.size }
      } catch { /* try next ext */ }
    }
    return null
  }

  // A rendition if it exists yet: { file, mime, size } or null. A miss queues
  // the work (once) so the next request can have it, and the caller serves the
  // original meanwhile - nobody ever waits on an encode.
  async thumb(blobId, size) {
    if (!validId(blobId) || !Object.hasOwn(THUMB_SIZES, size)) return null
    const file = path.join(this.thumbDir, `${blobId}.${size}.webp`)
    try {
      const stat = await fs.stat(file)
      return { file, mime: 'image/webp', size: stat.size }
    } catch {
      this.queueThumbs(blobId)
      return null
    }
  }

  // { w, h } of the original as displayed, or null if not rendered yet. Sync,
  // because it is called per attachment while building a history payload.
  dims(blobId) {
    if (!validId(blobId)) return null
    const hit = this._dims.get(blobId)
    if (hit) return hit
    const last = this._dimsMiss.get(blobId)
    if (last && Date.now() - last < DIMS_RECHECK_MS) return null
    try {
      const d = JSON.parse(readFileSync(path.join(this.thumbDir, `${blobId}.json`), 'utf8'))
      if (d && d.w > 0 && d.h > 0) {
        this._dims.set(blobId, { w: d.w, h: d.h })
        this._dimsMiss.delete(blobId)
        return this._dims.get(blobId)
      }
    } catch { /* not rendered yet */ }
    this._dimsMiss.set(blobId, Date.now())
    return null
  }

  // Queue both renditions for one blob. Resolves true once they exist, false
  // if the blob is unknown or undecodable. Safe to call any number of times:
  // in-flight work is shared, finished work is skipped, failed work is not
  // retried within this process.
  queueThumbs(blobId) {
    if (!validId(blobId) || this._failed.has(blobId)) return Promise.resolve(false)
    if (this._inflight.has(blobId)) return this._inflight.get(blobId)
    const job = this._thumbQueue.then(() => this._renderThumbs(blobId))
    this._thumbQueue = job.catch(() => {}) // one bad blob must not stall the queue
    const p = job
      .catch((e) => {
        this._failed.add(blobId)
        console.warn(`thumbnail failed for ${blobId}: ${e.message}`)
        return false
      })
      .finally(() => this._inflight.delete(blobId))
    this._inflight.set(blobId, p)
    return p
  }

  async _renderThumbs(blobId) {
    const found = await this.read(blobId)
    if (!found || kindOf(found.mime) !== 'image') return false // a recording has no renditions
    const sidecar = path.join(this.thumbDir, `${blobId}.json`)
    try {
      await fs.stat(sidecar) // written last, so this means everything is done
      return true
    } catch { /* not done yet */ }

    // A webp can be animated too, so only png/jpeg are opened single-frame.
    const animated = found.mime === 'image/gif' || found.mime === 'image/webp'
    const meta = await sharp(found.file, { animated }).metadata()
    // pageHeight is one frame of an animation; height would be the whole strip.
    let w = meta.width
    let h = meta.pageHeight || meta.height
    if (meta.orientation >= 5) [w, h] = [h, w] // EXIF 5-8 are the 90-degree turns
    await fs.mkdir(this.thumbDir, { recursive: true })

    for (const [size, px] of Object.entries(THUMB_SIZES)) {
      const out = path.join(this.thumbDir, `${blobId}.${size}.webp`)
      // Same temp-then-rename as write(): the route can stat a rendition at
      // any moment and must never find a half-written one.
      const temp = path.join(this.thumbDir, `.tmp-${crypto.randomUUID()}`)
      try {
        // rotate() with no angle applies the EXIF orientation, so a portrait
        // phone photo is not drawn sideways, and webp output drops the EXIF
        // block (camera, GPS) along the way. Animated frames carry no EXIF
        // orientation, so they skip it.
        let img = sharp(found.file, { animated })
        if (!animated) img = img.rotate()
        await img
          .resize({ width: px, height: px, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: THUMB_QUALITY })
          .toFile(temp)
        await fs.rename(temp, out)
      } catch (e) {
        await fs.unlink(temp).catch(() => {})
        throw e
      }
    }
    await fs.writeFile(sidecar, JSON.stringify({ w, h }))
    this._dims.set(blobId, { w, h })
    this._dimsMiss.delete(blobId)
    return true
  }

  // Every IMAGE blobId on disk, for the thumbnail backfill CLI. In-flight
  // uploads (.tmp-), the thumbs/ folder and recordings are not on the list.
  async listIds() {
    const ids = []
    for (const f of await fs.readdir(this.dir)) {
      const dot = f.lastIndexOf('.')
      if (dot <= 0) continue
      const id = f.slice(0, dot)
      if (validId(id) && BlobStore.mimeForExt(f.slice(dot + 1))) ids.push(id)
    }
    return ids
  }
}

export { MAX_BYTES, MAX_MEDIA_BYTES }
