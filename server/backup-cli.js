#!/usr/bin/env node
// Move things out of DATA_DIR into a backup folder, never deleting anything.
// Operates on the same DATA_DIR the server uses.
//
//   node backup-cli.js media [--dry-run] [--to=<dir>]   non-gif media no unarchived chat uses
//   node backup-cli.js chats [--dry-run] [--to=<dir>]   archived chats (transcript + metadata)
//   node backup-cli.js restore [<location>...] [--user=<nick>[,<nick>]] [--dry-run]
//                                                       move backed-up things back
//
// Every run writes <backup root>/<task>-<timestamp>/moved.json listing each
// file's original path and where it went. --dry-run prints that list and
// touches nothing. restore takes run folders or backup roots (default: the
// backup root) and, with --user, brings back only that person's chats and the
// media their chats use. It never overwrites anything already in DATA_DIR.
//
// Stop the server first. It caches sessions.json in memory and would write the
// moved chats straight back on its next save; the CLI refuses to run while
// something is listening on PORT unless given --force.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runBackup, runRestore, serverListening, BackupError } from './backup.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')
const PORT = process.env.PORT || 8080

const argv = process.argv.slice(2)
const [cmd] = argv
const flag = (name) => argv.includes(`--${name}`)
const toFlag = () => {
  const eq = argv.find((a) => a.startsWith('--to='))
  if (eq) return eq.slice('--to='.length)
  const i = argv.indexOf('--to')
  return i >= 0 ? argv[i + 1] : undefined
}
// --user=a,b or --user a, repeatable.
const userFlag = () => {
  const out = []
  argv.forEach((a, i) => {
    if (a.startsWith('--user=')) out.push(a.slice('--user='.length))
    else if (a === '--user' && argv[i + 1]) out.push(argv[i + 1])
  })
  return out.flatMap((u) => u.split(',')).map((u) => u.trim()).filter(Boolean)
}
// Bare arguments after the command, minus flags and the values they took.
const positional = () => argv.slice(1).filter((a, i, all) =>
  !a.startsWith('--') && all[i - 1] !== '--to' && all[i - 1] !== '--user')
const BACKUP_DIR = toFlag() || process.env.BACKUP_DIR || path.join(__dirname, 'backups')

const usage = () => console.log(`Usage:
  node backup-cli.js media [--dry-run] [--to=<dir>]   move non-gif media no unarchived chat uses
  node backup-cli.js chats [--dry-run] [--to=<dir>]   move archived chats (transcript + metadata)
  node backup-cli.js restore [<location>...] [--user=<nick>[,<nick>]] [--dry-run]
                                                      move backed-up chats/media back

  --dry-run   list what would move, change nothing
  --to=<dir>  backup root (default $BACKUP_DIR or server/backups)
  --user=<n>  restore only this person's chats and the media they use
  --force     run even though the server is listening on PORT

DATA_DIR   = ${DATA_DIR}
BACKUP_DIR = ${BACKUP_DIR}`)

if (cmd !== 'media' && cmd !== 'chats' && cmd !== 'restore') { usage(); process.exit(cmd ? 1 : 0) }

const dryRun = flag('dry-run')
if (!dryRun && !flag('force') && await serverListening(PORT)) {
  console.error(`Something is listening on port ${PORT} - stop the server first (or pass --force).`)
  process.exit(1)
}

const kb = (n) => `${Math.round((n || 0) / 1024)}k`

if (cmd === 'restore') {
  const locations = positional()
  const users = userFlag()
  let log
  try {
    log = await runRestore({ dataDir: DATA_DIR, locations: locations.length ? locations : [BACKUP_DIR], users, dryRun })
  } catch (e) {
    if (e instanceof BackupError) { console.error(e.message); process.exit(1) }
    throw e
  }
  const items = dryRun ? log.planned : log.restored
  const who = users.length ? ` for ${users.join(', ')}` : ''
  console.log(`${dryRun ? 'Would restore' : 'Restored'} ${items.length} item(s)${who}:`)
  for (const i of items) {
    console.log(i.kind === 'chat'
      ? `  chat   ${i.sessionId}  ${i.nickname ?? '-'}${i.relative ? '' : '  (metadata only)'}`
      : `  media  ${i.relative}`)
  }
  if (log.skipped.length) {
    console.log(`\nSkipped ${log.skipped.length}, left in the backup:`)
    for (const s of log.skipped) console.log(`  ${s.relative ?? s.sessionId}: ${s.reason}`)
  }
  if (log.failed.length) {
    console.error(`\n${log.failed.length} failed, left in the backup:`)
    for (const f of log.failed) console.error(`  ${f.relative ?? f.sessionId}: ${f.error}`)
  }
  if (!dryRun && log.restored.length) console.log('\nRestored chats come back archived - reopen one from the history panel. A restored-<time>.json log sits next to each moved.json used.')
  process.exit(log.failed.length ? 1 : 0)
}

let log
try {
  log = await runBackup(cmd, { dataDir: DATA_DIR, backupRoot: BACKUP_DIR, dryRun })
} catch (e) {
  if (e instanceof BackupError) { console.error(e.message); process.exit(1) }
  throw e
}

const items = dryRun || !log.backupDir ? log.planned : log.moved
const label = (i) => cmd === 'media'
  ? `${i.relative}  ${kb(i.size)}`
  : `${i.sessionId}  ${i.nickname ?? '-'}  ${i.relative ? kb(i.size) : '(no transcript, metadata only)'}`

console.log(`${dryRun ? 'Would move' : 'Moved'} ${items.length} ${cmd === 'media' ? 'file(s)' : 'chat(s)'}:`)
for (const i of items) console.log(`  ${label(i)}`)
const kept = Object.entries(log.kept).map(([k, v]) => `${k} ${v}`).join(', ')
console.log(`\nKept in place: ${kept}`)
if (log.failed.length) {
  console.error(`\n${log.failed.length} failed, left where they were:`)
  for (const f of log.failed) console.error(`  ${f.relative ?? f.sessionId}: ${f.error}`)
}
if (log.backupDir) console.log(`\nLog: ${path.join(log.backupDir, 'moved.json')}`)
else if (!dryRun) console.log('\nNothing to move; no backup folder created.')
process.exit(log.failed.length ? 1 : 0)
