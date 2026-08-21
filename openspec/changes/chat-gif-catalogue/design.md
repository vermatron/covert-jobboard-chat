# Design: chat-gif-catalogue

## Context

`chat-multimedia` gave every message an `attachments` array of refs, with bytes
in `server/data/blobs/<uuid>.<ext>` and metadata inline in the message record.
That works for one-off images and it is why gifs "work" today: a gif is an image
file.

What it cannot do is **reuse**. There is no index of any kind under `blobs/` -
it is a bag of opaque UUID-named files whose meaning lives entirely in whichever
`.jsonl` happens to reference them. So a gif exists only as an event inside one
conversation. Nothing accumulates, nothing is browsable, and there is nowhere
for a tag to live.

A catalogue is therefore the first thing in this app that needs metadata about
bytes, independent of any message. Everything below follows from making that fit
the patterns already in `store.js`: append-only, control records, newest-wins
fold, skip-don't-throw on corrupt rows, retain-never-delete.

## Goals / Non-goals

**Goals**
- A local gif catalogue that grows from what people already send.
- Two sets that differ by provenance: `general` crowd-sourced, `curated`
  admin-write-only.
- The admin can activate `curated` for one thread, for that thread's lifetime.
- Browse and pick a gif; reuse costs no upload.
- View a photo or gif full screen while curated is active, without leaving the
  page, changing the URL, downloading, or disturbing the auth timers.
- Reserve the shape tags and keyword search will need, without building either.
- Zero new dependencies, zero external calls, nothing new to gitignore.

**Non-goals**
- **Secrecy.** `curated` is not hidden, not access-controlled, and not protected
  by a second passcode. Anyone who can reach the chat can be shown it. The word
  "curated" is load-bearing: this is a shelf, not a vault.
- **Search and tag editing.** `tags: []` is written and `gif-retag` folds, but
  nothing writes tags and no query path exists.
- **Thumbnail generation / server-side resize.** Inherited non-goal from
  `chat-multimedia`; see Risks, because a picker strains it in a way a chat
  bubble did not.
- **A curation UI.** Building `curated` is "send a gif with that tab open", plus
  a CLI for bulk and corrections. No drag-and-drop manager.
- **Per-guest catalogues.** The catalogue is global. See Risks.
- **A media gallery.** The viewer shows one image. No pinch-zoom, no swiping
  between attachments, no filmstrip.
- **Preventing saves.** Long-press "Save image" is suppressed so it is not
  offered by accident, but the bytes are in the DOM and the blob URL works for
  any token holder. A deterrent, not a control, and documented as such.

## Key decisions

### 1. The catalogue is an append-only fold, not an index file

Three options for where gif metadata lives:

| | `gifs/index.json` | sidecar `.json` per gif | append-only `gifs.jsonl` |
|---|---|---|---|
| Existing precedent | `sessions.json` | none | `attach-archive`, `react` |
| Retag / move set | rewrite whole file | mutate a file | append a record |
| Cost of one corrupt row | whole catalogue | one gif | one row |
| Search when it lands | in-memory map | directory scan | in-memory map |

`gifs.jsonl` wins on precedent and on blast radius. It is the same shape
`getSession` already folds:

```
 server/data/gifs.jsonl
 {"type":"gif-add","gifId":"g1","blobId":"<sha256>","set":"general","tags":[],"by":"guest","ts":…}
 {"type":"gif-add","gifId":"g2","blobId":"<sha256>","set":"curated","tags":[],"by":"admin","ts":…}
 {"type":"gif-move","gifId":"g1","set":"curated","ts":…}      ← newest wins
 {"type":"gif-retire","gifId":"g2","ts":…}                     ← hidden, bytes kept
 {"type":"gif-retag","gifId":"g1","tags":["reaction"],"ts":…}  ← folds today,
                                                                  nothing writes it
```

The fold is tolerant by construction, matching `getSession`'s posture: a row
that does not parse is skipped, a control type it does not recognise is ignored,
and a record naming an unknown `gifId` never matches anything. One bad row costs
that row.

`set` is a **string**, not a boolean. Two shelves today; a third costs no schema
change.

### 2. Flat bag: set membership is a field, not a directory

The obvious layout is two directories. It is the wrong one, for a reason that
shows up the moment anyone runs `ls` on the Pi:

