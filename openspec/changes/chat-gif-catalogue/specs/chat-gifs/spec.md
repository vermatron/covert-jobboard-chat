# Capability: chat-gifs

## ADDED Requirements

### Requirement: Gif catalogue is an append-only log folded newest-wins

The catalogue SHALL be a single append-only JSONL file of control records, folded
on read so the newest record per `gifId` wins, and SHALL tolerate unreadable rows
without failing the fold.

#### Scenario: Catalogue folds to the current state
- **WHEN** `server/data/gifs.jsonl` contains a `gif-add` for `g1` in set `general` followed by a `gif-move` for `g1` to set `curated`
- **THEN** the folded catalogue reports `g1` in set `curated` and no duplicate entry

#### Scenario: Unparseable row is skipped
- **WHEN** the catalogue contains a line that is not valid JSON
- **THEN** that line is skipped and every other gif still resolves

#### Scenario: Unknown control type is ignored
- **WHEN** the catalogue contains a record whose `type` the fold does not recognise
- **THEN** the record is ignored and no gif is affected

#### Scenario: Record naming an unknown gif is inert
- **WHEN** a `gif-move`, `gif-retag`, or `gif-retire` names a `gifId` that was never added
- **THEN** the record matches nothing and the fold completes normally

#### Scenario: Missing catalogue is an empty catalogue
- **WHEN** `server/data/gifs.jsonl` does not exist
- **THEN** the catalogue resolves to zero gifs and the picker opens on an empty `general` set

### Requirement: A sent gif is contributed to a set

Sending a gif that is not already in the catalogue SHALL add it, filed to a set
determined by who sent it and, for the admin, which set they sent it from.

#### Scenario: Guest contributes to general
- **WHEN** a guest uploads and sends a gif that is not in the catalogue
- **THEN** a `gif-add` record is appended with `set: 'general'`, `tags: []`, and `by: 'guest'`

#### Scenario: Admin contributes to the set whose tab is open
- **WHEN** the admin uploads and sends a gif with the `curated` tab open
- **THEN** a `gif-add` record is appended with `set: 'curated'` and `by: 'admin'`

#### Scenario: Admin contribution defaults to general
- **WHEN** the admin uploads and sends a gif with no set specified or with the `general` tab open
- **THEN** the `gif-add` record is appended with `set: 'general'`

#### Scenario: A guest cannot contribute to curated
- **WHEN** a guest sends a gif in a thread where the curated set is active
- **THEN** the `gif-add` record is still `set: 'general'`

#### Scenario: Re-sending an existing gif adds no duplicate
- **WHEN** anyone sends a gif whose bytes are already in the catalogue
- **THEN** no second `gif-add` is appended and the send references the existing catalogue entry

### Requirement: Browse the catalogue, scoped to the sets the caller may see

A connected client SHALL be able to list catalogue gifs, and the response SHALL
contain only the sets that client is entitled to, with the scoping applied
server-side.

#### Scenario: Guest without curated active
- **WHEN** a connected guest requests the catalogue for a thread where `curatedActive` is absent or false
- **THEN** the response contains the `general` set only, and no curated gif metadata is present in the payload at all

#### Scenario: Guest with curated active
- **WHEN** a connected guest requests the catalogue for a thread where `curatedActive` is true
- **THEN** the response contains both the `general` and `curated` sets

#### Scenario: Admin always sees both sets
- **WHEN** the admin requests the catalogue
- **THEN** the response contains both sets regardless of any thread's activation state

#### Scenario: Guest scoping uses the token's session, not the payload
- **WHEN** a guest requests the catalogue and supplies a `sessionId` in the message body
- **THEN** the supplied value is ignored and scoping uses the session bound to the guest's token

#### Scenario: Retired gifs are excluded
- **WHEN** a gif has a `gif-retire` record as its newest record
- **THEN** it is absent from every catalogue listing

### Requirement: Admin activates the curated set for one thread

The admin SHALL be able to turn the curated set on or off for a single thread;
the state SHALL be stored on that thread's session metadata and SHALL apply to
no other thread.

#### Scenario: Admin activates curated
- **WHEN** the admin sends WS `{ type:'curated', sessionId, active:true }`
- **THEN** the server sets `curatedActive: true` on that session's metadata and pushes the updated catalogue to that thread's connected guest sockets

#### Scenario: Activation is per thread
- **WHEN** curated is activated for one session
- **THEN** every other session's `curatedActive` is unchanged

#### Scenario: Guest cannot activate
- **WHEN** a guest socket sends `{ type:'curated', active:true }`
- **THEN** the message is dropped, no metadata changes, and nothing is broadcast

#### Scenario: Activation reaches the guest on reconnect
- **WHEN** a guest connects to a thread where curated is active
- **THEN** the activation state arrives on the existing `history` payload, without a new message type

#### Scenario: Activation survives the guest being locked out and returning
- **WHEN** the guest's overlay closes on the idle or away timer and they re-authenticate into the same thread within the resumable window
- **THEN** curated is still active, because activation is tied to the session and not to the auth lifetime

