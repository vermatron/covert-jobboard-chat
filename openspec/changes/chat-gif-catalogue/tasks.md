# Tasks: chat-gif-catalogue

## 1. Content-addressed blobs (server/blobs.js)
- [x] 1.1 `write` streams to `blobs/.tmp-<uuid>` while hashing with `crypto.createHash('sha256')`; the temp name deliberately carries no allowlisted extension so `read()` can never resolve an in-flight upload
- [x] 1.2 On `end`: `blobId = digest('hex')`, target `blobs/<blobId>.<ext>`; if the target exists unlink the temp and reuse it (dedupe hit), else `rename` temp -> target. Return `{ ...meta, blobId, deduped }`
- [x] 1.3 Keep the 10 MB streaming cap; on overflow wait for the stream to close (existing fast-rejection fix) then unlink the **temp**, leaving no partial and no target
- [x] 1.4 Widen the id guard: accept `/^[0-9a-f]{64}$/` (new) or the existing `UUID_RE` (blobs already on disk); reject everything else before touching the filesystem
- [x] 1.5 Update the `// ponytail:` note - dedup slows growth, and a future `prune-archived` must check that no live reference remains anywhere before unlinking, since one blob can now back many sends

## 2. Gif catalogue (server/gifs.js)
- [x] 2.1 `GifCatalogue(dataDir)` over `gifs.jsonl`; `init()` tolerates a missing file as an empty catalogue; serialize writes through a queue like `FileStore` does
- [x] 2.2 `add({ blobId, set, by, mime, size, now })` appends `{ type:'gif-add', gifId, blobId, set, tags:[], by, ts }`; returns the existing entry without appending if `blobId` is already catalogued
- [x] 2.3 `move(gifId, set, now)` / `retire(gifId, now)` / `retag(gifId, tags, now)` append their control records; nothing ever rewrites a line
- [x] 2.4 `list({ sets })` folds newest-wins per `gifId`, drops retired entries, and returns only the requested sets. Skip unparseable rows, unknown `type`s, and records naming an unknown `gifId` - one bad row costs that row
- [x] 2.5 `get(gifId)` for the send path; returns null for unknown or retired

## 3. Per-thread activation (server/store.js)
- [x] 3.1 `setCuratedActive(sessionId, active)` writes `curatedActive` on the session's meta entry; no-op on unknown or archived sessions
- [x] 3.2 Deliberately do NOT touch `lastActivityAt` / `lastAdminMsgAt` / `lastGuestMsgAt` - comment the reason, same posture as `reactToMessage`
- [x] 3.3 Confirm the lifecycle needs no new code: `createSession` already supersedes a nickname's prior session, so a new thread starts without the flag. Add a test rather than a mechanism

## 4. Server WS + send path (server/index.js)
- [x] 4.1 WS `{ type:'gifs' }` -> reply `{ type:'gifs', general:[...], curated:[...] }`. Guest: sets scoped from the session bound to **their token**, ignoring any `sessionId` in the payload; `curated` omitted entirely unless `curatedActive`. Admin: both sets always
- [x] 4.2 WS `{ type:'curated', sessionId, active }` - **admin sockets only**, drop silently from a guest. Set the flag, then push a fresh `gifs` payload to that thread's guest sockets and ack the admin
- [x] 4.3 WS `send` accepts `gifId`: resolve via `catalogue.get`, refuse if unknown, retired, or `set === 'curated'` while that thread's `curatedActive` is falsy; otherwise build the ref server-side (fresh per-send `id`, `blobId`/`mime`/`size` from the catalogue) and append + broadcast as today
- [x] 4.4 On an upload-and-send that is not already catalogued, append the `gif-add`: guest -> always `general`; admin -> `m.set` if `'curated'`, else `general`
- [x] 4.5 Ride `curatedActive` out on the existing `history` payload alongside `adminLastLoginAt` - no new outbound message type

## 5. Gif picker (secret-keeper-ui/src/covert/gifs.jsx)
- [x] 5.1 `GifPicker({ sets, token, onPick, onClose })` - sheet above the composer, one tab per key present in `sets`, so a single-set payload renders with no visible seam
- [x] 5.2 Thumbnail grid off `/api/blob/<blobId>?token=`, lazy-loaded via `IntersectionObserver` and paginated - a picker pulls tens of full-size gifs where a bubble pulled one
- [x] 5.3 Trigger button dim-but-always-drawn (never hover-revealed), matching the reaction `⊕` reasoning; nothing in this component is named `lock`
- [x] 5.4 Reserve the search input's slot in the layout without rendering a search control

## 6. Guest UI (secret-keeper-ui/src/covert/GuestChat.jsx)
- [x] 6.1 Gif button opens `GifPicker`; request `{ type:'gifs' }` on open, store the reply, re-render on pushed updates
- [x] 6.2 Picking a gif sends `{ type:'send', gifId }` and closes the sheet
- [x] 6.3 Read `curatedActive` off the `history` payload so the curated tab appears and disappears live