```
 (A) TWO DIRECTORIES                     (B) FLAT BAG  ← chosen
     set = the path                          set = a record field

 blobs/gifs/general/                     blobs/
   c8d7e6f5-….gif                          <sha>.gif      ← catalogue gif
   a1f0c2b4-….gif                          <sha>.gif      ← catalogue gif
 blobs/gifs/curated/                       5ca33d97-….gif ← old attachment
   9b2e1a77-….gif                          a1f0c2b4-….png ← old attachment
```

Concretely, (B) buys four things:

- The same bytes can belong to two sets without a second copy on disk.
- Moving a gif between sets is an appended record, not a `rename()`. Nothing
  mutates, which is the whole grain of this codebase.
- `blobs.read()` keeps resolving a blob by id alone, in one directory. Under (A)
  it would have to search directories, and a set-move would silently change
  where a blob referenced by old messages lives.
- Catalogue gifs are not a distinguishable subset of the blobs already there.

What (A) offered was dropping files straight into a set over `scp`. That is a
real need for seeding a crowd-sourced set, and the CLI covers it without a
second source of truth for which set a gif is in: drop files anywhere, run
`npm run gifs import ./drop --set curated`, and the importer hashes, files, and
registers each one.

### 3. Blobs become content-addressed

`blobId` becomes `sha256(bytes)` instead of `crypto.randomUUID()`. Crowd-sourcing
means the same reaction gif arrives repeatedly; hashing makes adding it
idempotent and dedupes the bytes.

This applies to **all** uploads, not just catalogue ones, because the upload
endpoint does not know whether a blob will end up in the catalogue - it has no
thread and no set. One code path is better than a mode flag, and deduping plain
image attachments too is a bonus against the unbounded-growth `ponytail:` note
already in `blobs.js`.

The name is not known until the bytes are hashed, so the write becomes
stream-to-temp then rename:

```
  POST /api/upload
      │  stream bytes ──► blobs/.tmp-<uuid>        hashing as they arrive
      │                   (no allowlisted extension, so read() can never
      │                    resolve a temp file even mid-upload)
      ├─ over 10 MB ────► wait for close, unlink temp, 413
      └─ end ──────────► sha = digest
                         target = blobs/<sha>.<ext>
                         exists?  yes → unlink temp, reuse  (dedupe hit)
                                   no → rename temp → target
```

The rename is a create-time move, not a mutation of history, so it does not
fight the append-only rule. The "wait for `close` before unlink" fix already in
`blobs.write` applies unchanged to the temp file.

Two consequences worth writing down:

- `read()`'s guard is currently `UUID_RE`, which a 64-hex hash fails. It widens
  to accept either form, both hex-and-dashes only, so the traversal property
  ("an id can never contain a slash or `..`") is preserved exactly.
- Identical bytes sent by two people now share one file. Nothing deletes today,
  so this is safe - but a future `prune-archived` CLI **must** check that no
  live reference remains anywhere before unlinking, rather than assuming one
  blob belongs to one send.

### 4. Activation lives on session meta, per thread

`curatedActive` goes on the session's entry in `sessions.json`. Absent or false
means general only.

This is chosen over client state or a global flag because the lifecycle then
comes for free. `createSession` already archives a nickname's previous session
whenever a new one is made, so "a nickname has exactly one live thread" already
holds - which makes "active only for this thread" a property of where the field
lives, with no expiry timer and no cleanup code. Archiving the thread ends it;
"New session" ends it; a fresh nickname starts without it.

It is deliberately **per thread, not global**: activating it for one person does
not touch anyone else's picker. That also falls out of the field's location.

Two behaviours are borrowed rather than invented:

- Reaching the guest: the flag rides the existing `history` payload, the same way
  `adminLastLoginAt` does. No new outbound message type.
- Not being a message: like a reaction, activation does **not** touch
  `lastActivityAt`, `lastAdminMsgAt`, or `lastGuestMsgAt`. It cannot keep a
  stale thread resumable, and it cannot flip the green cover-site icons.

Only the admin may set it. A `curated` message from a guest socket is dropped,
the same way a guest's `m.sessionId` is ignored on `react`.

### 5. Tabs, not a mode

The original framing was a lock button that switched which set the picker read
from. A mode *replaces* the general set, so activating `curated` would take gifs
away. Tabs *add*:

