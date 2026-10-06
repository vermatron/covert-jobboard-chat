# Change: internal-inspector

## Why

Everything this app stores is retained and almost none of it is readable.
"Delete" is `archive()` everywhere - a thread, an attachment, a catalogue gif -
and the retention is deliberate. The reading is what never got built:

- An **archived thread** leaves the admin inbox and the only way back to it is
  `npm run chats show <sessionId>`, which needs a UUID you have to find first and
  prints plain text with no images.
- A **person's history is scattered**. `createSession` supersedes a nickname's
  previous session, so someone who has chatted with you ten times has ten
  sessions, nine of them archived, and no view anywhere puts them together. The
  app's unit is the session; nothing's unit is the person.
- An **archived attachment** renders as "removed" on both sides and is
  unreachable after that, even though the bytes are right there on disk.
- **Blobs are content-addressed and shared**, so one file can back many sends in
  many threads. Nothing can answer "where did this picture come from" or "what
  is this file nobody references any more" - which is exactly the question the
  deferred `prune-archived` CLI will have to answer before it can unlink
  anything.

So what is missing is readback. The awkward part is where to put it: the admin
inbox is the obvious home and the wrong one. It sits inside the covert overlay
that the 2-minute away timer tears down, it is reached through the cover site
that is exposed to the internet, and it lives in the process that owns every
write. Browsing an archive in there means more surface on the exposed port, and a
bug in a viewer sitting next to `append()`.

## What Changes

A **separate service**, started by hand, that reads the data directory and
serves nothing else.

- **New `server/inspector/`**: `index.js` (its own HTTP server), `readonly.js`
  (read-only views over the app's stores), `snapshot.js` (the person-first
  index), `app.html` (the whole UI in one file). Run with `npm run inspect`.
- **Read-only by construction, not by discipline.** `readonly.js` subclasses
  `FileStore`, `BlobStore`, and `GifCatalogue` and replaces each one's single
  write chokepoint (`_serialize`/`_saveMeta`, `write`) with a throw. The
  inspector reuses the app's own readers - `getSession`'s tombstone and reaction
  folds, `GifCatalogue._fold`, `blobs.read`'s traversal guard - so it can never
  show a different transcript than the app does, but it cannot archive, react,
  mark-seen, or write a blob. Those methods raise `ReadOnlyViolation`.
- **The unit is a person, not a session.** Sessions are grouped by the same
  lowercased `guest` key the store already keys them by, and every message from
  every session - archived included - is merged into one timeline ordered by
  `ts`. Messages keep their `sessionId` so the UI draws a boundary at each
  thread change, which means interleaved sessions render interleaved rather than
  being silently flattened.
- **Nothing is filtered.** Archived threads, archived attachments, retired
  catalogue gifs, and superseded sessions are the reason the tool exists.
- **An image index built by inversion.** Every attachment ref in every message
  becomes a usage row against its `blobId`, so a blob resolves to who sent it,
  when, in which thread, and whether that send was deleted. Driven from the blob
  bag rather than from the messages, so **unreferenced bytes surface** - the
  input `prune-archived` needs.
- **Isolated from the main flow.** Own port (`INSPECTOR_PORT`, default 8081), own
  process, no shared state, no new dependencies, no WebSocket, no static serving,
  no SPA fallback. The cover site does not link to it and the main server does not
  know it exists.
- **A private network AND a password, both.** The bind is `127.0.0.1` by default;
  `INSPECTOR_HOST` opens it to a LAN, because the archive lives on a Pi and the
  screen you read it on is a phone on the same wifi. Opening the bind retires it
  as a control, so three others take over: every caller's socket address must be
  private (RFC1918, link-local, v6 unique-local) or it gets 403 before routing;
  an open bind with the dev-default password exits 1 rather than putting every
  conversation on the wifi behind a password published in this repo; and the
  variable has to be set on the command line that starts it. `ADMIN_PASSWORD`
  (the same one, timing-safe compared, rate-limited with the existing
  `RateLimiter`) is the gate in either mode. Sessions are an in-memory sliding
  30-minute cookie, so stopping the process logs you out and nothing about who
  looked at what is written down.
- **Honest status codes**, unlike the cover site's 404-as-camouflage. This port
  is loopback-only, so pretending a feature is absent buys no deniability and
  only makes a mistyped password harder to diagnose.
- **Never creates the data directory.** `mkdir(recursive)` is dropped from every
  `init()`; a directory with no `sessions.json` exits 1 with the path it tried,
  because that means the wrong `DATA_DIR`, not an empty archive.
- **Picks up live writes without a restart**, which `npm run chats restore`
  cannot - the snapshot is invalidated by a fingerprint of the directory, so a
  message arriving while you browse shows up on the next request.
- **Tests** (`server/inspector/inspector.test.js`): driven end-to-end against a
  spawned process and a seeded directory. The load-bearing one hashes every file
  before and after exercising every endpoint and asserts the directory is
  byte-identical - the read-only claim proved by observation, not by inspection
  of the code.

## Impact

- Affected specs: new `internal-inspector` capability. **No existing capability
  changes**: no spec, schema, record type, or byte on disk is touched, which is
  what lets this be additive.
- Affected code: `server/inspector/*` (all new), `server/package.json` (one
  script), `README.md`. Nothing in `index.js`, `store.js`, `blobs.js`, `gifs.js`,
  `auth.js`, or the UI is modified - `auth.js` is imported for
  `adminPassword`/`RateLimiter` and `store.js`/`blobs.js`/`gifs.js` are
  subclassed, never edited.
- No new dependencies (`node:http` and the built-ins; `ws` is not needed because
  nothing here pushes).
- **Non-goals**, and each for a reason:
  - **Any write.** No restore, no un-archive, no delete. Restore stays in
    `admin-cli.js`; a read-only tool that grows one write button is no longer a
    read-only tool.
  - **Access from outside the house.** No tunnel, no auth token in a URL, no
    public bind. `INSPECTOR_HOST` reaches your own LAN and the private-caller
    check refuses anything further; over the internet, use an SSH forward.
  - **Full-text search across transcripts.** The filters are per-person and
    per-image. Search is worth doing once there is enough history to need it.
  - **Pruning unreferenced blobs.** This change surfaces them; deciding to
    unlink bytes is a different change with a different risk profile.
  - **Any link from the cover site**, including a hidden one. The cover site's
    whole posture is that the chat is not discoverable from it; an inspector door
    would be a second thing to find.