#### Scenario: Activation ends with the thread
- **WHEN** the thread is archived, or a new session is created for that nickname
- **THEN** the new or remaining state has no `curatedActive`, and the guest sees the `general` set only

### Requirement: Activation is not activity

Activating or deactivating the curated set SHALL NOT be treated as a message or
as presence.

#### Scenario: Activation does not advance the session clocks
- **WHEN** the admin toggles curated for a thread
- **THEN** `lastActivityAt`, `lastAdminMsgAt`, and `lastGuestMsgAt` are unchanged, so a stale thread cannot be kept resumable by toggling

#### Scenario: Activation does not raise the cover-site signals
- **WHEN** the admin toggles curated for a thread
- **THEN** neither the search-icon nor the briefcase signal changes state

### Requirement: Send a catalogue gif by reference

A client SHALL send a catalogue gif by its `gifId`, with the server resolving the
attachment ref, and the server SHALL refuse a curated gif in a thread where
curated is not active.

#### Scenario: Send a general gif
- **WHEN** a client sends WS `{ type:'send', gifId }` for a gif in the `general` set
- **THEN** the server mints a fresh per-send attachment `id`, resolves `blobId`, `mime`, and `size` from the catalogue, appends one message record, and broadcasts it exactly as any attachment message

#### Scenario: Send a curated gif while active
- **WHEN** a client sends `{ type:'send', gifId }` for a curated gif in a thread where `curatedActive` is true
- **THEN** the message is appended and broadcast normally

#### Scenario: Curated gif refused when not active
- **WHEN** a client sends `{ type:'send', gifId }` for a curated gif in a thread where `curatedActive` is absent or false
- **THEN** no record is appended and nothing is broadcast

#### Scenario: Unknown or retired gifId
- **WHEN** a client sends `{ type:'send', gifId }` for a gifId that is not in the catalogue or whose newest record is `gif-retire`
- **THEN** no record is appended and nothing is broadcast

#### Scenario: Attachment ref is server-built
- **WHEN** any catalogue gif is sent
- **THEN** the appended ref's fields come from the catalogue and a server-minted id, never from the client payload

#### Scenario: The same gif sent repeatedly
- **WHEN** one catalogue gif is sent five times
- **THEN** five message records exist, each with a distinct attachment `id`, all sharing one `blobId` and one file on disk

### Requirement: Retire a gif from the catalogue without touching history

An operator SHALL be able to withdraw a gif from the picker; retirement SHALL
leave past sends and the bytes on disk untouched.

#### Scenario: Retire via CLI
- **WHEN** an operator runs `npm run gifs retire <gifId>`
- **THEN** a `gif-retire` record is appended and the gif no longer appears in any listing

#### Scenario: Past sends still render after retirement
- **WHEN** a gif that was sent in earlier messages is retired
- **THEN** those messages still render the image, because retirement is a catalogue record and not an attachment tombstone

#### Scenario: Bytes retained after retirement
- **WHEN** a gif is retired
- **THEN** its blob file still exists and is byte-identical

#### Scenario: Archiving a send does not retire the gif
- **WHEN** either party taps the delete affordance on a gif attachment in a thread
- **THEN** an `attach-archive` tombstone is appended to that session's JSONL, that bubble becomes a "removed" placeholder, and the catalogue entry is unaffected and still appears in the picker

### Requirement: Move and import gifs from the command line

An operator SHALL be able to move a gif between sets and to bulk-import a
directory of gifs into a set; there is no UI affordance for either.

#### Scenario: Move a gif between sets
- **WHEN** an operator runs `npm run gifs move <gifId> curated`
- **THEN** a `gif-move` record is appended and the gif is listed in the `curated` set on next fold

#### Scenario: Import a directory into a set
- **WHEN** an operator runs `npm run gifs import <dir> --set curated`
- **THEN** each allowed file in the directory is hashed, stored in the flat blob directory, and given a `gif-add` record with that set

#### Scenario: Import is idempotent
- **WHEN** an import directory contains a file whose bytes are already in the catalogue
- **THEN** no duplicate blob is written and no second `gif-add` is appended

#### Scenario: Import rejects disallowed types
- **WHEN** an import directory contains a file outside the allowed image types
- **THEN** that file is skipped and reported, and the remaining files still import

#### Scenario: List the catalogue
- **WHEN** an operator runs `npm run gifs list [set]`
- **THEN** the gifs in that set (or all sets) are printed with their `gifId`, set, size, and tags

### Requirement: Tags are reserved for future keyword search

Every catalogue entry SHALL carry a `tags` array, and the fold SHALL understand a
retag record, so that keyword search can be added without a schema change. No
tags are produced and no search exists in this change.

#### Scenario: New entries carry an empty tag array
- **WHEN** any gif is added to the catalogue by any path
- **THEN** its record includes `tags: []`

#### Scenario: Retag folds newest-wins
- **WHEN** the catalogue contains a `gif-retag` record for a gif
- **THEN** the folded entry reports those tags, replacing any earlier tags for that gif

#### Scenario: No search surface is exposed
- **WHEN** a client browses the catalogue
- **THEN** no query, filter, or tag-listing endpoint or message type exists
