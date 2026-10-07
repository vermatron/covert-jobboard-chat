#!/usr/bin/env node
// Backfill thumbnails for every blob already on disk. New uploads get theirs
// in the background as they arrive; this is for everything sent before that
// existed. Operates on the same DATA_DIR the server uses.
//
//   node thumbs-cli.js        (or: npm run thumbs)
//
// Safe to run while the server is up: renditions are written temp-then-rename,
// so the server either finds a whole file or serves the original, and it picks
// up the new { w, h } sidecars on its own within half a minute. Safe to re-run:
// blobs that are already done are skipped, so an interrupted run just resumes.
// One blob at a time, same as the server, so a Pi stays responsive.

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BlobStore } from './blobs.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')

const blobs = await new BlobStore(DATA_DIR).init()
const ids = await blobs.listIds()
const todo = ids.filter((id) => !blobs.dims(id))
console.log(`${ids.length} blob(s), ${ids.length - todo.length} already done, ${todo.length} to render  (DATA_DIR = ${DATA_DIR})`)

let done = 0
let failed = 0
for (const id of todo) {
  const t = Date.now()
  const ok = await blobs.queueThumbs(id)
  if (ok) done++
  else failed++
  console.log(`  [${done + failed}/${todo.length}] ${id.slice(0, 12)}  ${ok ? `${Date.now() - t} ms` : 'FAILED (original still serves)'}`)
}
console.log(`\nDone: ${done} rendered, ${failed} failed.`)
