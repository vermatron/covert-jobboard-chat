# Tasks: chat-reply-copy-and-refresh

## 1. Reply snapshot in the store (server/store.js)

- [x] 1.1 Export `REPLY_EXCERPT_MAX = 140` and add `replySnapshot(sessionId, messageId)`: fold the session, find the message, return `{ id, from, excerpt, media }` with the excerpt whitespace-flattened and cut to the max, `media` true when the quoted record had attachments
- [x] 1.2 Return `null` for a falsy id or a message not in that session - the caller sends anyway, so this is the only place "unresolvable" is decided
- [x] 1.3 `append` writes `replyTo: msg.replyTo ?? null` onto the record; nothing else about the record or the meta bookkeeping changes
- [x] 1.4 Comment that the snapshot is denormalised on purpose (forgery + fold-at-read-time reasons from design.md) and that it reads the whole session file per reply, the same as `reactToMessage`

## 2. Resolve `replyToId` on both send paths (server/index.js)

- [x] 2.1 Admin `send`: resolve `m.replyToId` against `m.sessionId` before appending, pass the snapshot to `append`
- [x] 2.2 Guest `send`: resolve against the sessionId bound to the token, never `m.sessionId` - same rule the `react` branch documents
- [x] 2.3 Keep the gif/attachment resolution exactly as it is so a reply can carry either; note that an unresolvable quote drops the field rather than dropping the message

## 3. Clipboard helper (secret-keeper-ui/src/covert/clipboard.js, new)

- [x] 3.1 `firstUrl(text)` returning the first `http(s)` URL or null, with the regex exported for reuse by the text renderer
- [x] 3.2 `copyText(text)`: try `navigator.clipboard.writeText` only in a secure context, else fall back to an off-screen `<textarea>` + `document.execCommand('copy')`, restoring focus afterwards; return a boolean
- [x] 3.3 Comment why the fallback exists (plain HTTP on the Pi means no secure context) and why it cannot disturb the lock/idle timers

## 4. Shared bubble (secret-keeper-ui/src/covert/MessageBubble.jsx, new)

- [x] 4.1 `MessageBubble({ m, self, token, peerName, highlighted, onReply, onJump, onReact, onDeleteAttachment })` rendering the row, the bubble, and `id={'m-' + m.id}` as the scroll anchor
- [x] 4.2 Quote block when `m.replyTo` is present: accent bar, author label (`You` when the quote is the reader's own, else `peerName` when known, else no label), one-line excerpt or `Photo` when `media` and no excerpt; the whole block is a button calling `onJump(m.replyTo.id)`
- [x] 4.3 Message text rendered with URLs in link styling and no `href`, wrapping long URLs; comment the no-anchor rule so it does not get "fixed"
- [x] 4.4 Action row: timestamp, `ReactionBar`, reply button, and copy button - copy only when the message has text, labelled "copy link" when a URL is present
- [x] 4.5 Highlight state renders as a ring on the bubble; own/other bubbles use the asymmetric corner and the `chat.mine` / `chat.surface` backgrounds

## 5. Shared composer (secret-keeper-ui/src/covert/Composer.jsx, new)

- [x] 5.1 `Composer({ text, setText, onSubmit, onPickFile, onToggleGifs, gifsOpen, placeholder, replyTo, peerName, onCancelReply, inputRef })` with the file input inside it
- [x] 5.2 Fixed-size icon buttons for attach and send (heroicons, accessible labels), `min-w-0 flex-1` text field, tight gaps and padding that hold at 320px, and bottom padding that respects `env(safe-area-inset-bottom)`
- [x] 5.3 Send disabled while the draft is empty or whitespace
- [x] 5.4 Reply preview strip above the input when `replyTo` is set, with a cancel control; preserves the draft on cancel

## 6. Guest chat rewiring (secret-keeper-ui/src/covert/GuestChat.jsx)

- [x] 6.1 Render messages through `MessageBubble`, keeping the unread divider exactly where it is
- [x] 6.2 `replyTo` state + `highlightId` state; `jumpTo(id)` scrolls `#m-<id>` into view and clears the highlight on a timer that is cleaned up on unmount
- [x] 6.3 Send passes `replyToId` and clears the pending reply; attachment and gif sends carry it too
- [x] 6.4 Swap the composer in, focus the input when a reply is chosen, and compact the header buttons so they also fit in portrait

## 7. Admin inbox rewiring (secret-keeper-ui/src/covert/AdminInbox.jsx)

- [x] 7.1 Same bubble/composer/reply/highlight wiring as the guest, passing the thread's nickname as `peerName`
- [x] 7.2 Clear the pending reply in `open()` so it cannot cross threads
- [x] 7.3 Keep the curated toggle, archive, thread list, and the `set` an upload files under unchanged

## 8. Full-screen media everywhere (secret-keeper-ui/src/covert/attachments.jsx)

- [x] 8.1 Drop the `fullscreen` prop: every non-archived attachment is tappable, with the cursor and aria label always applied
- [x] 8.2 Rewrite the gate's comment to record that the viewer is now general, and keep the four-constraint explanation above `Viewer` intact
- [x] 8.3 Remove `fullscreen={curatedActive}` from both call sites, leaving `curatedActive` doing only its picker-tab job

## 9. Palette (secret-keeper-ui/tailwind.config.js + covert/*)

- [x] 9.1 Add the `chat.*` token group; leave `alibaba.*` untouched
- [x] 9.2 Repaint `GuestChat`, `AdminInbox`, `MessageBubble`, `Composer`, `Passcode`, `gifs.jsx`, `reactions.jsx`, `attachments.jsx` onto `chat.*`
- [x] 9.3 Drop the black-tinted-text workaround the orange bubble needed, now that own bubbles are dark
- [x] 9.4 Confirm no `alibaba-*` class remains under `src/covert/` and no `chat-*` class appears outside it

## 10. Tests (server/test.js)

- [x] 10.1 A reply stores the snapshot; excerpt is flattened and bounded at 140
- [x] 10.2 Attachment-only quote gives an empty excerpt with `media: true`
- [x] 10.3 An unknown `replyToId` drops the quote and still appends the message
- [x] 10.4 A guest's `replyToId` from another session resolves to nothing (scoped lookup)
- [x] 10.5 Client-supplied quote fields are ignored in favour of the stored message
- [x] 10.6 A reply with an attachment keeps both the quote and the ref
- [x] 10.7 A reply does not disturb presence, unread signals, or resumability beyond what a normal message does
- [x] 10.8 Records with no `replyTo` still load (backwards compatibility)

## 11. Verify for real

- [x] 11.1 `npm test` in `server/` passes
- [x] 11.2 `npm run build` in `secret-keeper-ui/` succeeds
- [x] 11.3 Drive the built app in a real browser at 320px and 390px portrait: composer fits, send is tappable, reply round-trips with the quote, tapping a quote jumps and flashes, tapping a photo opens the viewer with curated off, copy-link copies
- [x] 11.4 Confirm the cover job board renders exactly as before, signal icons included

## 12. Docs

- [x] 12.1 README: composer/icon send, reply-with-quote, copy/copy-link, media always full screen, and the palette boundary
- [x] 12.2 Correct the README lines that tie the viewer to curated mode and that say links are not clickable "yet" - copy-link is now the answer, and not navigating is the reason
