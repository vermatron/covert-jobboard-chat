# Design: guest-unlocked-history

## What "unlocked" means

`restoredAt` set and `archived` false. Nothing new is stored. The admin already
has exactly one control that produces that state (Restore) and one that undoes it
(Archive, which clears the stamp), so sharing and un-sharing are gestures that
already exist and already refresh every listing.

The cost is that Restore now has a second effect: it puts the conversation on the
other person's screen. That is the point, but it means the admin has to be told,
so the panel says it on the row and the README says it in the section. A silent
effect on someone else's device is the kind of thing this codebase does not do.

Her live session is never in the unlocked set, even though it is un-archived,
because it is already the thread she is in. A restored thread that the admin then
speaks in can become her live thread through the ordinary resumability rule; when
that happens it leaves the unlocked set on her next connect and arrives as the
live thread instead, which is the same conversation either way.

## One timeline, not a second screen

The guest's `history` payload gains `past`: one segment per unlocked thread,
oldest first, each carrying `sessionId`, `firstTs`, `lastTs`, and its `messages`.
The client draws a divider per segment and then the segment's bubbles, then a
`Today` divider, then the live thread exactly as before.

Segments rather than one merged array of messages, for two reasons. Two
conversations on the same day need two dividers, which a flat array cannot
express. And read-only has to apply per segment, which is a property of the
thread, not of the message.

The divider label is the day (`dayLabel`). When two segments share a label the
time span is appended, because "Tuesday" twice tells her nothing.

The live thread is built as the last block in that same list rather than rendered
separately, so the heading rule and the duplicate-day rule are written once and
apply to it too. The dividers appear only when there is a past segment: a guest
with nothing unlocked sees the thread exactly as it was, heading and all absent.

## Reading her own history changes nothing

No clock moves for a past segment: `markGuestSeen` and `touch` still run against
her live session only. The unread divider is computed from the live messages, so
an unlocked thread cannot push "New messages" into the wrong place. Cover-site
signals are untouched: they read session meta, and a past segment is not a write.

## Replies land in today's thread

`replySnapshot(sessionId, messageId)` becomes `replySnapshot(sessionIds,
messageId)` - a list, walked in order, first hit wins. The guest path passes her
live session plus her unlocked ones, in that order; the admin path passes the one
session it already passed. The list is built on the server from her token, so the
widening cannot be pointed at anyone else's thread.

The record still lands in her live session, with a quote whose `id` refers to a
message in an older one. That is already how the client behaves - the quote jump
scrolls to `m-<id>` in the document, and the past segment is in the document.

A guest write can therefore never reach an archived or older session. `react` and
`archive-attachment` are bound to her session id at connect and ignore any
sessionId in the payload, so past segments are unreachable by construction, not by
a check. The UI matches by withholding the handlers, the same way the admin's
read-only pane does.

## Unlocking a connected guest

`restore` now pushes her a fresh `history` if she has a socket, and so does
`archive`. Without the push she would sit in front of a chat that gains the
conversation only on her next sign-in, which for a thread the admin just shared is
the wrong moment - and worse for one just taken away.

Both pushes have to look up her LIVE session to find the socket, because the
session that changed is not the one she is connected to. That is `pushUnlockedHistory`.

The payload itself moved into one `guestHistory()` builder. It was assembled by
hand at each of the five places that push history to a guest, which was survivable
while it was a thread and two flags; `past` is a field that must ride every one of
them, so five copies is the same omission waiting five times.

This is the one place where an admin action becomes visible to the guest. It is
also the only way sharing can work.

## The History control goes covert

Three taps within 1200ms on a low-contrast `·` in the thread header, replacing the
labelled button. The cover site's footer already uses that exact gesture, so the
counter moves into `tripleTap.js` and both callers use it instead of keeping two
copies of the same 1.2-second window.

A labelled History button is the one control in the admin hub that names what the
app is for. Everything else in that header reads as chat furniture; "History"
plus a list of dated conversations does not.
