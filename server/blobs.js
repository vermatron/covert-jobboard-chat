// BlobStore: local, non-commit storage for image/gif attachments. Bytes live
// under DATA_DIR/blobs; the chat transcript stores only a reference. Mirrors
// the store's "archive, never delete" rule — nothing here ever unlinks a blob
// except a partial write that failed its size guard.
//
// ponytail: archived blobs are never pruned, so disk grows unbounded. Fine at
// friends-on-LAN scale; add a `prune-archived --older-than` CLI when it matters.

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

  // Stream `src` (an incoming request) to a new blob. Enforces the size cap as
  // bytes arrive; on overflow the partial file is deleted and TooLarge thrown.
  // Extension comes from the MIME allowlist, never the client filename.
  async write(src, { mime, name }) {
    if (!this.isAllowed(mime)) throw new BadType(mime)
    const blobId = crypto.randomUUID()
    const ext = EXT[mime]
    const file = path.join(this.dir, `${blobId}.${ext}`)
    const out = createWriteStream(file)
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
      await fs.unlink(file).catch(() => {}) // drop the partial
      throw e
    }
    return {
      id: crypto.randomUUID(), // attachment ref id (distinct from blobId)
      kind: 'image',
      mime,
      name: name || `file.${ext}`,
      size,
      blobId,
    }
  }

  // Resolve a blobId to its on-disk file. Guards against path traversal: the
  // id must be a UUID, so it can never contain a slash or "..".
  async read(blobId) {
    if (!UUID_RE.test(blobId)) return null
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
