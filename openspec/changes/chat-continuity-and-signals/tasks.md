# Tasks: chat-continuity-and-signals

Four independently shippable parts, low risk to high risk. Each leaves the app
fully working. Part 2 gates Part 3; Parts 1 and 4 are independent of everything.

## Part 1 - Read-only UI (no server, no protocol)

### 1. Message timestamps
- [x] 1.1 Extract the `fmt(ts)` helper from `AdminInbox.jsx` into a shared covert helper so both UIs render times identically
- [x] 1.2 Render each message's `ts` in `GuestChat.jsx` bubbles (it renders none today)
- [x] 1.3 Render each message's `ts` in `AdminInbox.jsx` bubbles (only the thread list shows a time today)
- [x] 1.4 Verify attachment-only messages still show a time

### 2. Admin-side last activity
- [x] 2.1 Confirm the thread-list time in `AdminInbox.jsx` stays **unlabelled** - a bare time reads as UI furniture, a labelled one reads as a presence report

### 3. Comment rot
- [x] 3.1 Fix the `useCovert.js` comment claiming a "60s grace timer" when `AWAY_MS` is 2 minutes
- [x] 3.2 Add a one-line note distinguishing the two clocks (2-min auth lifetime vs 60-min session window) so the next reader does not re-derive it

## Part 2 - Session continuity (server logic only)

### 4. Presence tracking (server/store.js)
- [x] 4.1 Add `touch(sessionId, now)` - advances `lastActivityAt` only, appends nothing, no-ops on an unknown or archived session
- [x] 4.2 Route it through the existing serialized write queue like every other mutation
- [x] 4.3 Leave `guestSeenAt` and `markGuestSeen` **untouched** - the unread divider depends on them and a connected guest genuinely has seen those messages

### 5. Wire presence in (server/index.js)
- [x] 5.1 Call `touch` on guest auth when a session is resumed
- [x] 5.2 Call `touch` on guest WebSocket connect, alongside the existing history load
- [x] 5.3 Confirm no new WS message type and no client change is needed

### 6. No silent split (server/store.js + index.js)
- [x] 6.1 Archive any prior active session for a nickname when a new session is created for it (explicit "New session" and the nothing-resumable path both)
- [x] 6.2 Verify the admin inbox then lists exactly one active session per nickname
- [x] 6.3 Confirm superseded transcripts stay on disk and remain reachable via the existing restore CLI

### 7. Honest resume flag (server/index.js)
- [x] 7.1 Return the real `resumed` value from `/api/auth` instead of the hardcoded `true`

### 8. Tests (server/test.js)
- [x] 8.1 **Un-rot the existing 2-day fallback test** - it never calls `markGuestSeen`, so it validates a path production never runs. Add the reconnect the real flow performs. Expect it to fail first, then pass with Part 2.
- [x] 8.2 Regression test the actual bug: exchange messages, then re-auth repeatedly across a quiet stretch past the 60-min window, assert the same session resumes
- [x] 8.3 Test a genuinely absent guest with no messages and no presence still ages out
- [x] 8.4 Test the unread divider still appears after reconnect
- [x] 8.5 Test a superseded session is archived and only one active session per nickname remains
- [x] 8.6 Test `resumed` is false on create and true on resume

## Part 3 - Presence timestamp + unread signals

### 9. Admin last-login storage (server/auth.js + store.js)
- [x] 9.1 Record `adminLastLoginAt` when admin auth succeeds
- [x] 9.2 Store it where **no session iteration can mistake it for a session** - `listSessions()` filters only on `!m.archived`, so a pseudo-session key would render a blank-nickname ghost row in the admin's own inbox. Reserved top-level key skipped explicitly, or a separate file.
- [x] 9.3 Test the admin inbox stays free of synthetic rows and resume lookup never considers it