```
   ┌─────────────────────────────────────┐   guest, not active:
   │  [ general ]  [ curated ]      ✕    │     one tab, no seam
   ├─────────────────────────────────────┤
   │  ▢  ▢  ▢  ▢                         │   guest, active:
   │  ▢  ▢  ▢  ▢    lazy-loaded          │     second tab appears
   │  ▢  ▢  ▢  ▢                         │
   ├─────────────────────────────────────┤   admin: both tabs always,
   │  🔍  reserved, not built             │     plus the activate control
   └─────────────────────────────────────┘
```

It also removes a footgun: with a mode, the admin flipping state mid-scroll
changes what the guest's next tap sends. With tabs, the guest's selected tab is
their own, and activation only ever adds one.

A lock icon is additionally wrong because `useCovert.js` already exports
`lock()` and both chat components take `onLock` - it burns the token and drops
you to the job board. A second lock button in the same view, doing the inverse,
would be actively misleading. Nothing in this change is named `lock`.

Mobile shapes the rest: the picker is a sheet above the composer, and its
trigger is dim-but-always-drawn rather than hover-revealed, for the same reason
the reaction `⊕` is (hover never fires on a phone).

### 6. Send by `gifId`, resolved server-side

Sending a catalogue gif is `{ type:'send', gifId }`, not a client-assembled
attachment ref. The server looks up the catalogue, mints the per-send
attachment `id`, and fills `blobId`/`mime`/`size` itself.

This is both smaller on the wire and the only place scoping can be enforced on
write: a `gifId` whose set is `curated` is **refused** in a thread where
`curatedActive` is not set. Read-side scoping alone would leave a modified
client able to send a curated gif into a thread that was never given it.

It leans on the split `chat-multimedia` already made: `blobs.write` returns both
a per-send `id` and a bytes-level `blobId`. One catalogue gif sent five times is
five attachment refs to one file, so archiving one send touches neither the
other sends nor the catalogue.

Note in passing: the existing `send` path appends `m.attachments` from the
client verbatim, so a modified client can already forge an attachment ref. That
is pre-existing and out of scope here; the `gifId` path is specified so as not
to extend it.

### 7. Two independent axes: archive a send, retire a catalogue entry

These are different operations on different files and must not be conflated:

```
   archive a send                        retire a catalogue entry
   ──────────────                        ────────────────────────
   {"type":"attach-archive",             {"type":"gif-retire",
    "attachId":"a1"}                      "gifId":"g1"}
   → in <sessionId>.jsonl                → in gifs.jsonl
   → that one bubble becomes             → gone from the picker
     "removed" for both sides            → every past send still renders
   → catalogue untouched                 → bytes never unlinked
```

Tapping 🗑 on a gif in a thread hides that bubble. It does not withdraw the gif
from circulation. Retiring withdraws it from the picker and leaves history
intact. Both retain bytes, consistent with archived sessions and archived
attachments.

### 8. Tags are reserved, and search will have to respect the set boundary

Every `gif-add` writes `tags: []`, and the fold understands `gif-retag`. Nothing
writes tags. This is the same move that made `chat-multimedia` a zero-migration
change: `attachments: []` had been sitting empty in every message record since
before attachments existed.

The shape search will need, recorded now so the schema does not have to move
later:

- Tags are lowercase free-form strings on the gif record; auto-tag candidates at
  contribution time are the original filename's tokens, the contributor, and the
  timestamp.
- Matching is substring/token over `tags` in memory. At a few hundred gifs this
  needs no index, which is why SQLite stays deferred.
- **Search must be scoped to the sets the caller can see, and must not report
  that matches exist elsewhere.** No "3 more in another set", no total counts.
  Same anti-enumeration reflex as returning `404` for a wrong passcode.

### 9. Full-screen viewing is a CSS overlay, and only that

Attachments render at `max-h-60` today with no way to see them bigger. While
curated is active, tapping a photo or gif opens it full screen. Outside curated
mode nothing changes, not even the cursor.

The constraints are what pick the implementation: stay in the document, do not
touch the URL, do not download, and do not disturb the two auth timers. Only one
of the three obvious approaches clears all four.

| Approach | Verdict |
|---|---|
| CSS overlay from React state | **chosen.** No navigation, no new document, no request (the thumbnail already cached the bytes), and none of `mousemove`/`scroll`/`blur`/`visibilitychange` fires except the opening tap itself |
| New tab on the blob URL | backgrounds the tab, so `visibilitychange` starts `AWAY_MS` and you are locked out in two minutes. Also puts `/api/blob/<id>?token=<token>` in the address bar and browser history |
| Fullscreen API | stays in-page and leaves the URL alone, but fires `resize`/`fullscreenchange` and can shuffle focus depending on the browser, risking a `blur` that starts the away timer mid-watch. Esc also means both "exit fullscreen" and "close the viewer" |

