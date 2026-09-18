# Change: footer-signal-lamps

## Why

There is no way to say "I'm thinking about you" that costs less than a
conversation.

Everything the app does today is gated on the passcode. To leave any trace at
all you triple-click the footer dot, work out the day's code from the date,
type a nickname, and land in a chat - and then the 2-minute away timer throws
you out of it. That is the right amount of friction for talking. It is far too
much for the smallest signal there is, which is why nothing currently carries
it: a green search icon means *there is mail waiting*, which is derived from
messages nobody has sent yet.

So the cheapest gesture in the app is still a whole conversation, and the two
cover-site signals can only ever report on conversations that already happened.
There is no way to reach over and be noticed without writing something.

## What Changes

Two small lamps in the footer's last row - one at each edge, blue on the left
and pink on the right. Tap one and it lights up for both people. Tap it again
and it goes out. That is the whole feature.

- **Unauthenticated, by design.** No passcode, no nickname, no token. Anyone
  looking at the job board can flip either lamp, and either person can turn off
  a lamp the other one lit. The lamps are for the moment *before* you would
  bother with a passcode; putting a passcode in front of that would make it a
  chat, and there is already a chat.
- **Shared state, not per-visitor.** One lamp, one bit, the same for everyone -
  the same property the existing `x-a` / `x-b` signals have, for the same
  reason: nobody is authenticated at page load, so the server could not
  personalise it even if that were wanted.
- **Recorded server-side, in two files.** `lamps.json` holds current state;
  `lamps.jsonl` is an append-only log of every transition. Same split as
  `sessions.json` alongside the per-session transcripts.
- **The log records `{ lamp, on, ts }` and nothing else.** No IP, no user
  agent, no fingerprint. Writing down who tapped would quietly undo the thing
  that makes the gesture cheap.
- **Reaches the page the way the existing signals do.** Two more opaque meta
  tags (`x-c`, `x-d`) injected into `index.html` at serve time, so a loaded
  cover site has already been told both bits and makes **no request on load**.
- **One request on tap, one when a backgrounded tab wakes.** This revises the
  "no repeated polling" line in `chat-continuity-and-signals` - see design.md,
  "Why this gets a refresh when the icons did not". There is still no timer and
  no poll: a page nobody is looking at asks for nothing.
- **A 44px tap target around a 10px dot**, because this is mostly going to be
  tapped with a thumb.
- **Read it back from the CLI**: `npm run lamps` for current state,
  `npm run lamps log` for the history. Same posture as `npm run chats` -
  the record is readable without a UI for it.

## Impact

- New code: `server/lamps.js` (store), `server/lamp-cli.js` (read the record),
  `secret-keeper-ui/src/components/Lamps.jsx` (the row and both dots),
  `secret-keeper-ui/src/components/signals.js` (the meta-tag reader, lifted out
  of `Layout.jsx` now that two callers want it).
- Changed: `server/index.js` (`GET`/`POST /api/prefs`, two more injected tags),
  `secret-keeper-ui/src/components/Layout.jsx` (footer's last row),
  `tailwind.config.js` (the `glow` keyframes), `server/test.js`, `README.md`.
- No new dependencies. No change to the chat, the passcode, the away timer, the
  token model, or the two existing signals.
- **New attack surface, stated plainly**: one endpoint that answers an
  anonymous request. Rate-limited to 30/minute per client; an unknown key 404s
  like everything else. See design.md, "What the lamps give up".

## Non-goals

- **Knowing who tapped.** Not stored, not inferred, not displayed. Two people
  use this; if a lamp is lit and it wasn't you, it was them.
- **More than two lamps, or colours that mean something configurable.** Two
  lamps, two fixed colours, one bit each. A third would need a name, and a name
  is the thing this feature is built to avoid.
- **Live push.** No WebSocket. The chat's socket is token-gated and the lamps
  are not authenticated, so they could not share it without opening the socket
  to anonymous clients - which is the one thing the whole design protects.
- **Polling on a timer.** A job board that phones home every 20 seconds is a
  *behaviour*, and behaviours get noticed. Waking with the tab is not.
- **A notification, a badge, or a sound.** A lamp is something you notice when
  you happen to look. That is the entire emotional register of the feature.
