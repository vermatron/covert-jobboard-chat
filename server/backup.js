// Housekeeping moves out of DATA_DIR: two tasks, both "move, never remove".
//
//   media  non-gif blobs (png/jpg/webp) that no unarchived chat references
//   chats  archived chats: their transcripts and their sessions.json entries
//
// and runRestore, which reads those runs' logs and moves things back, all of
// them or just one person's.
//
// Each run gets its own fresh directory under the backup root, holding the
// moved files at their DATA_DIR-relative paths plus a moved.json log saying
// what went from where to where. The log is rewritten after every single move,
// so a run that dies halfway still describes exactly what it did. Nothing is
// ever unlinked except a source whose copy has already been verified, which is
// only needed when the backup root is on another filesystem and rename fails.
//
// Both tasks read DATA_DIR's files directly rather than through FileStore,
// because FileStore.init() treats an unreadable sessions.json as "no sessions"
// - fine for a server starting fresh, but for the media task that would mean
// "nothing is referenced, move every photo". Here an unreadable sessions.json
// aborts the run.

import { promises as fs, constants as FS } from 'node:fs'
import path from 'node:path'
import net from 'node:net'

const ADMIN_KEY = '_admin' // see store.js: reserved, never a session
const NON_GIF = new Set(['.png', '.jpg', '.webp']) // blobs.js allowlist minus gif
// A blob's derived files under blobs/thumbs/ (see THUMB_SIZES in blobs.js).
// Spelled out rather than imported: blobs.js pulls in sharp, and a file mover
// should not need an image library to load.
const THUMB_FILES = ['.sm.webp', '.md.webp', '.json']
// A reference is a "blobId" field anywhere in a row. Matched as text rather than
// parsed, so a row that no longer parses still protects the bytes it names.
const BLOB_REF = /"blobId"\s*:\s*"([^"\\]+)"/g

export class BackupError extends Error {}

async function readSessions(dataDir) {
  const file = path.join(dataDir, 'sessions.json')
  let raw
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch (e) {
    throw new BackupError(`cannot read ${file} (${e.code || e.message}) - refusing to guess which chats are live`)
  }
  let meta
  try {
    meta = JSON.parse(raw)
  } catch {
    throw new BackupError(`${file} is not valid JSON - refusing to guess which chats are live`)
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    throw new BackupError(`${file} is not a session map - refusing to guess which chats are live`)
  }
  return meta
}

const sessionsOf = (meta) =>
  Object.entries(meta).filter(([id, m]) => id !== ADMIN_KEY && m && typeof m === 'object')

async function readIfExists(file) {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return null
    throw e
  }
}

function blobRefs(text, into) {
  if (text) for (const [, id] of text.matchAll(BLOB_REF)) into.add(id)
  return into
}

// What the media task would move, and why everything else stays.
//
// Kept: every blob an unarchived session's transcript names (including
// attachments deleted with 🗑, which a CLI restore can bring back), every blob
// the gif catalogue names, every gif, and anything that is not an allowlisted
// image (temp uploads, strays) - this task only claims what it understands.
export async function planMedia(dataDir) {
  const meta = await readSessions(dataDir)
  const live = new Set()
  const liveSessions = sessionsOf(meta).filter(([, m]) => !m.archived)
  for (const [id] of liveSessions) blobRefs(await readIfExists(path.join(dataDir, `${id}.jsonl`)), live)
  const catalogued = blobRefs(await readIfExists(path.join(dataDir, 'gifs.jsonl')), new Set())

  const blobDir = path.join(dataDir, 'blobs')
  let names = []
  try {
    names = await fs.readdir(blobDir)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }

  const moves = []
  const kept = { referenced: 0, catalogued: 0, gif: 0, other: 0 }
  for (const name of names.sort()) {
    const file = path.join(blobDir, name)
    const stat = await fs.stat(file)
    if (!stat.isFile()) continue
    const ext = path.extname(name).toLowerCase()
    const blobId = path.basename(name, path.extname(name))
    if (ext === '.gif') kept.gif++
    else if (name.startsWith('.') || !NON_GIF.has(ext)) kept.other++
    else if (live.has(blobId)) kept.referenced++
    else if (catalogued.has(blobId)) kept.catalogued++
    else {
      moves.push({ relative: path.join('blobs', name), blobId, size: stat.size, mtime: stat.mtime.toISOString() })
      // Its renditions go with it (see blobs.js). Left behind they would be
      // orphans: never served, since the blob route checks the original first,
      // but still a copy of the photo sitting in DATA_DIR. Same blobId, so
      // restore brings them back with the original.
      for (const t of THUMB_FILES) {
        const relative = path.join('blobs', 'thumbs', `${blobId}${t}`)
        let ts
        try {
          ts = await fs.stat(path.join(dataDir, relative))
        } catch (e) {
          if (e.code === 'ENOENT') continue
          throw e
        }
        if (ts.isFile()) moves.push({ relative, blobId, thumbnail: true, size: ts.size, mtime: ts.mtime.toISOString() })
      }
    }
  }
  return { moves, kept, liveSessions: liveSessions.length }
}

