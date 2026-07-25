# Tasks: chat-multimedia

## 1. Blob store (server/blobs.js)
- [x] 1.1 `BlobStore(dataDir)` with `blobs/` subdir under DATA_DIR; `init()` mkdirs it
- [x] 1.2 `write(stream, { mime, name })` -> streams to `<uuid>.<ext>`, ext from MIME allowlist, returns `{ id, kind:'image', mime, name, size, blobId }`; rejects disallowed MIME
- [x] 1.3 Enforce 10 MB cap while streaming; on overflow abort, unlink partial, throw a size error
- [x] 1.4 `read(blobId)` -> `{ stream, mime, size }`; resolves ext from an on-disk lookup, guards against path traversal (blobId must be a UUID)
- [x] 1.5 `// ponytail:` note - archived blobs are never pruned; add `prune-archived` CLI when disk matters

## 2. Store tombstones (server/store.js)
- [x] 2.1 `archiveAttachment(sessionId, attachId, by, now)` appends `{ type:'attach-archive', attachId, by, ts }`
- [x] 2.2 `restoreAttachment(sessionId, attachId, now)` appends `{ type:'attach-restore', attachId, ts }`
- [x] 2.3 `getSession` folds tombstones: collect newest tombstone per attachId, mark matching refs `archived` true/false; filter tombstone lines out of the returned message list
- [x] 2.4 Helper to find which session holds an attachId (for the CLI, which only knows the attachId)

## 3. Server routes + WS (server/index.js)
- [x] 3.1 `POST /api/upload` - token-gated (404 without token), read `Content-Type` + `X-Filename`, hand `req` to `blobs.write`; return `{ blobId, meta }`; 413 on oversize, 404 on bad type
- [x] 3.2 `GET /api/blob/:id` - token from `?token=`, 404 without valid token, stream via `blobs.read` with correct `Content-Type`
- [x] 3.3 WS `send`: accept optional `attachments:[blobId]`, resolve to refs, append with them
- [x] 3.4 WS `{ type:'archive-attachment', attachId }` from guest OR admin -> `store.archiveAttachment`, then broadcast fresh history to both sides so the placeholder shows

## 4. Guest UI (secret-keeper-ui/src/covert/GuestChat.jsx)
- [x] 4.1 Attach button (paperclip) -> hidden file input (accept image/*); on pick, POST to `/api/upload`, then WS `send` with the returned blobId
- [x] 4.2 Render image bubbles: `<img src="/api/blob/:id?token=...">` with `max-h` scaling; text + image can coexist
- [x] 4.3 Archived attachment -> "removed" placeholder; a delete (🗑) affordance on non-archived attachments sends `archive-attachment`

## 5. Admin UI (secret-keeper-ui/src/covert/AdminInbox.jsx)
- [x] 5.1 Same attach button + upload flow in the reply pane
- [x] 5.2 Same image-bubble render, "removed" placeholder, and delete affordance (admin can delete any)

## 6. Restore CLI (server/admin-cli.js)
- [x] 6.1 `restore-attachment <attachId>` - locate the session, call `restoreAttachment`, print the restart/reconnect reminder

## 7. Tests (server/test.js)
- [x] 7.1 Blob guard: disallowed MIME rejected; oversize aborts + leaves no partial
- [x] 7.2 Tombstone fold: archive then getSession marks ref archived; restore then getSession un-marks it (newest wins); blob file still present after archive

## 8. Docs (README.md)
- [x] 8.1 Document upload (types + 10 MB cap), that gifs are file-upload (no catalog search, offline by design), delete=archive, and `restore-attachment` CLI
</content>
