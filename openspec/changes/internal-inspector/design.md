# Design: internal-inspector

## Context

The app is built around one rule that shows up in every module: **archive, never
delete**. `store.archive()` hides a thread, `attach-archive` hides an attachment,
`gif-retire` hides a catalogue entry, `createSession` supersedes a nickname's
previous session, and `blobs.js` says outright that nothing there ever unlinks.
Retention is therefore total.

Readback is not. It stopped at `admin-cli.js`: `list` prints archived session
UUIDs, `show <sessionId>` prints their text. No images, no grouping, no way to
see an attachment that was deleted, and no way to ask anything at all about the
blob bag, which has been content-addressed since `chat-gif-catalogue`, so one
file can back many sends across many threads.

There is also a structural mismatch. The app's unit is the **session**, and that
is right for chatting: a nickname has exactly one live thread, and the away timer
plus the 60-minute window are both defined on it. But a person who has talked to
you ten times is ten sessions, nine archived, and nothing anywhere puts them in
one place. Looking back wants a different unit than talking does.

This change adds the reading, and the design question is almost entirely
**where** rather than what.

## Goals / Non-goals

**Goals**
- Every chat, archived included, grouped by person and merged into one timeline
  ordered by timestamp, with session boundaries still visible.
- Every image on disk, with provenance: who sent it, when, in which thread,
  whether that send was deleted, whether it is in the gif catalogue.
- Surface what the app hides: archived attachments, retired gifs, superseded
  sessions, and blobs nothing references.
- Read-only as a property of the code, not a rule the author remembers.
- Zero effect on the running chat whether the inspector is running, idle, or
  crashing.
- No new dependencies, no external calls.

**Non-goals**
- **Writes of any kind.** Not restore, not un-archive, not delete. Restore stays
  in `admin-cli.js`.
- **Access from outside the private network.** No tunnel, no token-in-URL, no
  public bind. `INSPECTOR_HOST` goes as far as the LAN; an SSH forward covers the
  rest.
- **Being always on.** Started by hand, stopped when done.
- **Full-text search across transcripts.** Filters only, until there is enough
  history to need more.
- **Pruning unreferenced blobs.** Surfaced here; unlinking is a separate change.
- **Discoverability from the cover site**, including a hidden trigger.

## Key decisions

### 1. A separate process, not a tab in the admin inbox

The inbox is the obvious home and the wrong one. Three options:

| | Panel in the admin inbox | New routes on the main server | Separate process |
|---|---|---|---|
| Exposed on the public port | yes | yes | **no** |
| Shares the process that owns writes | yes | yes | **no** |
| Survives the 2-min away timer | no | n/a | **yes** |
| Can be off when not in use | no | no | **yes** |
| Cover site gains surface | yes | yes | **no** |
| Needs a UI rebuild to change | yes | no | no |

The away timer alone nearly settles it: the covert overlay is designed to be torn
down on blur, idle, or a hidden tab, because that tear-down **is** the primary
deniability control. Browsing an archive is exactly the activity that involves
opening images in other tabs and reading for a while. Putting a viewer inside
that overlay means either it keeps closing on you or you weaken the control that
makes the app what it is. Neither is acceptable, and a separate window on a
separate port needs neither.

The rest follows: a read-only viewer has no reason to be reachable on the port
exposed to the internet, and no reason to share a process with `append()`.

### 2. Read-only by subclassing the real stores, not by a second reader

The temptation is to write a clean reader that parses the JSONL directly. That
reader would be read-only, and wrong, because the hard part of reading this data
is the **folds**: `getSession` applies `attach-archive` /
`attach-restore` tombstones and `react` records newest-wins, and
`GifCatalogue._fold` applies `gif-move` / `gif-retire`. A second implementation
drifts, and an inspector that disagrees with the app about what a thread contains
is worse than no inspector - you would not know which one was lying.

So the folds are reused and the writes are removed. Each store funnels every
mutation through exactly one place:

| Store | Write chokepoint | Pure reads that must keep working |
|---|---|---|
| `FileStore` | `_serialize`, `_saveMeta` | `getSession`, `listSessions`, `listArchived`, `getMeta`, `isCuratedActive`, `getAdminLastLoginAt` |
| `GifCatalogue` | `_serialize` | `_fold`, `_rows`, `list`, `get` |
| `BlobStore` | `write` | `read` |

