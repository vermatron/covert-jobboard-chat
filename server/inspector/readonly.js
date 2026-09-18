// Read-only views over the three live stores, for the internal inspector.
//
// The inspector reuses the app's own stores rather than reimplementing their
// readers, because the folds are the interesting part: getSession applies
// attachment tombstones and reaction records, and GifCatalogue._fold applies
// move/retire. A second implementation would drift, and an inspector that shows
// a different transcript than the app does is worse than no inspector.
//
// So instead of copying the readers, each store is subclassed and its single
// write chokepoint is replaced with a throw:
//
//   FileStore       every mutation goes through _serialize / _saveMeta
//   GifCatalogue    every mutation goes through _serialize
//   BlobStore       the only mutation is write()
//
// That makes read-only a property of the objects the inspector holds, not a
// habit its callers have to keep. A future inspector feature that reaches for
// store.archive() gets a loud ReadOnlyViolation instead of quietly editing the
// real conversation.
//
// init() is also overridden throughout to drop the `mkdir(recursive)` the live
// stores do on startup. Creating a data directory is a write, and a missing one
// means the inspector was pointed somewhere wrong - it should say so, not
// silently produce an empty, plausible-looking view.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { FileStore } from '../store.js'
import { BlobStore } from '../blobs.js'
import { GifCatalogue } from '../gifs.js'

export class ReadOnlyViolation extends Error {}

const refuse = (what) => {
  throw new ReadOnlyViolation(`inspector is read-only; refused to ${what}`)
}

export class ReadOnlyStore extends FileStore {
  async init() {
    await this.reload()
    return this
  }

  // The live server caches sessions.json in memory and only re-reads it on
  // restart. The inspector is a separate process watching a directory that
  // process is still writing, so it needs to be able to pick up changes.
  async reload() {
    this.meta = JSON.parse(await fs.readFile(this.metaPath, 'utf8'))
  }

  // Every session on disk, active and archived, newest activity first. The
  // union of the two public listings rather than a peek at this.meta, so the
  // reserved `_admin` key stays filtered out by the store's own rule.
  allSessions() {
    return [...this.listSessions(), ...this.listArchived()]
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  }

  _serialize() { refuse('write chat data') }
  _saveMeta() { refuse('write session metadata') }
}

export class ReadOnlyBlobStore extends BlobStore {
  async init() { return this }

  // Enumerate the blob bag. Nothing else needs this - the app only ever
  // resolves a blobId it was handed - but a gallery of "all images" has to be
  // able to find bytes that no message references any more.
  //
  // `.tmp-*` names are in-flight uploads by the live server; they carry no
  // allowlisted extension precisely so they can't be resolved as blobs, and
  // they're skipped here for the same reason.
  async list() {
    let names
    try {
      names = await fs.readdir(this.dir)
    } catch {
      return [] // no blobs dir yet: no images, not an error
    }
    const out = []
    const seen = new Set() // read() resolves a blobId to one file; one row per id
    for (const name of names) {
      if (name.startsWith('.')) continue
      const ext = path.extname(name).slice(1).toLowerCase()
      const blobId = name.slice(0, -(ext.length + 1))
      if (seen.has(blobId)) continue
      const found = await this.read(blobId) // reuses the id + allowlist guards
      if (!found) continue                  // unrecognised id shape or extension
      seen.add(blobId)
      out.push({ blobId, ext, mime: found.mime, size: found.size, file: found.file })
    }
    return out
  }

  write() { refuse('write a blob') }
}

export class ReadOnlyGifCatalogue extends GifCatalogue {
  async init() { return this }

  // list() hides retired entries because the picker must never offer one. The
  // inspector wants the opposite: a retired gif is exactly the kind of thing
  // you open this tool to find.
  async all() {
    return [...(await this._fold()).values()].sort((a, b) => b.ts - a.ts)
  }

  _serialize() { refuse('write the gif catalogue') }
}

export class MissingDataDir extends Error {}

// Open all three stores against a data directory, or fail with something the
// operator can act on. A data dir with no sessions.json is not an empty
// inspector view, it's the wrong directory.
export async function openReadOnly(dataDir) {
  const metaPath = path.join(dataDir, 'sessions.json')
  try {
    await fs.access(metaPath)
  } catch {
    throw new MissingDataDir(
      `no sessions.json under ${dataDir} - point DATA_DIR at the server's data directory`)
  }
  return {
    dataDir,
    store: await new ReadOnlyStore(dataDir).init(),
    blobs: await new ReadOnlyBlobStore(dataDir).init(),
    catalogue: await new ReadOnlyGifCatalogue(dataDir).init(),
  }
}
