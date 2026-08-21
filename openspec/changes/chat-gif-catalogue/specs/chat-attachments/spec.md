# Capability: chat-attachments

## ADDED Requirements

### Requirement: View an attachment full screen while curated mode is active

While the curated set is active for a thread, either party SHALL be able to open
any non-archived attachment full screen from within the chat. The viewer SHALL
NOT navigate, alter the URL, download the file, or start either auth timer.
Outside curated mode, attachment rendering SHALL be unchanged.

#### Scenario: Tap opens the viewer in curated mode
- **WHEN** a party taps a non-archived photo or gif in a thread where `curatedActive` is true
- **THEN** a full-screen overlay renders that image above the chat, with a close affordance

#### Scenario: No affordance outside curated mode
- **WHEN** a thread's `curatedActive` is absent or false
- **THEN** attachments render exactly as before with no tap affordance, no cursor change, and no viewer reachable

#### Scenario: Applies to every allowed image type
- **WHEN** the attachment is a `png`, `jpeg`, `gif`, or `webp`
- **THEN** it opens in the viewer identically; the viewer is not gif-specific

#### Scenario: Archived attachments are not viewable
- **WHEN** an attachment has been archived and renders as the "removed" placeholder
- **THEN** it is not tappable and no viewer opens

#### Scenario: The URL never changes
- **WHEN** the viewer opens or closes
- **THEN** the browser URL, history, and document are unchanged - the viewer is an in-tree overlay, not a navigation, a new tab, or the Fullscreen API

#### Scenario: Opening the viewer issues no request and downloads nothing
- **WHEN** the viewer opens for an attachment already rendered in the transcript
- **THEN** no new request is made for the bytes and no download is initiated

#### Scenario: The viewer does not start the away timer
- **WHEN** the viewer opens
- **THEN** no `blur`, `visibilitychange`, or `fullscreenchange` event is triggered, so `AWAY_MS` does not begin

#### Scenario: The idle timer keeps running while the viewer is open
- **WHEN** the viewer is open and the user watches without interacting for longer than `IDLE_MS`
- **THEN** the idle timer fires and locks as it would anywhere else in the chat; the viewer does not suppress, pause, or periodically reset it

#### Scenario: Locking tears the viewer down with the chat
- **WHEN** either auth timer fires, or the user closes the chat, while the viewer is open
- **THEN** the viewer disappears together with the chat overlay and the token is discarded, leaving nothing rendered above the cover site

#### Scenario: Viewer is not portaled outside the chat tree
- **WHEN** the viewer is implemented
- **THEN** it renders within the chat component's own tree rather than portaled to `document.body`, so unmounting the chat unmounts it without explicit teardown

#### Scenario: Closing the viewer
- **WHEN** the user activates the close control, presses Escape, or taps the backdrop
- **THEN** the viewer closes and the chat is visible again, with the session untouched

#### Scenario: Deleting an attachment does not open the viewer
- **WHEN** the user activates the delete affordance on an attachment in curated mode
- **THEN** the delete is sent and the viewer does not open

## MODIFIED Requirements

### Requirement: Upload an image or gif attachment

Guests and the admin SHALL be able to upload a single image or gif file over a
token-gated HTTP endpoint, storing the bytes locally under a **content-addressed**
id and receiving a reference. Uploading bytes already stored SHALL reuse the
existing blob rather than writing a second copy.

#### Scenario: Valid image upload
- **WHEN** an authenticated client POSTs a `image/png|jpeg|gif|webp` body of ≤ 10 MB to `/api/upload` with a valid Bearer token
- **THEN** the server writes the bytes to `server/data/blobs/<sha256>.<ext>` and responds `200` with `{ blobId, meta: { id, kind, mime, name, size, blobId } }`, where `blobId` is the sha256 of the bytes

#### Scenario: Duplicate upload is deduplicated
- **WHEN** an authenticated client uploads bytes whose sha256 already exists on disk
- **THEN** the server writes no second file, discards its temporary file, and responds `200` with the existing `blobId`

#### Scenario: Missing or invalid token
- **WHEN** a client POSTs to `/api/upload` without a valid token
- **THEN** the server responds `404` (indistinguishable from the feature being absent) and writes nothing

#### Scenario: Disallowed content type
- **WHEN** an authenticated client uploads a `Content-Type` outside `image/png|jpeg|gif|webp`
- **THEN** the server responds `404` and writes nothing

#### Scenario: Oversized upload
- **WHEN** an authenticated upload exceeds 10 MB
- **THEN** the server aborts the stream, deletes the temporary file, leaves no blob behind, and responds `413`

#### Scenario: Blob extension is server-derived
- **WHEN** any file is uploaded
- **THEN** the stored filename uses the server-computed content hash and an extension derived from the MIME type, never the client-supplied filename (no path traversal)

#### Scenario: In-flight uploads are not resolvable
- **WHEN** bytes are still streaming to a temporary file
- **THEN** that temporary file carries no allowlisted extension, so `read()` cannot resolve it as a blob

### Requirement: Serve a stored attachment

An authenticated client SHALL be able to fetch a stored blob by id. The id guard
SHALL accept both the content-addressed form and the random-UUID form written by
earlier versions, and SHALL reject anything else.

#### Scenario: Authenticated fetch of a content-addressed blob
- **WHEN** a client GETs `/api/blob/<sha256>?token=<valid>`
- **THEN** the server streams the blob bytes with the correct `Content-Type`

#### Scenario: Authenticated fetch of a pre-existing UUID blob
- **WHEN** a client GETs `/api/blob/<uuid>?token=<valid>` for a blob written before content addressing
- **THEN** the server streams it normally, so no migration of existing blobs is required

#### Scenario: Fetch without token
- **WHEN** a client GETs `/api/blob/:id` without a valid token
- **THEN** the server responds `404`

#### Scenario: Malformed id rejected
- **WHEN** a client GETs `/api/blob/:id` with an id that is neither 64 hex characters nor a UUID
- **THEN** the server responds `404` without touching the filesystem, so an id can never contain a slash or `..`

### Requirement: Delete (archive) an attachment

Either party SHALL be able to delete any attachment they can see; deletion
archives it and never removes the bytes from disk. Because blobs are now shared
by content, archiving one send SHALL NOT affect any other send of the same bytes.

#### Scenario: Guest or admin archives an attachment
- **WHEN** a connected guest or admin sends WS `{ type:'archive-attachment', attachId }` for an attachment in a session they hold
- **THEN** the server appends an `attach-archive` tombstone to the session JSONL, leaves the blob file on disk untouched, and broadcasts the change to both sides

#### Scenario: Archived attachment renders as removed
- **WHEN** a session containing an archived attachment is loaded
- **THEN** `getSession` marks that attachment `archived: true` and the client shows a "removed" placeholder in place of the image

#### Scenario: Blob bytes retained after archive
- **WHEN** an attachment is archived
- **THEN** the blob file still exists and is byte-identical

#### Scenario: Archiving one send of a shared blob leaves the others
- **WHEN** the same bytes were sent more than once (in one thread or across threads) and one of those sends is archived
- **THEN** only that send renders as removed; every other send still renders the image from the shared blob
