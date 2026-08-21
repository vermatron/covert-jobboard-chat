#!/usr/bin/env node
// Command-line curation for the gif catalogue - no UI, by the same logic that
// keeps chat restore CLI-only. Operates on the same DATA_DIR the server uses.
//
//   node gif-cli.js list [set]                  list catalogued gifs
//   node gif-cli.js import <dir> --set <name>   hash, store and register a folder
//   node gif-cli.js move <gifId> <set>          move a gif between sets
//   node gif-cli.js retire <gifId>              withdraw from the picker (bytes kept)
//
// `import` is how a set gets seeded: scp a folder of gifs onto the Pi and point
// this at it. Set membership is a record field, not a directory, so the files
// can be dropped anywhere - the importer files them.
//
// NOTE: the running server folds gifs.jsonl on every read, so `move` and
// `retire` show up without a restart. Reconnect the chat to refresh a picker
// that is already open.

import path from 'node:path'
import { promises as fs, createReadStream } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { BlobStore, TooLarge, BadType } from './blobs.js'
import { GifCatalogue, GENERAL } from './gifs.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data')

const argv = process.argv.slice(2)
const [cmd, arg, arg2] = argv
// --set <name> or --set=<name>, defaulting to the crowd-sourced shelf. Both
// forms are accepted because `npm run gifs import ./drop --set curated` lets
// npm eat the bare flag - use `npm run gifs -- import ./drop --set=curated`.
const setFlag = () => {
  const eq = argv.find((a) => a.startsWith('--set='))
  if (eq) return eq.slice('--set='.length) || GENERAL
  const i = argv.indexOf('--set')
  return i >= 0 && argv[i + 1] ? argv[i + 1] : GENERAL
}

const usage = () => console.log(`Usage:
  node gif-cli.js list [set]                  list catalogued gifs
  node gif-cli.js import <dir> --set <name>   hash, store and register a folder
  node gif-cli.js move <gifId> <set>          move a gif between sets
  node gif-cli.js retire <gifId>              withdraw from the picker (bytes kept)

DATA_DIR = ${DATA_DIR}`)

if (!cmd) { usage(); process.exit(0) }

const catalogue = await new GifCatalogue(DATA_DIR).init()
const blobs = await new BlobStore(DATA_DIR).init()
const kb = (n) => `${Math.round((n || 0) / 1024)}k`

if (cmd === 'list') {
  const gifs = await catalogue.list({ sets: arg ? [arg] : undefined })
  if (!gifs.length) { console.log(arg ? `No gifs in set "${arg}".` : 'Catalogue is empty.'); process.exit(0) }
  console.log(`${gifs.length} gif(s):\n`)
  for (const g of gifs) {
    console.log(`  ${g.gifId}`)
    console.log(`    set: ${g.set}   size: ${kb(g.size)}   tags: ${g.tags.length ? g.tags.join(', ') : '-'}`)
    console.log(`    blob: ${g.blobId}   ${g.name || ''}`.trimEnd())
    console.log()
  }
} else if (cmd === 'import') {
  if (!arg) { console.error('usage: import <dir> --set <name>'); process.exit(1) }
  const set = setFlag()
  let names
  try {
    names = await fs.readdir(arg)
  } catch {
    console.error('No such directory:', arg)
    process.exit(1)
  }
  let added = 0, dupes = 0
  const skipped = []
  for (const name of names.sort()) {
    const file = path.join(arg, name)
    if (!(await fs.stat(file)).isFile()) continue
    const mime = BlobStore.mimeForExt(path.extname(name))
    if (!mime) { skipped.push(`${name} (type not allowed)`); continue }
    let meta
    try {
      meta = await blobs.write(createReadStream(file), { mime, name })
    } catch (e) {
      if (e instanceof TooLarge) skipped.push(`${name} (over the 10 MB cap)`)
      else if (e instanceof BadType) skipped.push(`${name} (type not allowed)`)
      else skipped.push(`${name} (${e.message})`)
      continue
    }
    const entry = await catalogue.add({
      blobId: meta.blobId, set, by: 'cli',
      mime: meta.mime, size: meta.size, name: meta.name, now: Date.now(),
    })
    // Idempotent on bytes: a re-import writes no second blob (content
    // addressing) and no second gif-add (the catalogue matched the blobId).
    if (entry.created) { added++; console.log(`  + ${name} -> ${set}  ${entry.gifId}`) }
    else { dupes++; console.log(`  = ${name} already catalogued as ${entry.gifId} (set: ${entry.set})`) }
  }
  console.log(`\n${added} added, ${dupes} already present, ${skipped.length} skipped.`)
  for (const s of skipped) console.log(`  - ${s}`)
  if (added) console.log('\nReconnect the chat to refresh an open picker.')
} else if (cmd === 'move') {
  if (!arg || !arg2) { console.error('usage: move <gifId> <set>'); process.exit(1) }
  if (!await catalogue.move(arg, arg2, Date.now())) { console.error('No such gif:', arg); process.exit(1) }
  console.log(`Moved ${arg} to "${arg2}". Reconnect the chat to refresh an open picker.`)
} else if (cmd === 'retire') {
  if (!arg) { console.error('usage: retire <gifId>'); process.exit(1) }
  if (!await catalogue.retire(arg, Date.now())) { console.error('No such gif:', arg); process.exit(1) }
  console.log(`Retired ${arg}. Bytes are kept and past sends still render.`)
  console.log('Reconnect the chat to refresh an open picker.')
} else {
  usage()
  process.exit(1)
}
