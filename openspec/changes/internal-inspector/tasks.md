# Tasks: internal-inspector

## 1. Read-only views over the live stores (server/inspector/readonly.js)
- [x] 1.1 `ReadOnlyStore extends FileStore`: override `_serialize` and `_saveMeta` to throw `ReadOnlyViolation`, so every mutation the class has - `append`, `archive`, `unarchive`, `touch`, `createSession`, `markGuestSeen`, `markAdminSeen`, `recordAdminLogin`, `setCuratedActive`, `archiveAttachment`, `restoreAttachment`, `reactToMessage` - fails at the call site
- [x] 1.2 `init()` drops the live store's `mkdir(recursive)` and just reads `sessions.json`; add `reload()` so a separate process can pick up writes the running server makes
- [x] 1.3 `allSessions()` returns the union of `listSessions()` and `listArchived()` rather than peeking at `this.meta`, so the reserved `_admin` key stays filtered by the store's own rule
- [x] 1.4 `ReadOnlyBlobStore extends BlobStore`: `write` throws; `init` never mkdirs; add `list()` to enumerate the bag, resolving each candidate through the inherited `read()` so the id-shape and MIME allowlist guards are the app's own, skipping `.tmp-*` and deduping by blobId
- [x] 1.5 `ReadOnlyGifCatalogue extends GifCatalogue`: `_serialize` throws; add `all()` returning the fold **including retired** entries (`list()` hides them because the picker must never offer one; the inspector wants the opposite)
- [x] 1.6 `openReadOnly(dataDir)` opens all three, or throws `MissingDataDir` naming the path - a directory with no `sessions.json` is the wrong directory, not an empty archive

