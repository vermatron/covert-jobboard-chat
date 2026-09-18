# Capability: chat-messaging

## ADDED Requirements

### Requirement: Reply to a message with a quote

Either party SHALL be able to send a message that quotes one earlier message in
the same thread. The quote SHALL be built by the server from the message it
finds, never taken from the sender's payload, and SHALL be stored on the reply's
own record so the transcript renders it without resolving anything at read time.

#### Scenario: Send a reply
- **WHEN** a client sends WS `{ type:'send', text, replyToId }` naming a message in its own thread
- **THEN** the appended record carries `replyTo: { id, from, excerpt, media }` built from that message, and is broadcast to both sides like any other message

#### Scenario: Quote text comes from the stored message, not the client
- **WHEN** the payload includes quote text, a `from`, or any other quote field alongside `replyToId`
- **THEN** those values are ignored and the snapshot is built from the stored record

#### Scenario: Excerpt is bounded and flattened
- **WHEN** the quoted message's text is longer than 140 characters or contains newlines
- **THEN** the stored `excerpt` is whitespace-flattened and cut to 140 characters

#### Scenario: Quoting an attachment-only message
- **WHEN** the quoted message has no text and at least one attachment
- **THEN** the snapshot carries an empty `excerpt` with `media: true`, and the client renders it as a photo quote rather than an empty quote

#### Scenario: Unknown message id drops the quote but keeps the message
- **WHEN** `replyToId` names a message that does not exist in that thread
- **THEN** the record is appended with no `replyTo` and the message text is delivered normally

#### Scenario: A reply cannot quote another thread
- **WHEN** a guest sends a `replyToId` belonging to a different session
- **THEN** the lookup is scoped to the session bound to that guest's token, finds nothing, and the quote is dropped

#### Scenario: A reply can also carry an attachment or a gif
- **WHEN** a client sends `replyToId` together with `attachments` or a `gifId`
- **THEN** the attachment or gif resolves exactly as it does without a reply, and the record carries both the quote and the attachment ref

#### Scenario: Replies are ordinary messages for every other purpose
- **WHEN** a reply is appended
- **THEN** it advances the same activity and unread markers as a non-reply message, with no additional records written and nothing removed

#### Scenario: Records written before this change
- **WHEN** a transcript containing messages with no `replyTo` field is loaded
- **THEN** those messages render with no quote block and the transcript is otherwise unchanged

### Requirement: Tapping a quote reaches the quoted message

A rendered quote SHALL identify the message it quotes so the client can bring
that message into view.

#### Scenario: Jump to the original
- **WHEN** a party taps the quote block on a reply and the quoted message is present in the loaded transcript
- **THEN** the transcript scrolls that message into view and highlights it briefly, without navigating, changing the URL, or fetching anything

#### Scenario: Quoted message not in view
- **WHEN** the quoted message is not present in the loaded transcript
- **THEN** the tap does nothing and the quote still renders its excerpt

### Requirement: Copy a message or the link inside it

A message that has text SHALL offer a one-tap copy. Where the text contains a
URL, the copy action SHALL copy that URL and SHALL say so. Copying SHALL work on
a page served over plain HTTP, where the asynchronous clipboard API is
unavailable.

#### Scenario: Copy a link
- **WHEN** a party activates copy on a message whose text contains `http://` or `https://`
- **THEN** the first URL in the message is placed on the clipboard and the control confirms the copy

#### Scenario: Copy a plain message
- **WHEN** a party activates copy on a message whose text contains no URL
- **THEN** the whole message text is placed on the clipboard

#### Scenario: No clipboard API available
- **WHEN** the page is not a secure context, so `navigator.clipboard` is absent or rejects
- **THEN** the copy falls back to a detached off-screen element and still succeeds

#### Scenario: Copying disturbs neither timer
- **WHEN** a copy is performed
- **THEN** no `blur` or `visibilitychange` reaches the window, focus returns where it was, and the lock and idle timers are unaffected

#### Scenario: Nothing to copy
- **WHEN** a message has no text (an attachment-only or gif bubble)
- **THEN** no copy control is rendered

### Requirement: URLs in messages are legible but never navigable

A URL inside a message SHALL be visually distinguishable from surrounding text
and SHALL NOT be an activatable link.

#### Scenario: URL styling
- **WHEN** a message's text contains a URL
- **THEN** the URL is rendered with link styling within the bubble

#### Scenario: A URL cannot be followed
- **WHEN** a party taps a URL inside a bubble
- **THEN** nothing navigates, no tab opens, and the chat remains mounted with its token intact
