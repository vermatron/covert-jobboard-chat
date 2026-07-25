#!/usr/bin/env node
// Command-line restore for archived chats — no UI. Operates on the same
// DATA_DIR the server uses.
//
//   node admin-cli.js list [nickname]     list archived chats (optionally filtered)
//   node admin-cli.js show <sessionId>    print an archived chat's messages
//   node admin-cli.js restore <sessionId> un-archive: chat returns to the inbox
//
// NOTE: if the server is running, restart it after `restore` so it reloads
// metadata from disk (the live process caches it in memory).

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { FileStore } from './store.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')

const [cmd, arg, arg2] = process.argv.slice(2)
const store = await new FileStore(DATA_DIR).init()
const when = (ts) => new Date(ts).toLocaleString()

if (cmd === 'list') {
  const rows = store.listArchived(arg?.toLowerCase())
  if (!rows.length) { console.log('No archived chats.'); process.exit(0) }
  console.log(`${rows.length} archived chat(s):\n`)
  for (const m of rows) {
    console.log(`  ${m.sessionId}`)
    console.log(`    nickname: ${m.nickname}   last activity: ${when(m.lastActivityAt)}\n`)
  }
} else if (cmd === 'show') {
  if (!arg) { console.error('usage: show <sessionId>'); process.exit(1) }
  const msgs = await store.getSession(arg)
  if (!msgs.length) { console.log('No messages (unknown or empty session).'); process.exit(0) }
  for (const m of msgs) console.log(`[${when(m.ts)}] ${m.from}: ${m.text}`)
} else if (cmd === 'restore') {
  if (!arg) { console.error('usage: restore <sessionId>'); process.exit(1) }
  const ok = await store.unarchive(arg)
  if (!ok) { console.error('No such session:', arg); process.exit(1) }
  console.log(`Restored ${arg}. Restart the server so it picks up the change.`)
} else {
  console.log(`Usage:
  node admin-cli.js list [nickname]     list archived chats
  node admin-cli.js show <sessionId>    print an archived chat
  node admin-cli.js restore <sessionId> un-archive a chat

DATA_DIR = ${DATA_DIR}`)
  process.exit(cmd ? 1 : 0)
}
