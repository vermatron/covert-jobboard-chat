## Context

The chat lives behind the cover job board (see `covert-jobboard-chat` and the
three changes after it). It is used overwhelmingly from a phone, in portrait,
over plain HTTP on a Raspberry Pi on someone's home network. That last detail
matters more than it looks: **there is no secure context**, so
`navigator.clipboard` is unavailable in most browsers, and any copy feature has
to work without it.

The composer today is two hand-maintained copies of the same flex row - one in
`GuestChat.jsx`, one in `AdminInbox.jsx`. Both end in a text **Send** button
with `px-5`. At 360px, the two icon buttons plus their padding plus the flexing
input plus a ~70px text button exceed the row, and Send is clipped off the right
edge. The bubble markup is duplicated between the two files the same way, which
is where a reply quote, a copy button, and a scroll anchor would each have to be
written twice.

Two existing constraints shape everything below, and neither is negotiable:

- **Nothing may navigate.** `useCovert.js` locks the chat on `blur`,
  `visibilitychange`, and idle. A new tab, an `<a href>`, or the Fullscreen API
  each either destroys the SPA or trips a timer. This is already documented at
  length above `Viewer` in `attachments.jsx`.
- **The cover site is not styling.** Its orange is a disguise and its green
  briefcase/search icons are the signal channel. A "modern palette" stops at
  the chat's edge.

## Goals / Non-Goals

**Goals:**

- Send reachable and comfortably tappable at 320px, with one composer
  implementation shared by both chats.
- A chat surface that reads like a 2026 messaging app rather than a job board.
- Reply to a specific message, with the quote visible on the reply and a tap on
  the quote taking you to the original.
- Any photo or gif opens full screen, in any thread.
- Get a link (or a whole message) onto the clipboard in one tap, over plain
  HTTP.

**Non-Goals:**

- Restyling the cover job board, the passcode trigger, or the signal icons.
- Threaded conversations, reply counts, or a reply-to-a-reply tree. A reply
  carries one quote of one message; that is the whole model.
- Editing or deleting messages, read receipts, typing indicators.
- Clickable links. Copying a URL is the feature; opening it is the thing we
  cannot do.
- A UI test harness. This repo has none, and this change does not add one; the
  server-side reply resolution is unit-tested, the layout is verified in a real
  browser at phone width.

## Decisions

### Reply carries a server-built snapshot, not a bare id

The record gains `replyTo: { id, from, excerpt, media }`, written by the server
from the message actually found in that session. The client sends only
`{ type:'send', text, replyToId }`.

Alternatives:

| Option | Why not |
| --- | --- |
| Bare `replyToId`, resolve at render | The client already holds the full transcript, so it would mostly work - until it doesn't: `getSession` folds tombstones, so a quoted image-only message can fold to something with nothing left to quote, and the admin's pane renders one thread at a time while `message` events arrive for all of them. A quote that renders blank is worse than no quote. |
| Client sends the quote text | Trivially forgeable - a modified client could put words in the other person's mouth inside a bubble that looks like a system-rendered quote. `resolveGifRef` already set the precedent: the client names a thing, the server builds the ref. |
| Store the whole quoted record | Duplicates attachments and reactions into every reply, and the copy would then disagree with the original as reactions change. |

`id` is kept in the snapshot precisely so linking is possible: the client
scrolls to `#m-<id>` and flashes it. The user asked for the quote first and the
link "if possible" - it costs one field.

Snapshot resolution is scoped to **one session**: the guest path uses the
sessionId bound to the token, the admin path uses `m.sessionId`. A reply can
therefore never quote a message from another thread, by construction rather than
by a check - the same shape as `react`.

### An unresolvable `replyToId` drops the quote and still sends the message

`replySnapshot` returns `null` for an unknown id and the send proceeds with
`replyTo: null`. Refusing the send would be the stricter read, but this app's
standing posture is that communication wins (`getSession` skips a corrupt line
rather than losing the transcript). Losing someone's typed message because the
thread they were replying in was archived underneath them is the worse failure.

### Excerpt is bounded and whitespace-flattened at write time

