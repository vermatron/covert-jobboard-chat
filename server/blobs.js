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

import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const MAX_BYTES = 10 * 1024 * 1024 // 10 MB
const EXT = { // allowlist: MIME -> extension. Anything not here is rejected.
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
}
// Two accepted id shapes: sha256 (written now) and the random UUIDs written by
// earlier versions. Both are hex-and-dashes only, so neither can carry a slash
// or ".." - accepting the legacy form means no blob on disk needs migrating.
const SHA256_RE = /^[0-9a-f]{64}$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export class TooLarge extends Error {}
export class BadType extends Error {}

export class BlobStore {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'blobs')
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true })
    return this
  }

  isAllowed(mime) {
    return Object.prototype.hasOwnProperty.call(EXT, mime)
  }

  // Reverse of the allowlist, for the one caller that has a filename instead of
  // a Content-Type: the gif import CLI. Null for anything not allowed, so the
  // extension can only ever pick a MIME already on the list.
  static mimeForExt(ext) {
    let e = String(ext || '').replace(/^\./, '').toLowerCase()
    if (e === 'jpeg') e = 'jpg'
    for (const [mime, allowed] of Object.entries(EXT)) if (allowed === e) return mime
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
  async write(src, { mime, name }) {
    if (!this.isAllowed(mime)) throw new BadType(mime)
    const ext = EXT[mime]
    const temp = path.join(this.dir, `.tmp-${crypto.randomUUID()}`)
    const hash = crypto.createHash('sha256')
    const out = createWriteStream(temp)
    let size = 0
    try {
      await new Promise((resolve, reject) => {
        src.on('data', (chunk) => {
          size += chunk.length
          if (size > MAX_BYTES) {
            src.destroy()
            out.destroy()
            reject(new TooLarge())
            return
          }
          hash.update(chunk)
          out.write(chunk)
        })
        src.on('end', () => out.end(resolve))
        src.on('error', reject)
        out.on('error', reject)
      })
    } catch (e) {
      // createWriteStream opens the fd asynchronously, so on a fast rejection
      // (the size guard fires on the very first chunk) the open can still be
      // in flight when we unlink - the file then gets created AFTER the
      // unlink and the partial survives. Wait for the stream to be fully
      // closed before deleting.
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

    return {
      id: crypto.randomUUID(), // attachment ref id (per send, distinct from blobId)
      kind: 'image',
      mime,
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
    if (typeof blobId !== 'string') return null
    if (!SHA256_RE.test(blobId) && !UUID_RE.test(blobId)) return null
    for (const [mime, ext] of Object.entries(EXT)) {
      const file = path.join(this.dir, `${blobId}.${ext}`)
      try {
        const stat = await fs.stat(file)
        return { file, mime, size: stat.size }
      } catch { /* try next ext */ }
    }
    return null
  }
}

export { MAX_BYTES }
