#!/usr/bin/env node
// Read the lamp record from the command line. Operates on the same DATA_DIR the
// server uses, and never writes - the lamps are tapped in the footer, not here.
//
//   node lamp-cli.js            current state of both lamps and the header
//   node lamp-cli.js log [n]    last n transitions, newest first (default 30)
//
// Safe to run against a live server: both files are read fresh off disk, and
// nothing in here mutates state the running process is caching.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LampStore, BLUE, PINK, RED } from './lamps.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')

const [cmd, arg] = process.argv.slice(2)
const lamps = await new LampStore(DATA_DIR).init()
const when = (ts) => new Date(ts).toLocaleString()

if (!cmd) {
  const state = lamps.list()
  console.log(`left  (${BLUE}): ${state[BLUE] ? 'ON' : 'off'}`)
  console.log(`right (${PINK}): ${state[PINK] ? 'ON' : 'off'}`)
  console.log(`header (${RED}): ${state[RED] ? 'ON' : 'off'}`)
} else if (cmd === 'log') {
  const rows = await lamps.history(Number(arg) || 30)
  if (!rows.length) { console.log('No lamp history yet.'); process.exit(0) }
  for (const r of rows) {
    console.log(`[${when(r.ts)}] ${r.lamp} -> ${r.on ? 'ON' : 'off'}`)
  }
} else {
  console.log(`Usage:
  node lamp-cli.js          current state of both lamps
  node lamp-cli.js log [n]  last n transitions, newest first

DATA_DIR = ${DATA_DIR}`)
  process.exit(1)
}
