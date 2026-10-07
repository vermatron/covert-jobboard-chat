# Tasks: guest-unlocked-history

## 1. Store (server/store.js)

- [x] 1.1 `unlockedFor(guest, exceptSessionId)`: sessions with `restoredAt` and
      not `archived`, excluding the live one, oldest first
- [x] 1.2 `replySnapshot` takes a list of session ids and walks it in order,
      first hit wins; single-session callers pass a one-element list

## 2. Guest transport (server/index.js, guest branch)

- [x] 2.1 Build the `past` segments for the connecting guest and ride them on the
      `history` payload
- [x] 2.2 Rebuild them on every `history` the guest is sent, so a react or an
      attachment delete does not drop her history. Done by pulling the five
      hand-assembled payloads into one `guestHistory(sessionId, {seenAt})` builder
      - five copies of a payload that now has a required field is the same bug
      waiting five times
- [x] 2.3 Guest `send` resolves a `replyToId` against her live session plus her
      unlocked ones, in that order (`quotableFor`, built from her token)
- [x] 2.4 `restore` pushes a fresh `history` to a connected guest
- [x] 2.5 So does `archive` (not in the original plan): the lock has to take
      effect on the screen she is looking at, and her socket is on a different
      session than the one being archived, so the existing close does not cover it

## 3. Guest UI (secret-keeper-ui/src/covert/GuestChat.jsx)

- [x] 3.1 Hold `past` from the history payload
- [x] 3.2 A divider per segment, labelled by day, with the span appended when two
      segments share a day
- [x] 3.3 A `Today` divider before the live thread, only when something precedes it.
      Built by treating the live thread as the last block in one list, so the
      heading rule and the duplicate-day rule are written once and apply to it too
- [x] 3.4 Past bubbles get `onReply` and `onJump` only: no reaction control, no
      attachment delete
- [x] 3.5 The unread divider still keys off the live messages only

## 4. Covert History control (secret-keeper-ui/src/covert)

- [x] 4.1 `tripleTap.js`: three taps inside 1200ms, one implementation
- [x] 4.2 `App.jsx` uses it for the footer trigger
- [x] 4.3 The admin thread header's History button becomes a `·` that uses it
- [x] 4.4 The panel row states that a restored thread is visible to the other
      person, and the panel header says what Restore will do before it is pressed

## 5. Tests (server/test.js)

- [x] 5.1 A restored thread reaches the guest's payload as a past segment, with
      its messages; an archived one does not
- [x] 5.2 Archiving it again removes it from her payload, live and on reconnect
- [x] 5.3 Her live session is never a past segment
- [x] 5.4 She can quote a message from an unlocked thread and the record lands in
      her live session, quote intact, with nothing appended to the quoted thread
- [x] 5.5 A replyToId from a thread that is not hers and not unlocked yields no
      quote, and the message still sends
- [x] 5.6 Reading unlocked history moves no clock on the unlocked session and
      lights no cover-site signal. Built by hand rather than from the shared
      fixture: the admin message has to land while the thread is still live, and
      the test now also asserts the lamp DOES light in that state, so it is
      pinning the distinction rather than a lamp that never lights
- [x] 5.7 Restore pushes the connected guest a history carrying the new segment

## 6. Docs and verification

- [x] 6.1 README: Restore shares the thread with the guest, Archive un-shares it;
      a new "What the guest sees" section; the triple-tap dot in place of the
      History button
- [x] 6.2 Browser pass, two pages at once in Chromium at 390x844: one tap on the
      dot opens nothing and three opens the panel, the unlocked conversation
      appears above today's while she is looking at it, no ⊕ on an old bubble,
      quoting one puts the reply in today's thread (checked against the JSONL on
      disk, both files), and Archive takes it back off her screen. The script is
      deliberately not committed - there is no browser in the Pi's test path
- [x] 6.3 Existing suites and the cover site untouched: 75 pass / 0 fail / 2
      skipped, and the earlier history-panel browser pass re-run green against the
      new dot