## 7. Admin UI (secret-keeper-ui/src/covert/AdminInbox.jsx)
- [x] 7.1 Same picker, both tabs always present
- [x] 7.2 Activate control in the thread header sending `{ type:'curated', sessionId, active }`, reflecting the open thread's current state
- [x] 7.3 `📎` upload while the curated tab is open sends `set:'curated'` so the contribution files there; general otherwise

## 8. Full-screen viewer (secret-keeper-ui/src/covert/attachments.jsx)
- [x] 8.1 `Viewer({ src, alt, onClose })` - a `fixed inset-0 z-50` overlay from React state, reusing the same `/api/blob/...?token=` src the thumbnail already cached. **No `createPortal`, no `requestFullscreen`, no new tab, no `<a download>`** - comment why each is excluded
- [x] 8.2 Render it inside `Attachments` so it lives in the chat component's tree; `App.jsx` gates the chat on `view === 'chat'`, so `lock()` unmounts the viewer for free. Verify by locking with the viewer open - nothing may remain above the cover site
- [x] 8.3 `Attachments` takes a `fullscreen` prop; only when true is the image tappable (and cursor/aria updated). False reproduces today's markup exactly
- [x] 8.4 Archived attachments stay non-tappable; the 🗑 handler calls `stopPropagation` so deleting does not also open the viewer
- [x] 8.5 Close on the ✕ control, Escape, and a backdrop tap
- [x] 8.6 Do NOT add idle-timer suppression, a keep-alive ping, or a periodic `bump()` - a long watch is meant to trip `IDLE_MS`. Comment the omission so it is not "fixed" later
- [x] 8.7 Suppress long-press "Save image" (`-webkit-touch-callout: none` + `contextmenu` handler), commented as a deterrent rather than a control
- [x] 8.8 Pass `fullscreen={curatedActive}` from `GuestChat.jsx` and from `AdminInbox.jsx` (the open thread's flag)

## 9. Gif CLI (server/gif-cli.js, server/package.json)
- [x] 9.1 `npm run gifs list [set]` - print `gifId`, set, size, tags
- [x] 9.2 `npm run gifs import <dir> --set <name>` - hash, store, and register each allowed file; skip and report disallowed types; idempotent on bytes already catalogued
- [x] 9.3 `npm run gifs move <gifId> <set>` and `retire <gifId>`
- [x] 9.4 Print the reconnect reminder, matching the `chats restore` note

## 10. Tests (server/test.js)
- [x] 10.1 Catalogue fold: add -> move -> retire newest-wins; unparseable row, unknown control type, and orphaned `gifId` all skipped without throwing; missing file folds to empty
- [x] 10.2 Dedup: uploading identical bytes twice yields one file and one `gif-add`; two sends of it share a `blobId` but get distinct attachment ids
- [x] 10.3 Curated scoping: guest listing omits curated entirely when inactive; `send` with a curated `gifId` is refused when inactive and accepted when active
- [x] 10.4 Guest cannot set `curatedActive`, and a guest-supplied `sessionId` in a `gifs` request is ignored
- [x] 10.5 Activation lifecycle: survives re-auth into the same thread; absent after `createSession` for the same nickname; absent after archive
- [x] 10.6 Activation is not activity: toggling changes no session clock and no signal bit
- [x] 10.7 Blob id guard accepts sha256 and legacy UUID, rejects a traversal attempt; oversize upload leaves neither temp nor target
- [x] 10.8 Independence of the two axes: `attach-archive` on one send leaves the catalogue entry and other sends intact; `gif-retire` leaves past sends rendering
- [x] 10.9 The viewer has no server surface and this repo has no UI test harness, so it is verified by hand in a real browser, not asserted here. Walk it end to end: open a gif full screen, confirm the URL bar is unchanged and no request fires; leave it untouched past `IDLE_MS` and confirm the lock closes viewer + chat together with nothing left over the job board; confirm no tap affordance exists with curated off

## 11. Docs (README.md)
- [x] 11.1 Add a "Gif catalogue" section: the two sets and that they differ by provenance, **stating plainly that curated is not hidden or access-controlled**
- [x] 11.2 Document per-thread activation and that it holds across the 2-minute away timer but dies with the thread - written against the existing "two clocks" section so it cannot be misread as a third clock
- [x] 11.3 Document the `npm run gifs` CLI and seeding a set by dropping files on the Pi
- [x] 11.4 Document full-screen viewing: curated-mode only, in-page overlay, URL never changes, and that a watch longer than the idle timer still locks you out (with the reason)
- [x] 11.5 Extend the "Not yet" note on clickable links: the viewer is the counter-example, media can now be opened full screen precisely because it never navigates
- [x] 11.6 Update the "Not yet" section: gif catalogue search is now the only gif gap left, and it is local-only rather than blocked on an API key
- [x] 11.7 Note in the attachments section that blobs are content-addressed and deduplicated, and that long-press save is suppressed as a deterrent only
