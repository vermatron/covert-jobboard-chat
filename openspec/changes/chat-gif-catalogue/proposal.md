# Change: chat-gif-catalogue

## Why

Sending a gif today means finding a `.gif` on your device and uploading it, every
time. There is no way to reuse one, and nothing accumulates: the same reaction
gif gets uploaded from scratch on every use, and a gif someone else sent is
unreachable. `chat-multimedia` deliberately ruled out Tenor/Giphy search (API
key + egress breaks the self-contained posture), which leaves the gap open.

This fills it locally. A gif **catalogue** builds itself from what people
already send - crowd-sourced, no external service - and both sides get a picker
to browse and reuse it.

There are two sets, and they differ by **provenance, not privacy**:

- **general** - crowd-sourced. Any gif sent adds to it. Always available.
- **curated** - admin-write-only. The admin decides what is in it, and activates
  it per thread for as long as that thread lives.

"Curated" is not a secret set and nothing in this change treats it as one. It is
a second shelf the admin can switch on for a conversation.

## What Changes

- **Catalogue**: new append-only `server/data/gifs.jsonl`, folded newest-wins
  exactly like the existing attachment tombstones and reaction records. Control
  types: `gif-add`, `gif-move`, `gif-retag`, `gif-retire`. A malformed or
  orphaned row is skipped, never thrown.
- **Storage stays a flat bag**: catalogue bytes live in the existing
  `server/data/blobs/`, indistinguishable from one-off attachment blobs. Set
  membership is a **field on the record**, not a directory. No new gitignore rule.
- **Blobs become content-addressed**: `blobId` is the sha256 of the bytes rather
  than a random UUID, so uploading a gif that already exists is idempotent and
  dedupes on disk. `read()`'s traversal guard widens to accept both the new hash
  form and the UUIDs already on disk.
- **Per-thread activation**: `curatedActive` on session meta in `sessions.json`.
  Absent/false means general only. Set by the admin over WS, pushed to the
  guest, and gone when the thread ends - `createSession` already supersedes a
  nickname's previous session, so the lifecycle needs no new code and no timer.
- **Picker**: a sheet above the composer with a tab per available set and lazy
  loaded thumbnails. The guest sees the `curated` tab only while it is active
  for their thread. Tabs rather than a mode toggle, so activating a set adds
  gifs instead of taking the general set away.
- **Send by reference**: sending a catalogue gif is WS
  `{ type:'send', gifId }`; the server resolves the ref from the catalogue and
  mints the per-send attachment id. A `gifId` from the curated set is **refused**
  in a thread where curated is not active, so scoping is enforced on write as
  well as on read.
- **Contribution rules**: a guest upload always files to `general`. An admin
  upload files to the set whose tab is open, defaulting to `general`.
- **Full-screen viewing in curated mode**: while curated is active for a thread,
  tapping any photo or gif in the transcript opens it full screen. Outside
  curated mode, bubbles render exactly as they do today with no tap affordance.
  The viewer is a **CSS overlay driven by React state** - not a new tab, not the
  Fullscreen API - so it never changes the URL, never downloads, issues no
  request, and fires none of the events the auth timers listen for. It renders
  inside the chat component's tree so `lock()` unmounts it along with the chat.
  The idle timer is **not** suppressed while it is open.
- **Retire, never delete**: `gif-retire` hides a gif from the picker and never
  unlinks bytes, matching the retention rule everywhere else. Retiring a
  catalogue entry does not touch past sends; archiving one send does not touch
  the catalogue. The two axes are independent.
- **CLI**: `npm run gifs` - `list`, `import <dir> --set <name>` (seed a set by
  dropping files on the Pi), `move <gifId> <set>`, `retire <gifId>`.
- **Tags are reserved, not built**: every `gif-add` writes `tags: []` and the
  fold understands `gif-retag`, but nothing produces tags and there is no
  search. Same play as `attachments: []` sitting empty before
  `chat-multimedia` - it made that change purely additive.
- **Tests**: catalogue fold, hash dedup, curated scoping on read and on send,
  widened blob id guard, activation ending with the thread.

## Impact

- Affected specs: new `chat-gifs` capability (catalogue, sets, activation,
  picker, retire); `chat-messaging` (send a catalogue gif by `gifId`);
  `chat-attachments` (content-addressed blob ids, widened id guard, full-screen
  viewer).
- Affected code: `server/gifs.js` (new), `server/gif-cli.js` (new),
  `server/blobs.js` (content addressing + id guard), `server/store.js`
  (`curatedActive` on session meta), `server/index.js` (WS `gifs`, `curated`,
  `send` by gifId), `secret-keeper-ui/src/covert/gifs.jsx` (new picker),
  `attachments.jsx` (viewer + tap affordance), `GuestChat.jsx`,
  `AdminInbox.jsx`, `README.md`, `server/test.js`.
- No new dependencies. No external network calls. `sha256` comes from the
  `node:crypto` already imported.
- Non-goals: gif search and tag editing (reserved in the schema, not built),
  server-side thumbnail generation, a curation UI beyond "send it from the tab
  you want it filed under", per-guest visibility of the catalogue, pinch-zoom or
  swipe-between-images in the viewer, and any attempt to actually prevent
  saving an image (long-press is suppressed as a deterrent, not a control).