### 10. Guest-side last-seen (GuestChat.jsx)
- [x] 10.1 Deliver `adminLastLoginAt` to the guest on connect (extend the existing history payload rather than adding a message type)
- [x] 10.2 Render it as a bare local time in the header - no name, no label, no online/offline wording
- [x] 10.3 Round to the nearest 15 minutes
- [x] 10.4 Render nothing when it has never been recorded

### 11. Admin-seen tracking (server/store.js + index.js)
- [x] 11.1 Add `adminSeenAt` per session - nothing tracks admin-side read state today
- [x] 11.2 Advance it when the admin opens a thread
- [x] 11.3 Test that opening a thread clears its unopened state

### 12. Signal computation (server/index.js)
- [x] 12.1 Designated nickname as a **server-side constant**, never sent to the browser
- [x] 12.2 Compute bit A: the designated guest has admin messages newer than their last-seen marker, in a non-archived thread
- [x] 12.3 Compute bit B: any non-archived thread has guest messages newer than `adminSeenAt`
- [x] 12.4 Confirm archived threads contribute to neither bit

### 13. Serve-time injection (server/index.js)
- [x] 13.1 Inject both bits into `index.html` as opaque meta tags - no nickname, no counts, identical for every visitor
- [x] 13.2 Inject in **both** serving paths: the root/normal path and the SPA fallback for extensionless paths
- [x] 13.3 Serve `index.html` with `no-store` (it sends no cache headers today)
- [x] 13.4 Verify no new endpoint exists and the cover site makes zero extra requests
- [x] 13.5 Confirm the built `index.html` still works when injection finds no marker (fail open to normal colors)

### 14. Green icons (Layout.jsx)
- [x] 14.1 Read both bits from the injected tags at module load - no fetch, no timer, no re-check
- [x] 14.2 Search icon green on bit A - conditional class only, icon already has no `onClick`
- [x] 14.3 Briefcase icon green on bit B - color only; it stays inside the logo link and keeps navigating home
- [x] 14.4 Verify neither icon gains a click handler, tooltip, or title attribute
- [x] 14.5 Verify the 3-click footer trigger is still the only route to the passcode

## Part 4 - Reactions

### 15. Reaction records (server/store.js)
- [x] 15.1 Define the six-emoji set server-side and reject anything outside it
- [x] 15.2 Append reaction control records keyed by (messageId, actor), mirroring the attachment tombstone shape
- [x] 15.3 Fold them in `getSession`: newest per (messageId, actor) wins, toggle-off removes, control rows filtered out of the returned messages
- [x] 15.4 Ignore malformed records and records targeting an absent message - message text and attachments must still render

### 16. Reaction transport (server/index.js)
- [x] 16.1 WS `react` message accepted from guest and admin, validated against the six-emoji set
- [x] 16.2 Broadcast so both sides update, reusing the existing history-refresh pattern the attachment archive flow uses

### 17. Reaction UI (GuestChat.jsx + AdminInbox.jsx)
- [x] 17.1 Six-emoji picker on each message bubble
- [x] 17.2 Render current reactions on the bubble, showing both parties' reactions
- [x] 17.3 Selecting the same emoji toggles it off; a different one replaces it

### 18. Tests (server/test.js)
- [x] 18.1 Add, toggle off, and replace a reaction; newest-per-actor wins
- [x] 18.2 Both parties react to one message and both are shown
- [x] 18.3 Emoji outside the six are rejected
- [x] 18.4 Malformed and orphaned records are ignored without damaging the message
- [x] 18.5 Reactions survive a store reload

## Docs

- [x] 19.1 README: document the two clocks explicitly (2-min auth lifetime vs 60-min session window) - the current text invites confusing them
- [x] 19.2 README: note the green icons under the secrecy model, including that both bits are global by construction and carry no identity
- [x] 19.3 README: move clickable links into "Not yet (by design)" with the away-timer reason
- [x] 19.4 README: document reactions in the chat feature list
</content>