// What the chats task would move: every archived session's transcript, plus
// its sessions.json entry, which is carried whole in the log so it can be put
// back. A session archived before anyone typed has no transcript; only its
// entry moves.
export async function planChats(dataDir) {
  const meta = await readSessions(dataDir)
  const moves = []
  for (const [id, m] of sessionsOf(meta)) {
    if (!m.archived) continue
    const relative = `${id}.jsonl`
    let size = null
    try {
      size = (await fs.stat(path.join(dataDir, relative))).size
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    moves.push({ sessionId: id, nickname: m.nickname ?? null, relative: size === null ? null : relative, size, meta: m })
  }
  return { moves, kept: { liveSessions: sessionsOf(meta).length - moves.length } }
}

// rename when we can; copy-verify-unlink when the backup root is on another
// filesystem. COPYFILE_EXCL and the existence check mean nothing in the backup
// is ever overwritten.
async function moveFile(from, to) {
  await fs.mkdir(path.dirname(to), { recursive: true })
  try {
    await fs.access(to)
    throw new BackupError(`refusing to overwrite ${to}`)
  } catch (e) {
    if (e instanceof BackupError) throw e
  }
  try {
    await fs.rename(from, to)
  } catch (e) {
    if (e.code !== 'EXDEV') throw e
    await fs.copyFile(from, to, FS.COPYFILE_EXCL)
    const [a, b] = await Promise.all([fs.stat(from), fs.stat(to)])
    if (a.size !== b.size) throw new BackupError(`copy of ${from} came out ${b.size} bytes, expected ${a.size}; source left in place`)
    await fs.unlink(from)
  }
}

async function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp-${process.pid}`
  await fs.writeFile(tmp, JSON.stringify(value, null, 2))
  await fs.rename(tmp, file)
}

const stamp = (d) => d.toISOString().replace(/[:.]/g, '-')

// A fresh run directory: the leaf mkdir is not recursive, so a name clash fails
// instead of merging into an earlier run's backup.
async function makeRunDir(backupRoot, kind, now) {
  await fs.mkdir(backupRoot, { recursive: true })
  const dir = path.join(path.resolve(backupRoot), `${kind}-${stamp(now)}`)
  await fs.mkdir(dir)
  return dir
}

// Run one task. Returns the log (also written to <runDir>/moved.json unless
// dryRun, in which case nothing on disk changes at all).
export async function runBackup(kind, { dataDir, backupRoot, dryRun = false, now = new Date() }) {
  if (kind !== 'media' && kind !== 'chats') throw new BackupError(`unknown task: ${kind}`)
  dataDir = path.resolve(dataDir)
  const plan = kind === 'media' ? await planMedia(dataDir) : await planChats(dataDir)

  const log = {
    task: kind,
    dryRun,
    startedAt: now.toISOString(),
    finishedAt: null,
    dataDir,
    backupDir: null,
    kept: plan.kept,
    moved: [],
    failed: [],
  }
  if (dryRun || !plan.moves.length) {
    log.planned = plan.moves.map(({ meta, ...rest }) => rest)
    log.finishedAt = new Date().toISOString()
    return log
  }

  const runDir = await makeRunDir(backupRoot, kind, now)
  const logFile = path.join(runDir, 'moved.json')
  log.backupDir = runDir
  const save = () => writeJsonAtomic(logFile, log)
  await save()

  if (kind === 'chats') {
    // The untouched original goes in first, so whatever happens next the run
    // directory holds the session map exactly as it was.
    await fs.copyFile(path.join(dataDir, 'sessions.json'), path.join(runDir, 'sessions.before.json'), FS.COPYFILE_EXCL)
  }

  const movedIds = []
  for (const item of plan.moves) {
    const entry = { ...item, from: null, to: null, movedAt: null }
    try {
      if (item.relative) {
        entry.from = path.join(dataDir, item.relative)
        entry.to = path.join(runDir, 'files', item.relative)
        await moveFile(entry.from, entry.to)
      }
      entry.movedAt = new Date().toISOString()
      log.moved.push(entry)
      if (kind === 'chats') movedIds.push(item.sessionId)
    } catch (e) {
      log.failed.push({ ...entry, error: e.message })
    }
    await save()
  }

  if (kind === 'chats' && movedIds.length) {
    // Re-read rather than reuse the plan's copy, then drop only the sessions
    // whose transcript actually made it into the backup.
    const meta = await readSessions(dataDir)
    for (const id of movedIds) delete meta[id]
    await writeJsonAtomic(path.join(dataDir, 'sessions.json'), meta)
    log.sessionsJsonUpdated = true
  }

  log.finishedAt = new Date().toISOString()
  await save()
  return log
}

// --- restore ---------------------------------------------------------------
//
// The reverse trip, read entirely from moved.json logs. A location is either
// one run directory (it holds a moved.json) or a backup root whose immediate
// subdirectories are runs; any mix of the two can be given.
//
// With `users`, only that person's things come back: chats whose logged
// metadata names them, and backed-up media that one of their transcripts
// references - counting both transcripts already in DATA_DIR and the ones this
// same restore is bringing back. Without it, everything in the locations does.
//
// Same rules as the outbound trip: files are moved, never deleted; nothing in
// DATA_DIR is overwritten; a chat whose session id is already in sessions.json
// is left in the backup. Chats come back archived, exactly as they left, so the
// admin decides from the history panel whether to reopen one. moved.json is
// never edited - each run directory a restore touched gets its own
// restored-<timestamp>.json saying what went back.

async function findRuns(locations) {
  const runs = []
  for (const loc of locations) {
    const dir = path.resolve(loc)
    const own = await readIfExists(path.join(dir, 'moved.json'))
    if (own !== null) { runs.push({ dir, log: JSON.parse(own) }); continue }
    let names
    try {
      names = await fs.readdir(dir)
    } catch (e) {
      throw new BackupError(`cannot read backup location ${dir} (${e.code || e.message})`)
    }
    const found = []
    for (const n of names.sort()) {
      const raw = await readIfExists(path.join(dir, n, 'moved.json')).catch(() => null)
      if (raw !== null) found.push({ dir: path.join(dir, n), log: JSON.parse(raw) })
    }
    if (!found.length) throw new BackupError(`no moved.json in ${dir} or its subfolders`)
    runs.push(...found)
  }
  return runs
}

const userOf = (meta) => String(meta?.guest ?? meta?.nickname ?? '').toLowerCase()

// Where the logged file sits now: in the backup (restorable), already back in
// DATA_DIR (a previous restore did it), or nowhere we can see.
async function locate(dataDir, runDir, relative) {
  const inBackup = path.join(runDir, 'files', relative)
  const inData = path.join(dataDir, relative)
  const exists = (f) => fs.stat(f).then(() => true, () => false)
  return { inBackup, inData, backed: await exists(inBackup), present: await exists(inData) }
}

export async function runRestore({ dataDir, locations, users = null, dryRun = false, now = new Date() }) {
  dataDir = path.resolve(dataDir)
  const wanted = users?.length ? new Set(users.map((u) => u.toLowerCase())) : null
  const meta = await readSessions(dataDir) // aborts on a bad map, same as the outbound tasks
  const runs = await findRuns(locations)

  const chats = [], media = []
  for (const run of runs) {
    for (const item of run.log.moved || []) {
      if (run.log.task === 'chats') chats.push({ run, item })
      else if (run.log.task === 'media') media.push({ run, item })
    }
  }

  const log = { task: 'restore', dryRun, startedAt: now.toISOString(), finishedAt: null, dataDir, users: users ?? null, restored: [], skipped: [], failed: [] }
  const plan = [] // { run, item, kind, from, to }
  const skip = (run, item, kind, reason) => log.skipped.push({ kind, backupDir: run.dir, relative: item.relative, sessionId: item.sessionId, reason })

  const chosenChats = []
  for (const { run, item } of chats) {
    if (wanted && !wanted.has(userOf(item.meta))) continue
    if (meta[item.sessionId]) { skip(run, item, 'chat', 'session id already in sessions.json'); continue }
    let where = null
    if (item.relative) {
      where = await locate(dataDir, run.dir, item.relative)
      if (where.present) { skip(run, item, 'chat', 'transcript already in data dir'); continue }
      if (!where.backed) { skip(run, item, 'chat', 'transcript missing from backup'); continue }
    }
    chosenChats.push({ run, item, where })
    plan.push({ run, item, kind: 'chat', from: where?.inBackup ?? null, to: where?.inData ?? null })
  }

  // Media follows its user's chats. Collected before anything moves, so a dry
  // run reports the same set a real one would restore.
  let refs = null
  if (wanted) {
    refs = new Set()
    for (const [id, m] of sessionsOf(meta)) {
      if (wanted.has(userOf(m))) blobRefs(await readIfExists(path.join(dataDir, `${id}.jsonl`)), refs)
    }
    for (const c of chosenChats) if (c.where) blobRefs(await readIfExists(c.where.inBackup), refs)
  }
  const seenBlob = new Set()
  for (const { run, item } of media) {
    if (refs && !refs.has(item.blobId)) continue
    const where = await locate(dataDir, run.dir, item.relative)
    if (where.present) { skip(run, item, 'media', 'already in data dir'); continue }
    if (!where.backed) { skip(run, item, 'media', 'missing from backup'); continue }
    if (seenBlob.has(item.relative)) { skip(run, item, 'media', 'same file restored from another backup'); continue }
    seenBlob.add(item.relative)
    plan.push({ run, item, kind: 'media', from: where.inBackup, to: where.inData })
  }

  if (dryRun) {
    log.planned = plan.map(({ run, item, kind, from, to }) => ({ kind, backupDir: run.dir, sessionId: item.sessionId, nickname: item.nickname, relative: item.relative, from, to }))
    log.finishedAt = new Date().toISOString()
    return log
  }

  const perRun = new Map() // run dir -> entries restored from it
  const restoredMeta = {}
  for (const p of plan) {
    const entry = { kind: p.kind, backupDir: p.run.dir, sessionId: p.item.sessionId, nickname: p.item.nickname, relative: p.item.relative, from: p.from, to: p.to, restoredAt: null }
    try {
      if (p.from) await moveFile(p.from, p.to)
      entry.restoredAt = new Date().toISOString()
      log.restored.push(entry)
      if (p.kind === 'chat') restoredMeta[p.item.sessionId] = p.item.meta
      if (!perRun.has(p.run.dir)) perRun.set(p.run.dir, [])
      perRun.get(p.run.dir).push(entry)
    } catch (e) {
      log.failed.push({ ...entry, error: e.message })
    }
  }

  if (Object.keys(restoredMeta).length) {
    // Re-read so nothing written since the plan was made is lost, and never
    // replace an id that has turned up in the meantime.
    const current = await readSessions(dataDir)
    for (const [id, m] of Object.entries(restoredMeta)) if (!current[id]) current[id] = m
    await writeJsonAtomic(path.join(dataDir, 'sessions.json'), current)
    log.sessionsJsonUpdated = true
  }

  log.finishedAt = new Date().toISOString()
  for (const [dir, entries] of perRun) {
    await writeJsonAtomic(path.join(dir, `restored-${stamp(now)}.json`), { ...log, restored: entries })
  }
  return log
}

// The server keeps sessions.json in memory and rewrites it on every change, so
// a chats run behind a live server would be silently undone by the next
// message. A media run behind one races uploads: a re-upload of bytes we are
// moving dedups onto the old file just before it leaves. So both tasks want the
// server stopped; this is how the CLI checks.
export function serverListening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.connect({ port: Number(port), host })
    const done = (up) => { sock.destroy(); resolve(up) }
    sock.once('connect', () => done(true))
    sock.once('error', () => done(false))
    sock.setTimeout(1000, () => done(false))
  })
}
