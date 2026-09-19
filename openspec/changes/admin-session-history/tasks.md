# Tasks: admin-session-history

Bottom-up: the store rule first, because every later layer reads it, then the
guards that keep the cover site and the guest out of it, then transport, then the
panel. Each step is verifiable on its own.

## 1. Store: the restore pin (server/store.js)

- [x] 1.1 `unarchive(sessionId)` stamps `restoredAt: now` alongside clearing
      `archived`; keep the existing return value so the CLI is unaffected
- [x] 1.2 `archive(sessionId)` clears `restoredAt`, so an archived-again thread
      returns to ordinary rules
- [x] 1.3 `createSession`'s supersede loop skips sessions carrying `restoredAt`
- [x] 1.4 Export `countsAsNew(m, ts)`: false when `ts` predates `restoredAt`
- [x] 1.5 `_resumable` applies it to the 2-day unread hatch only, leaving the
      60-minute window alone
- [x] 1.6 `markAdminSeen` no-ops on an archived session, mirroring `touch()`
- [x] 1.7 `listAllFor(guest)` returns every session for one nickname, live and
      archived, newest first
- [x] 1.8 `sessionSummary(sessionId)` returns message count, first and last ts,
      and a bounded excerpt of the last message; tolerates a missing or empty
      transcript

## 2. Guards (server/index.js)

- [x] 2.1 `computeSignals` runs both bits through `countsAsNew`
- [x] 2.2 Admin writes refuse an archived session before touching it - `send`,
      `react`, `archive-attachment` and `curated`, checked in one place rather
      than per handler

## 3. Transport (server/index.js, admin branch only)

- [x] 3.1 `history-list`: derive the guest from the given sessionId, reply with
      one row per session including summary fields and `archived`/`restoredAt`
- [x] 3.2 `restore`: unarchive, re-push the inbox to every admin socket, re-push
      the list to the asking socket
- [x] 3.3 `archive` also refreshes the list for the asking socket
- [x] 3.4 No new case in the guest branch, and no new HTTP route

## 4. Time formatting (secret-keeper-ui/src/covert/time.js)

- [x] 4.1 `dayLabel(ts)`: "Today", "Yesterday", "Sun 14 Sep", year only when it
      is not the current one
- [x] 4.2 `span(from, to)`: "9:12 PM - 10:40 PM", collapsing to one time when a
      thread holds a single message

## 5. The panel (secret-keeper-ui/src/covert/SessionHistory.jsx)

- [x] 5.1 `absolute inset-0` layer inside the admin overlay, not `fixed`
- [x] 5.2 Header naming the person and the thread count; close button
- [x] 5.3 Rows: day label, time span, message count, last-message excerpt, a
      Live / Archived badge, and a Restored marker where it applies
- [x] 5.4 Restore on an archived row, Archive on a live one
- [x] 5.5 Tapping the row body opens that thread and closes the panel
- [x] 5.6 No sessionId rendered anywhere

## 6. Wiring (secret-keeper-ui/src/covert/AdminInbox.jsx)

- [x] 6.1 History button in the thread header
- [x] 6.2 Hold the list in state, refresh it from `history-list` events
- [x] 6.3 Archiving the open thread still clears the pane; archiving another
      thread from the list leaves the open one alone
- [x] 6.4 Opening an archived thread shows a read-only note in place of the
      composer
- [x] 6.5 Inbox rows stay keyed by sessionId and remain distinguishable when one
      nickname has two live threads
- [x] 6.6 `MessageBubble` passes `onReact` through only when it has one, so the
      withheld-handler read-only rule actually reaches `ReactionBar` (found by
      8.2: the ⊕ was still drawn on an archived thread, and tapping it threw)

## 7. Tests (server/test.js)

- [x] 7.1 A restored thread survives the guest starting a new session, while the
      un-restored live one is archived
- [x] 7.2 Existing data with no `restoredAt` is superseded exactly as before
- [x] 7.3 A restored thread is not resumable on an old unread message, and
      becomes resumable once the admin sends a new one
- [x] 7.4 An accidental archive undone inside the hour is resumable immediately
- [x] 7.5 Restoring lights no cover-site signal (asserted on the injected meta
      tags over HTTP)
- [x] 7.6 Two live threads for one nickname: both listed, guest resumes the
      newest, each transcript is its own
- [x] 7.7 Archiving a restored thread clears the pin
- [x] 7.8 Opening an archived thread moves no seen marker and a reply into one is
      refused
- [x] 7.9 `sessionSummary` on a session whose transcript is missing

## 8. Docs and verification

- [x] 8.1 README: rewrite "Archive & restore" around the panel, keep the CLI as
      the fallback, and state the supersede rule for restored threads
- [x] 8.2 End-to-end pass in a real browser: open the panel, read an archived
      thread, restore it, confirm two live rows, archive one from the list
      (driven in Playwright's Chromium at 390x844 against the built `dist` and a
      real server, including "no sessionId is drawn" and "no signal bit is set
      after a restore"; the script is deliberately not committed - the Pi's test
      path has no browser)
- [x] 8.3 Confirm the existing suites still pass and the cover site is untouched