## 2. Person-first snapshot (server/inspector/snapshot.js)
- [x] 2.1 Read every session's messages once; both the grouping and the image index consume the same map
- [x] 2.2 Group by `guest` - the same lowercased key the store uses - so the inspector's identity rule is exactly the live server's and can never merge two people the app kept apart
- [x] 2.3 Merge each person's messages from **all** sessions into one timeline sorted by `ts`, tagging each with its `sessionId` and `sessionArchived` so the UI can draw a boundary wherever the thread changed; interleaved sessions render interleaved
- [x] 2.4 Per person: nickname (most recent session's casing), session list with per-session message counts and archived/curated flags, message and attachment counts, first/last timestamps
- [x] 2.5 Sessions with zero messages still produce a person - a thread opened and never used is a fact about the archive
- [x] 2.6 Invert the same scan into `blobId -> usages[]`, each usage carrying person, session, archived-thread flag, message id, sender, text, timestamp, and the **folded** `archived` flag of the attachment ref
- [x] 2.7 Drive the image list from the blob bag, not from the messages, so unreferenced bytes surface; attach the catalogue entry (retired included) per blob
- [x] 2.8 Keep `allArchived` (every send deleted) distinct from having no sends at all - never-sent and deleted-everywhere are different states, and collapsing them would mislead the future `prune-archived` decision this is meant to inform
- [x] 2.9 Totals: people, sessions, archived sessions, messages, images, unreferenced images, bytes

## 3. The service (server/inspector/index.js)
- [x] 3.1 Own `http.createServer`; port from `INSPECTOR_PORT`, default 8081; bind `127.0.0.1` unless `INSPECTOR_HOST` is set, so the default is the safe one and opening it is a per-start act
- [x] 3.1a Refuse every caller whose socket address is not private (RFC1918, v4 link-local, v6 unique-local/link-local) with a 403 before routing, read from the socket and never from `X-Forwarded-For`, so a forwarded port or a misaimed tunnel still cannot serve the archive off the LAN. CGNAT (`100.64/10`) is not private here: that reaches Tailscale, which is a different decision
- [x] 3.1b Exit 1 when `INSPECTOR_HOST` is set and the password is the dev default - an open bind behind a password published in this repo is worse than not starting
- [x] 3.1c Print every private URL the process can be reached on when the bind is open, plus the fact that it is unencrypted, so nobody has to go and look up the Pi's IP
- [x] 3.2 Exit 1 with the attempted path on `MissingDataDir`, without creating anything
- [x] 3.3 Login: `POST /login` against `adminPassword()`, compared with `timingSafeEqual` over sha256 digests (equal-length, so it cannot be timed for length), rate-limited with the existing `RateLimiter`
- [x] 3.4 Sessions: in-memory `Map` with a sliding 30-minute expiry, HttpOnly + SameSite=Strict cookie; `/logout` revokes. Nothing about who read what is written to disk
- [x] 3.5 Honest status codes - 401 unauthenticated, 404 genuinely missing - rather than the cover site's 404-as-camouflage, which buys nothing on a loopback port and only hides a mistyped password
- [x] 3.6 `GET /api/snapshot`: people (without message bodies), image index, catalogue, totals. Opening the tool must not ship every conversation into the browser
- [x] 3.7 `GET /api/person?guest=` : that person's merged timeline
- [x] 3.8 `GET /api/blob/:blobId`: bytes via the inherited traversal guard, cookie-authenticated so `<img src>` needs no token in the URL, `immutable` because content-addressed blobs never change under an id
- [x] 3.9 Cache the snapshot against a `name:size:mtimeMs` fingerprint of the data dir and `blobs/`, not a TTL, so a write by the running server appears on the next request without a restart - which `npm run chats restore` cannot manage
- [x] 3.10 No static serving, no SPA fallback, no WebSocket upgrade: this port cannot stand in for the main server
- [x] 3.11 Log a `READ-ONLY VIOLATION` line if a handler ever trips the guard - that is a bug in this tool, not a bad request, and must not be swallowed as a 500
- [x] 3.12 Warn at startup when `ADMIN_PASSWORD` is unset and the dev default is in force

## 4. UI (server/inspector/app.html)
- [x] 4.1 One self-contained file - plain CSS, vanilla JS, no CDN, no webfont, no build step: the app it inspects never phones home, and it must work on a Pi with no `dist/` built
- [x] 4.2 Chats tab: filterable people sidebar, person header with the session list, and the merged timeline with date dividers plus a session-boundary marker at each thread change
- [x] 4.3 Render archived attachments greyed with a "removed" label rather than hiding them, and show reactions per actor
- [x] 4.4 Images tab: thumbnail grid with badges (send count, people, catalogue set, retired, removed everywhere, unreferenced), filters for unreferenced / removed-everywhere / in-catalogue, and a detail drawer listing every usage with person, thread, timestamp, and deletion state
- [x] 4.5 Gifs tab: the whole catalogue including retired entries, with set, contributor, and timestamp
- [x] 4.6 Escape every interpolated value; render a ref with no `blobId` as its name rather than a broken image

## 5. Wiring and docs
- [x] 5.1 `npm run inspect` in `server/package.json`; no new dependency
- [x] 5.2 README section: what it is, how to start it, that it is read-only, loopback-only, and manually started, and that `DATA_DIR` must point at the live data directory

## 6. Tests (server/inspector/inspector.test.js)
- [x] 6.1 Seed a fixture with the app's **writable** stores - two interleaved sessions for one nickname (one archived), an archived attachment, an unreferenced blob, a retired catalogue entry - so the data under test is what the server really produces
- [x] 6.2 Unauthenticated: `/api/snapshot` and `/api/blob` are 401, `/` serves the login form and leaks no data
- [x] 6.3 A failed login sets no session; the right password does
- [x] 6.4 One nickname's two sessions collapse to one person with the right counts; a person whose only thread is archived still appears; the overview ships no message bodies
- [x] 6.5 The merged timeline is ordered by timestamp across both sessions and every message still names its own thread and its archived state
- [x] 6.6 An archived attachment is present and flagged, not hidden
- [x] 6.7 Every blob is listed with provenance; the unreferenced one has no usages and is not `allArchived`; the retired catalogue entry appears
- [x] 6.8 Blob bytes are served with the real MIME; a traversal attempt is refused
- [x] 6.9 It is not a second front door: `/api/auth`, `/ws`, asset paths and unknown paths are all 404
- [x] 6.10 **The load-bearing one**: hash every file in the data directory before and after exercising every endpoint, and assert it is byte-identical - the read-only claim proved by observation rather than by reading the code
- [x] 6.11 A message appended by a separate writable store mid-session shows up without restarting the inspector
- [x] 6.12 Pointed at a directory with no `sessions.json`: exits 1, says `sessions.json`, and creates nothing
- [x] 6.13 Object-level: every write method on all three read-only stores rejects with `ReadOnlyViolation`, and every read still works
- [x] 6.14 The address rules (`server/inspector/net.js`) classify the shapes Node really hands back: v4-mapped v6 (`::ffff:192.168.1.40`), scoped v6 (`fe80::1%eth0`), the RFC1918 edges (`172.15` / `172.16` / `172.31` / `172.32`), and CGNAT as not-private
- [x] 6.15 The default bind announces `127.0.0.1` and no LAN address; an open bind with the dev-default password exits 1; an open bind announces the machine's own LAN URL and still demands a login on it. The LAN request itself is skipped with a diagnostic where the host firewall refuses inbound connections to the test runner (macOS does), and runs for real where it does not
