# Capability: chat-attachments

## ADDED Requirements

### Requirement: Upload an image or gif attachment

Guests and the admin SHALL be able to upload a single image or gif file over a
token-gated HTTP endpoint, storing the bytes locally and receiving a reference.

#### Scenario: Valid image upload
- **WHEN** an authenticated client POSTs a `image/png|jpeg|gif|webp` body of ≤ 10 MB to `/api/upload` with a valid Bearer token
- **THEN** the server writes the bytes to `server/data/blobs/<uuid>.<ext>` and responds `200` with `{ blobId, meta: { id, kind, mime, name, size, blobId } }`

#### Scenario: Missing or invalid token
- **WHEN** a client POSTs to `/api/upload` without a valid token
- **THEN** the server responds `404` (indistinguishable from the feature being absent) and writes nothing

#### Scenario: Disallowed content type
- **WHEN** an authenticated client uploads a `Content-Type` outside `image/png|jpeg|gif|webp`
- **THEN** the server responds `404` and writes nothing

#### Scenario: Oversized upload
- **WHEN** an authenticated upload exceeds 10 MB
- **THEN** the server aborts the stream, deletes any partial blob, and responds `413`

#### Scenario: Blob extension is server-derived
- **WHEN** any file is uploaded
- **THEN** the stored filename uses a server-minted UUID and an extension derived from the MIME type, never the client-supplied filename (no path traversal)

### Requirement: Serve a stored attachment

An authenticated client SHALL be able to fetch a stored blob by id.

#### Scenario: Authenticated fetch
- **WHEN** a client GETs `/api/blob/:id?token=<valid>`
- **THEN** the server streams the blob bytes with the correct `Content-Type`

#### Scenario: Fetch without token
- **WHEN** a client GETs `/api/blob/:id` without a valid token
- **THEN** the server responds `404`

### Requirement: Delete (archive) an attachment

Either party SHALL be able to delete any attachment they can see; deletion
archives it and never removes the bytes from disk.

#### Scenario: Guest or admin archives an attachment
- **WHEN** a connected guest or admin sends WS `{ type:'archive-attachment', attachId }` for an attachment in a session they hold
- **THEN** the server appends an `attach-archive` tombstone to the session JSONL, leaves the blob file on disk untouched, and broadcasts the change to both sides

#### Scenario: Archived attachment renders as removed
- **WHEN** a session containing an archived attachment is loaded
- **THEN** `getSession` marks that attachment `archived: true` and the client shows a "removed" placeholder in place of the image

#### Scenario: Blob bytes retained after archive
- **WHEN** an attachment is archived
- **THEN** the blob file at `server/data/blobs/<uuid>.<ext>` still exists and is byte-identical

### Requirement: Restore an archived attachment (CLI only)

An operator SHALL be able to restore an archived attachment from the command
line; there is no UI affordance for restore.

#### Scenario: Restore via CLI
- **WHEN** an operator runs `npm run chats restore-attachment <attachId>`
- **THEN** the store appends an `attach-restore` tombstone and, on next load, the attachment is no longer marked archived (newest tombstone wins)
</content>