**The viewer renders inside the chat component's tree and is never portaled to
`document.body`.** This is load-bearing, not stylistic. `App.jsx` mounts
`GuestChat`/`AdminInbox` behind `view === 'chat'`, so `lock()` unmounts the
viewer along with the chat for free - no teardown code. A portaled viewer would
survive the lock, and since it sits at `z-50` above the chat's `z-40`, the result
would be a full-screen image left over the job board with no chat behind it.
That is the single worst failure state this app has, and the fix is a placement
rule rather than a cleanup effect.

**The idle timer is not suppressed while the viewer is open.** Opening it is a
tap, so `bump()` fires and the countdown restarts; watching then produces no
events, so a watch longer than `IDLE_MS` trips `lock()` mid-gif. That is
accepted rather than worked around: the alternative leaves an unattended phone
sitting on a full-screen image, and the away/idle timers are what the README
calls the primary deniability control. It is written as a spec scenario
specifically so nobody later adds suppression as a "fix" for the cut-off.

Two smaller consequences:

- The existing 🗑 button is positioned inside the image container, so it needs
  `stopPropagation` or deleting an attachment would also open the viewer behind
  the confirmation. (Note in passing: that button is `opacity-0
  group-hover:opacity-100`, so it never appears on a phone - a pre-existing
  inconsistency with the reasoning behind the always-drawn reaction `⊕`, left
  alone here.)
- An archived attachment renders as the "removed" placeholder and is not
  tappable; there is nothing to show.

This does mean `curatedActive` now drives **two** things: which gifs the picker
offers, and how media renders. The field name still fits, but "curated mode" has
become a presentation mode as well as a set filter, and that is worth saying out
loud rather than letting it accrete silently.

## Risks / trade-offs

- **A picker is the first thing that strains the no-thumbnails non-goal.** A
  chat bubble shows a couple of images; a picker shows forty, each up to 10 MB,
  all served full-size through `/api/blob/`. Mitigated by lazy loading via
  `IntersectionObserver` and paginating the grid, but this is the first genuine
  reason to revisit server-side resizing, and it will get worse as the catalogue
  grows. Flagged, not solved.
- **The catalogue is the first cross-guest channel in the system.** The star
  topology's spokes are blind to each other by careful construction: guests are
  keyed by nickname, `listSessions` is guest-scoped, a guest's `sessionId` comes
  from their token and never the payload. A global crowd-sourced catalogue wires
  them together - guest B browsing `general` sees the gif guest A contributed
  yesterday. Accepted deliberately: it is what "shared library" means, and the
  leak is a gif rather than a message. `curated` being admin-write-only also
  closes the poisoning path without a review queue.
- **`/api/blob/` is token-gated but not set-scoped.** Any valid token can fetch
  any `blobId` it knows, including a curated gif's, in a thread where curated is
  not active. Enforcing set scoping there would mean threading thread context
  into blob serving. Not done, because `curated` is explicitly not a secret -
  but stated plainly rather than left to look enforced.
- **Content addressing changes the upload path for all attachments**, which is
  the one place this change edits existing behaviour instead of adding beside
  it. Contained to `blobs.write`/`read`, covered by the existing blob-guard
  tests plus new dedup tests.
- **A long gif will get cut off mid-watch.** Direct consequence of not
  suppressing the idle timer. Watching for more than `IDLE_MS` closes the
  overlay and discards the token, so a two-minute-plus loop cannot be watched
  through in one sitting. Chosen over the alternative on purpose, and the
  session itself survives (the thread stays resumable for 60 minutes), so the
  cost is retyping the code rather than losing the conversation.
- **Contribution has no floor.** Every gif anyone sends joins `general`
  forever, so the crowd-sourced set will accumulate junk. `retire` is the
  release valve, and it is CLI-only by the same logic that keeps chat restore
  CLI-only. A "recently used" ordering will probably matter before a search box
  does.

## Migration

None. No `gifs.jsonl` folds to an empty catalogue, so the picker opens on an
empty `general` and fills as people send gifs. Sessions without `curatedActive`
read as general-only. Existing UUID-named blobs stay readable because the
widened id guard accepts both forms, and they are simply never referenced by a
catalogue record. Old messages are untouched. The change is additive apart from
the upload path in decision 3.
