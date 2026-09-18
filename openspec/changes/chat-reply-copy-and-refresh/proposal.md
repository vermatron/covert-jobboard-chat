# Change: chat-reply-copy-and-refresh

## Why

The chat is used almost entirely from a phone in portrait, and on a 360-390px
screen the composer's text **Send** button is pushed off the right edge - the
primary action of the app is unreachable. Once there, three gaps are worth
closing in the same pass: the palette is still the cover site's job-board orange
(fine as a disguise, wrong for a chat), threads have no way to answer a specific
earlier message, and tapping a photo or gif only opens it full screen while the
curated shelf happens to be on - which reads as a bug, not a feature. Sharing
links is also common here, and there is no way to get one out of a bubble
without selecting text by hand on a touch screen.

## What Changes

- **Composer fits the narrowest phone.** Send becomes a fixed-size icon button;
  attach and gif match it; the text field is the only thing that flexes. One
  shared `Composer` component replaces the two hand-maintained copies in
  `GuestChat` and `AdminInbox` so the layout can't drift apart again.
- **Chat-only palette refresh.** A `chat.*` token set (deep blue-grey surfaces,
  a blue accent, asymmetric bubble corners) replaces `alibaba-*` inside the
  chat, passcode overlay, and gif picker. The cover job board keeps its orange
  and its green signal icons **unchanged** - that is a disguise and a signalling
  channel, not styling.
- **Reply with a quote.** A reply carries a server-built snapshot of what it
  answers (`replyTo: { id, from, excerpt, media }`) on the message record. The
  quote renders above the reply text, and tapping it scrolls to the original and
  flashes it - linking, without a second round trip or a cross-record lookup at
  read time.
- **Media always opens full screen.** The `fullscreen` gate on `Attachments` is
  removed: any non-archived image or gif is tappable in every thread.
  **BREAKING** relative to `chat-attachments` as specced in
  `chat-gif-catalogue`, which tied the viewer to curated mode.
- **Copy / copy link per message.** Any bubble with text gets a copy button. If
  the text contains a URL the button copies that URL ("copy link"); otherwise it
  copies the whole message. URLs are styled as links but are deliberately still
  **not** anchors - navigating away would destroy the chat or blur the window
  and trip the away lock.

## Capabilities

### New Capabilities
- `chat-composer`: the message composer's layout contract - which controls are
  fixed-size, which flexes, and that the send action is reachable at 320px.

### Modified Capabilities
- `chat-messaging`: messages gain an optional `replyTo` quote snapshot, built
  server-side and dropped (never rejected) when it cannot be resolved; bubbles
  gain copy / copy-link.
- `chat-attachments`: the full-screen viewer is reachable from any non-archived
  attachment, no longer gated on curated mode.

## Impact

- Affected specs: `chat-messaging`, `chat-attachments`, new `chat-composer`.
- Affected code: `server/store.js` (`replyTo` on the record, `replySnapshot`),
  `server/index.js` (resolve `replyToId` on both send paths), `server/test.js`,
  `secret-keeper-ui/tailwind.config.js` (`chat.*` tokens), new
  `covert/Composer.jsx`, `covert/MessageBubble.jsx`, `covert/clipboard.js`,
  and edits to `covert/GuestChat.jsx`, `covert/AdminInbox.jsx`,
  `covert/attachments.jsx`, `covert/reactions.jsx`, `covert/gifs.jsx`,
  `covert/Passcode.jsx`, README.
- No new dependencies (icons come from `@heroicons/react`, already used by the
  cover site). No new network calls, no new URL, no change to auth, the
  lock/idle timers, or the cover-site signal bits.
