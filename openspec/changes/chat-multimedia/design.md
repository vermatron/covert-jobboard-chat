# Design: chat-multimedia

## Context

The chat persists messages as append-only JSONL per session, with metadata in
`sessions.json`. Every message record already carries `attachments: []`. The
retention rule is "archive, never delete": `archive()` flips a flag, data stays
on disk, a CLI `restore` un-flips it. Nothing is ever `unlink`ed. Multimedia
must fit that model exactly and stay offline.

## Goals / Non-goals

**Goals**
- Send image/gif attachments in a message.
- Store bytes locally in a non-commit location.
- Delete = archive (tombstone), reversible via CLI, blob bytes never removed.
- Either party can delete any attachment they can see.
- Zero new dependencies; zero external network calls.

**Non-goals**
- GIF catalog search (Tenor/Giphy) - needs an API key + egress, breaks the
  self-contained posture. Deferred; the upload path is a clean base to add it
  later (fetch-then-localize).
- Thumbnails / server-side resizing - browser scales via CSS. YAGNI at LAN
  scale.
- Multiple files per upload request - one file per POST; a message can still
  reference several blobIds.

## Key decisions

### 1. Reference in transcript, bytes in a blob store

A 5 MB gif base64'd into a JSONL line bloats every `getSession` read and every
WS `history` frame. So the record stores a ref, the bytes live beside it:

```
 JSONL record                         server/data/blobs/
 { text, attachments: [{              ┌────────────────────┐
     id, kind:'image',                │ <uuid>.gif          │
     mime, name, size,   ── blobId ─► │ <uuid>.png          │
     blobId }] }                      └────────────────────┘
```

This mirrors the existing split between `sessions.json` (metadata) and
`<id>.jsonl` (content). `server/data/` is already gitignored, so
`server/data/blobs/` needs no new rule.

### 2. Upload over HTTP, not WebSocket

The `ws` layer is framed for small JSON control messages; multi-MB binary does
not belong there. Upload is a separate token-gated HTTP route. To avoid a
multipart parser dependency, the client sends the **raw file body** with the
filename in an `X-Filename` header and the type in `Content-Type`. The server
streams `req` to the blob file, enforcing the size cap as bytes arrive.

```
 client                          server
   │  POST /api/upload
   │  Authorization: Bearer <t>
   │  Content-Type: image/gif
   │  X-Filename: cat.gif
   │  <raw bytes> ───────────────►  guard type + size, stream to blob
   │  ◄── { blobId, meta } ────────  return ref
   │
   │  WS send { text, attachments:[blobId] } ─► append record, broadcast
```

`GET /api/blob/:id` streams bytes back, token-gated (404 without token). The
img tag uses a URL that carries the token as a query param (same mechanism the
WS upgrade already uses: `?token=`), because `<img>` can't send an
Authorization header.

### 3. Delete = append-only tombstone (not in-place edit)

JSONL is append-only; rewriting a line to flip a flag would mutate history and
fight the format. Instead, deleting an attachment appends a tombstone record:

```
 {"id":"m1","from":"guest","text":"look","attachments":[{"id":"a1",...}]}
 {"type":"attach-archive","attachId":"a1","by":"admin","ts":...}
```

`getSession` reads the whole file, collects `attach-archive` (and
`attach-restore`) tombstones, and marks matching attachment refs
`archived: true` before returning - the newest tombstone for an attachId wins.
The client renders an archived attachment as a "removed" placeholder rather
than dropping it, which honestly signals "hidden, restorable" vs "gone". The
blob file is **never** unlinked - identical to how an archived session keeps
its `.jsonl`.

Either side may archive any attachment they can see, so there is no ownership
check. `by` is recorded for the transcript only.

### 4. Restore is CLI-only

Matches the existing `restore <sessionId>`. `restore-attachment <attachId>`
appends an `attach-restore` tombstone; on next load the fold sees the restore
as newest and the attachment reappears. Requires a server restart only if the
running process caches sessions (it reads JSONL fresh per `getSession`, so a
client reconnect is enough - document it anyway to match the session-restore
note).

### 5. Guard at the boundary

- Allowed MIME: `image/png`, `image/jpeg`, `image/gif`, `image/webp`.
- Max size: 10 MB. Enforced streaming (abort + delete partial on overflow) so a
  huge upload can't fill the disk before the check.
- Extension derived from MIME, not the client filename (prevents `..`/path
  tricks); blobId is a server-minted UUID.

## Risks / trade-offs

- **Disk fills up**: blobs accumulate forever (archive never deletes). At LAN /
  friends scale this is fine; a future `prune-archived --older-than` CLI is the
  upgrade path. `ponytail:` note in blobs.js.
- **Token in image URL**: the blob URL carries the auth token as a query param,
  so it can appear in any logs that record full URLs. Acceptable given the
  existing WS `?token=` pattern and the LAN/tunnel deployment; documented.
- **Raw-body upload vs multipart**: raw body means one file per request and no
  extra form fields. That is all we need; multipart + a parser dep is the
  YAGNI-heavy alternative.

## Migration

None. Existing records have `attachments: []` and no tombstones, so the fold is
a no-op on old data. New capability is purely additive.
</content>
