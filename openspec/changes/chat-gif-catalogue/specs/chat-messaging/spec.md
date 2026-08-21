# Capability: chat-messaging

## MODIFIED Requirements

### Requirement: Messages carry optional attachments

A message SHALL support zero or more attachment references alongside its text,
sent and broadcast through the existing WebSocket flow. An attachment MAY be
supplied either as an uploaded blob reference or as a catalogue `gifId` that the
server resolves.

#### Scenario: Send a message with attachments
- **WHEN** a client sends WS `{ type:'send', text, attachments:[blobId, ...] }`
- **THEN** the server resolves each blobId to a stored ref, appends one record with `attachments` populated, and broadcasts it to the session (and admin) exactly as a text message

#### Scenario: Send text with no attachments
- **WHEN** a client sends WS `{ type:'send', text }` with no `attachments`
- **THEN** the record is appended with `attachments: []` (unchanged from prior behavior)

#### Scenario: Attachment-only message
- **WHEN** a client sends `{ type:'send', text:'', attachments:[blobId] }`
- **THEN** the record is appended with empty text and the attachment ref, and renders as an image bubble with no text

#### Scenario: Send a catalogue gif by reference
- **WHEN** a client sends `{ type:'send', gifId }`
- **THEN** the server resolves the ref from the catalogue, mints the per-send attachment id itself, and appends and broadcasts one record indistinguishable in shape from an uploaded attachment message

#### Scenario: A gif message is an ordinary message for every other purpose
- **WHEN** a catalogue gif is sent
- **THEN** it advances the session activity clock, flips the unread signals, and can be reacted to and archived exactly as any other attachment message