Newlines collapse to spaces and the text is cut to 140 characters, with
`media: true` when the quoted message had attachments. Bounding it at write
time, in the store, means the record itself can never carry a wall of text into
every future read of the transcript, and the UI needs no defensive truncation
beyond a `truncate` class. An empty excerpt with `media: true` renders as
"Photo", which is what a quoted image-only bubble should say.

### Shared `MessageBubble` and `Composer` components

Both features and the layout fix land in markup that exists twice. Extracting
the bubble and the composer into `covert/` - beside `attachments.jsx`,
`reactions.jsx`, and `gifs.jsx`, which are already shared this way - means the
quote, the copy button, the scroll anchor, and the icon send button are each
written once. The two chats keep everything that genuinely differs: the guest's
unread divider and "new session", the admin's thread list, curated toggle,
archive, and the `set` an upload files under.

### Copy falls back to `execCommand`, and only offers what is copyable

`copyText` tries `navigator.clipboard.writeText` when the page is a secure
context and falls back to a detached off-screen `<textarea>` +
`document.execCommand('copy')`. Deprecated, and it is the only thing that works
on `http://192.168.x.x`. The textarea is appended and removed synchronously and
focus is restored afterwards, so nothing blurs the window and no timer moves.

The button appears only on bubbles that have text. If the text contains a URL,
the first URL is what gets copied and the label says so ("copy link", the user's
actual ask); otherwise the whole message is copied.

URLs inside a bubble get link styling (accent colour, underline) and no `href`.
A bare underlined URL that can be copied but not followed is a small
disappointment; an `<a>` that navigates the SPA away, or one with
`target="_blank"` that backgrounds the tab and starts `AWAY_MS`, is a broken
app. Comment it where someone would otherwise "fix" it.

### Full screen everywhere: delete the gate, keep the viewer

The viewer itself was built with the four constraints already reasoned through
(in-tree overlay, no URL change, no download, no timer interference) and does
not change at all. Only the `fullscreen` prop gating whether an image is
tappable is removed. Tying a general-purpose viewer to the curated shelf made
"can I tap this photo?" depend on a switch the guest cannot see - the proposal
calls this a bug rather than a feature, and the previous spec is superseded.
`curatedActive` keeps its other job (the extra picker tab) untouched.

### Palette as `chat.*` tokens, not a repaint of `alibaba.*`

New token group in `tailwind.config.js`: `bg`, `panel`, `surface`, `raised`,
`line`, `mine`, `accent`, `accentHi`, `text`, `muted`. Editing the `alibaba.*`
values would have repainted the cover site, which must not move. A separate
group also makes the boundary reviewable: any `alibaba-*` class left inside
`covert/` is a mistake, and any `chat-*` class outside it is too.

Accent is blue, not the green the WhatsApp-style palette suggests. Green already
means something specific in this app - it is the signalling colour on the cover
site - and a green send button would be the only place the two vocabularies
overlap. Own bubbles use a deeper blue than the accent so white text and a
white-tinted timestamp both clear 4.5:1 on it; the previous orange bubble needed
black-tinted text to manage that at all, and that workaround goes away.

## Risks / Trade-offs

- **The bubble/composer extraction touches every message rendered, for a
  feature that is mostly additive.** → The extraction is mechanical, both
  call sites are in this change, and the server-side half is covered by tests.
  The alternative is the same markup diverging in two files, which is what
  produced the clipped Send button.
- **`document.execCommand('copy')` is deprecated and can be removed by a
  browser.** → It is a fallback, not the primary path; `navigator.clipboard` is
  tried first and becomes the only path the day this is served over TLS. Copy
  failing silently costs one tap, nothing else.
- **`replySnapshot` reads and folds the whole session file per reply.** →
  `reactToMessage` already does exactly this, threads are small, and the write
  queue serializes it. Note it rather than optimise it.
- **Old records have no `replyTo`.** → Absent reads as `undefined`, the quote
  block renders nothing, and the transcript is untouched. Append-only, so there
  is nothing to migrate.
- **Every photo being tappable means a mistapped bubble can fill the screen.**
  → The backdrop, the close control, and Escape all close it, and the idle timer
  still runs underneath - the documented behaviour of the viewer is unchanged.
- **Dropping an unresolvable quote sends a reply that looks unaddressed.** →
  Rare (it needs the original to be gone), and the message text still arrives.
  Spec'd explicitly so it isn't mistaken for a bug later.
