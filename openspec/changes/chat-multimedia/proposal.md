# Change: chat-multimedia

## Why

The chat carries text only. The original brief called for multimedia (the
message record already reserves an empty `attachments: []` for exactly this).
Friends want to send images and gifs. This adds image/gif attachments with the
same "archive, never delete" retention the rest of the app already uses, and
keeps the app fully self-contained: no external services, no API keys, no
egress. A gif is just an image file, so "upload a gif" is covered by file
upload; catalog search (Tenor/Giphy) is explicitly out of scope because it
would require an API key and phone home, breaking the secrecy posture.

## What Changes

- **Upload**: token-gated `POST /api/upload` accepts a single image/gif file
  (raw body + `X-Filename` header, no multipart parser, no new npm dep). Guard:
  `image/png|jpeg|gif|webp`, max 10 MB. Rejected uploads look like 404 (absent)
  or 413 (too large).
- **Storage**: bytes land in `server/data/blobs/<uuid>.<ext>`. `server/data/`
  is already gitignored, so blobs are non-commit for free. The JSONL transcript
  stores only a **reference** (`{id, kind, mime, name, size, blobId}`), never
  the bytes.
- **Serve**: token-gated `GET /api/blob/:id` streams a blob back; 404 without a
  valid token, same anti-enumeration as the chat.
- **Send**: existing WS `send` message gains an optional `attachments` array of
  blobIds; the server resolves them into refs on the appended record and
  broadcasts as today.
- **Delete = archive**: either side (guest or admin) can delete any attachment
  they can see. Delete appends an archive **tombstone** to the append-only
  JSONL; the blob file on disk is never touched. The bubble becomes a "removed"
  placeholder. `getSession` folds tombstones so archived attachments render as
  removed.
- **Restore**: CLI-only, mirroring the existing session restore -
  `npm run chats restore-attachment <attachId>` appends an un-archive tombstone.
- **Tests**: blob type/size guard; tombstone fold in `getSession`.

## Impact

- Affected specs: `chat-messaging` (attachments on messages), new
  `chat-attachments` capability (upload/serve/archive/restore).
- Affected code: `server/blobs.js` (new), `server/store.js` (tombstone fold),
  `server/index.js` (upload/serve routes, WS archive message),
  `server/admin-cli.js` (restore-attachment), `secret-keeper-ui` GuestChat +
  AdminInbox, README, `server/test.js`.
- No new dependencies. No external network calls. No new gitignore rule needed.
</content>