`readonly.js` subclasses each and replaces the chokepoint with a throw. This is
better than a policy in three ways: `store.archive()` raises instead of writing,
so a future inspector feature that reaches for it fails loudly at the call site;
the subclass is the thing the HTTP handlers are handed, so there is no "remember
not to call that"; and nothing in `store.js`, `blobs.js`, or `gifs.js` is edited,
so the main flow carries zero risk from this change.

`init()` is overridden throughout for a second reason: the live stores all
`mkdir(recursive)` on startup. Creating a directory is a write, and a missing
data directory means the operator typed the wrong `DATA_DIR` - it should say so
and exit, not fabricate an empty archive that looks plausible.

### 3. The inspector's unit is a person; sessions become boundaries, not containers

Grouping is on `guest`, the lowercased nickname the store already keys sessions
by. Inheriting that key rather than inventing a looser match (trimming,
fuzzy-matching, casing variants) matters: the live server treats "Sam" and "sam"
as the same person because `/api/auth` lowercases, so the inspector grouping
exactly the same way means it can never claim two people are one where the app
would have kept them apart.

Messages from all of a person's sessions merge into one array sorted by `ts`.
Sorting by timestamp rather than concatenating session by session is the whole
request, and it is not merely cosmetic: sessions **can** interleave. The normal
path cannot produce it, because `createSession` archives the previous thread, but
an admin-started thread (`+ New`) alongside a resumed one can. When it happens
the honest rendering is interleaved, so every message keeps its `sessionId` and
the UI emits a boundary marker wherever it changes. Sessions stop being
containers and become annotations on a single stream.

Sessions with zero messages still produce a person. A thread the admin opened and
never used is a fact about the archive.

### 4. The image index is built by inverting the scan

Two directions were available:

- **From messages**: walk every transcript, collect attachment refs. Gives
  provenance, but a blob nothing references is invisible - and those are
  precisely the ones worth finding.
- **From the blob bag**: list `blobs/`, then look up usages.

The second, with the message walk used to build a `blobId -> usages[]` inversion
first. That ordering is what makes orphans first-class, and orphans are the input
the deferred `prune-archived --older-than` CLI needs: `blobs.js` already warns
that "this send was archived" no longer implies "these bytes are unreferenced",
because content addressing means one blob backs many sends. The inspector is
where that question gets answered.

Hence two distinct flags rather than one. `allArchived` is true only when every
send of a blob was deleted; a blob with no sends at all is **not** `allArchived`,
because never-sent and deleted-everywhere are different states and collapsing
them would mislead exactly the future pruning decision this is meant to inform.

`blobs.list()` is added on the subclass rather than to `BlobStore`, because
nothing in the app needs to enumerate the bag - the app only ever resolves an id
it was handed. It reuses `read()` per candidate so the id-shape and MIME
allowlist guards are the app's own, and it skips `.tmp-*` in-flight uploads for
the same reason `read()` cannot resolve them.

### 5. A private network and a password, not either alone

| | Loopback only | Password only | Both |
|---|---|---|---|
| Reachable from the exposed port | no | yes | **no** |
| Readable by another process/user on the box | yes | no | **no** |
| Survives a future `--host` mistake | no | yes | **partly** |

Each alone leaves a real hole, so the default is both: bound to `127.0.0.1`, and
a password on top.

Loopback alone turned out to be too strict to be the only option. The archive
lives on a Pi and the screen you want to read it on is a phone or a laptop on the
same wifi, and an SSH forward does not exist on a phone. So `INSPECTOR_HOST`
opens the bind, with the default unchanged and three compensating controls,
because opening the bind retires the control that was keeping this off the
internet:

- **The caller's address must be private** (RFC1918, v4 link-local, v6
  unique-local or link-local), checked before routing, from the socket rather
  than from `X-Forwarded-For`. This is what survives a mistake made elsewhere: a
  port forwarded on the router, or a tunnel aimed at the wrong number, still
  cannot serve someone off the LAN. CGNAT space (`100.64/10`) is deliberately not
  private here, because that range reaches Tailscale and "my VPN can see it" is a
  different decision than "my house can see it".
- **The dev-default password is refused, not warned about.** An open bind with
  `ADMIN_PASSWORD` unset would put every conversation ever held on the wifi
  behind a password published in this repo, so that combination exits 1.
- **Opening it is per-start.** The variable has to be on the command line that
  starts the process; there is no config file and nothing persists it.

