# Change: chat-continuity-and-signals

## Why

The app works, but four gaps hurt daily use:

1. **Guests silently lose their thread.** A guest re-authenticating with the
   same nickname sometimes lands in a brand-new session instead of resuming.
   Root cause confirmed by running `store.js` directly: `lastActivityAt` is
   bumped **only** by `append`, so it measures "time since someone typed", not
   "time since anyone was here". The 2-minute away timer forces ~20-30
   re-auths per hour, each re-rolling against a 60-minute window anchored to
   the last typed message. During a quiet stretch the thread ages out even
   though the guest has been present the whole time. Worse, the superseded
   session is **not** archived, so the admin inbox shows two live rows for the
   same nickname and replies land in the one the guest can no longer see.

2. **No sense of whether the other side is around.** Neither party can tell if
   the other has been near the app recently, so messages go out with no idea
   whether they will be read in minutes or days.

3. **Nothing tells you there is mail waiting.** The cover site is a static
   bundle that makes zero network calls, so a guest must enter the passcode to
   discover whether anything is waiting. Same for the admin.

4. **Messages carry no visible time, and reactions do not exist.** The record
   has always stored `ts`; the guest UI never renders it. Acknowledging a
   message requires typing a reply.

## What Changes

Shipped as **four independently deployable parts**, ordered low-risk to
high-risk. Each part leaves the app fully working.

### Part 1 - Read-only UI (no server change, no protocol change)

- **Message timestamps**: render each message's existing `ts` via
  `toLocaleTimeString()`. Epoch millis are timezone-free, so every viewer sees
  their own local time with zero timezone code. `AdminInbox` already has an
  `fmt()` helper; the guest UI gets the same treatment.
- **Admin-side last-seen**: the thread list already renders a bare
  `fmt(s.lastActivityAt)` with no label. Keep it unlabelled (covert: a bare
  time reads as UI furniture, not a presence report).
- **Comment rot**: `useCovert.js` claims a "60s grace timer" while the constant
  is 2 minutes. Fix the comment.

### Part 2 - Session continuity (server logic only)

- **Track presence, not just typing.** Add `touch(sessionId, now)` to the store,
  called on guest auth and on WebSocket connect. This makes `lastActivityAt`
  mean "someone was here", which is what `_resumable` always intended.
- **Do not touch `guestSeenAt`.** Advancing it on connect is correct - the guest
  really did see those messages - and the unread divider depends on it.
  Presence tracking fixes resumability without disturbing the divider.
- **No silent split.** When a guest genuinely starts a new session (explicit
  "New session", or nothing resumable was found), archive the superseded
  session for that nickname so the admin inbox never shows two live rows for
  one person.
- **Honest resume flag.** `/api/auth` hardcodes `resumed: true` even when it
  just created a fresh session. Return the real value.
- **Un-rot the test.** `test.js` asserts the 2-day unread fallback keeps a
  thread resumable, but never calls `markGuestSeen`, so it passes against a
  code path production never executes. Add the reconnect the real flow performs.
- **The 2-minute away timer is a hard constraint and is not modified.** It is
  the deniability control the whole design rests on. The fix is entirely
  server-side; frequent re-auth stays, it just stops being lossy.

### Part 3 - Presence timestamp + unread signals

- **Guest-side last-seen**: record `adminLastLoginAt` when the admin
  authenticates and show it in the guest chat header as a bare local time,
  rounded to the nearest 15 minutes. No name, no label, no "online/offline"
  wording - just a timestamp, which is both more covert and less code than
  precise presence. Stored **outside** the `sessionId -> meta` map:
  `listSessions()` filters on `!m.archived`, so a pseudo-session key would pass
  the filter and render a blank-nickname ghost row in the admin's own inbox.
- **Unread signals, injected at serve time, zero requests.** The server already
  reads `index.html` fresh on every request. It injects two booleans as meta
  tags rather than exposing a pollable endpoint. This is strictly more covert
  than a fetch: a colored icon is not evidence of anything, but a job board
  making an XHR to `/api/hint` is a *behavior*, and behaviors get noticed.
  - **Search icon green** when the designated guest's thread has admin messages
    newer than that guest last saw.
  - **Briefcase green** when any thread has messages the admin has not opened.
    Requires a new `adminSeenAt`, set when the admin opens a thread - nothing
    currently tracks admin-side read state.
  - Both icons stay **inert**: no click handler, no navigation change, no
    tooltip. The search icon already has no `onClick`. The briefcase sits
    inside the logo link and keeps navigating home exactly as today.
  - The designated nickname is a **server-side constant**. It is never sent to
    the browser, and both bits are identical for every visitor, so the markup
    cannot be used to enumerate who the app is watching for.
  - `index.html` must be served `no-store`, and injection must cover both the
    normal path and the SPA fallback.

### Part 4 - Reactions

- Six fixed emoji, appended as tombstone-style control records that
  `getSession` folds into the message it reacts to - reusing the exact pattern
  attachment archive/restore already proves. Newest reaction per (message,
  actor) wins; toggling the same emoji removes it. Append-only, so no message
  is ever rewritten.

## Impact

- Affected specs: `chat-sessions` (new - resumability and presence),
  `chat-presence` (new - last-seen and unread signals), `chat-messaging`
  (timestamps, reactions), `covert-access` (new - serve-time injection
  constraints).
- Affected code: `server/store.js` (touch, supersede-archive, `adminSeenAt`,
  reaction fold), `server/index.js` (touch on auth/connect, honest `resumed`,
  HTML injection, `no-store`), `server/auth.js` (record admin login),
  `server/test.js` (un-rot the fallback test, cover presence and injection),
  `secret-keeper-ui` `GuestChat` / `AdminInbox` / `Layout`, README.
- No new dependencies. No new network calls from the cover site. No change to
  the away timer, the passcode formula, or the token model.

## Non-goals

- **Live online/offline presence.** Dropped deliberately. A last-seen timestamp
  carries most of the value with none of the WebSocket presence bookkeeping,
  and a real presence roster would read as noise anyway - the 2-minute timer
  means guests appear and vanish constantly.
- **Clickable links in chat.** Dropped: opening a link blurs the window and
  starts the 2-minute countdown, so returning from a link finds the chat
  locked. Incompatible with the away timer, and the timer wins.
- **Per-visitor unread signals.** The cover site is unauthenticated at load, so
  the server cannot know who is asking. Both bits are the same for everyone by
  construction.
- **Repeated polling.** One serve-time injection at page load; no timers, no
  refresh, no long-poll.
</content>