What this does not buy is confidentiality on the wire. It is plain HTTP, so an
open bind means anyone who can read the wifi can read the archive as it is
browsed. That is the same posture the chat has on the LAN, the SSH forward is
still there for when it matters, and the README says so rather than implying the
LAN is safe.

The password reuses `ADMIN_PASSWORD` rather than adding a third secret: same
person, same trust level, one thing to set. Comparison is `timingSafeEqual` over
sha256 digests so it cannot be timed for length, and the existing `RateLimiter`
caps attempts.

Sessions are an in-memory `Map` with a sliding 30-minute expiry, matching
`TokenStore`'s posture: stopping the process logs you out, and nothing about who
read what is written to disk. Expiry is added because an inspector tab left open
for a week is a different risk than a chat tab, which the away timer closes.

### 6. Honest status codes here, unlike the cover site

The main server answers a wrong passcode, a missing token, and a bad MIME type
all with 404, so a probe cannot distinguish "auth failed" from "no such feature".
That is camouflage and it earns its keep on a port exposed to the internet.

It earns nothing here. This port is loopback-only, so the only person who can
reach it already knows it exists - they started it. Copying the pattern would buy
no deniability and would make a mistyped password indistinguishable from a bug.
So: 401 unauthenticated, 404 genuinely missing, and a stated reason.

### 7. Snapshot cached on a directory fingerprint, not a timer

The live server caches `sessions.json` in memory and only re-reads it on restart,
which is why `npm run chats restore` ends with "restart the server". A separate
reader process watching a directory that another process is actively writing
cannot adopt that: a message arriving while you browse must appear.

A TTL would be arbitrary - too short and it rescans constantly, too long and it
lies. Instead the snapshot key is a fingerprint of `name:size:mtimeMs` over the
data directory and `blobs/`. One `readdir` plus a `stat` per file, cheap at this
scale, and correct by construction: any write the app makes changes the
fingerprint, so the next request rebuilds, and an idle directory costs nothing.
`store.reload()` re-reads `sessions.json` as part of the rebuild.

The message bodies are deliberately **not** in `/api/snapshot`. Opening the tool
should not ship every conversation into the browser; timelines are fetched per
person from the same cached snapshot.

### 8. One HTML file, no build step

The UI is `app.html` served verbatim: plain CSS, vanilla JS, no CDN, no webfont,
no framework. Three reasons, in order of weight.

The app it inspects deliberately never phones home - that is why Tenor/Giphy
search was ruled out in `chat-gif-catalogue`. A tool for reading its archive
pulling a stylesheet from a CDN would be the one thing in the system that leaks,
and it would leak at exactly the moment someone is reading private messages.

Second, it must not depend on `secret-keeper-ui`. The inspector has to work on a
Pi with no `dist/` built and no `npm install` run, because the moment you need it
is the moment something is wrong.

Third, coupling. A React page would put inspector concerns in the same build as
the cover site and the covert overlay, and "internal tool, no shared build" is
the cheapest way to guarantee a change here cannot break a chat.

## Risks / Trade-offs

- **It concentrates everything in one view.** That is the point, and it is also
  the risk: one password now opens every conversation ever held, including ones
  both parties believe are deleted. Mitigated by loopback-only, by being off
  unless started, and by in-memory sessions - but the honest statement is that
  this tool makes the retention that was always there *visible*, and visible
  retention is a different thing to hold than a directory of JSONL.
- **Full rescan per change.** The snapshot reads every transcript whenever the
  fingerprint moves. Fine for a private 1:1 chat; it would need incremental
  folding or an index at a scale this app will not reach.
- **Fingerprint granularity.** Two writes inside the same millisecond that leave
  file size unchanged would not move `mtimeMs`. Appending a JSONL line always
  changes size, so in practice this cannot bite; noted rather than engineered
  around.
- **No thumbnails.** Inherited from `chat-multimedia` and strained harder here: a
  gallery loads full-size bytes behind `loading="lazy"`. Acceptable on loopback.
- **Read-only is enforced at the store boundary, not the filesystem.** A future
  contributor could import `FileStore` directly instead of the subclass and write.
  The test that hashes the directory before and after is what would catch that,
  which is why it exists.

## Migration

None. No schema, record type, spec, or byte on disk changes; no existing module
is edited. Delete `server/inspector/` and the one `package.json` script and the
app is exactly as it was.
