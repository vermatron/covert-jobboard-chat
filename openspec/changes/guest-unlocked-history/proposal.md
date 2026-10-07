# Proposal: guest-unlocked-history

## Why

The guest side is deliberately amnesiac. A nickname resumes one thread, and every
older conversation is invisible to her - which is most of the deniability story,
and also means she cannot answer something said last Tuesday. The admin can now
read and restore any old thread from the history panel; the other side of that
conversation still cannot see a word of it.

## What changes

Restoring a thread becomes the act that shares it. A restored thread appears in
the guest's own chat, above today's messages, in the same scroll and separated by
a divider labelled with the day it happened. She reads it in place and can quote
any message in it; the reply lands in today's thread.

Nothing else on her side changes. She still has exactly one thread she can write
in, still resumes exactly one, and still sees nothing she was not handed.

## Scope

- `restoredAt` doubles as the unlock marker: restored and not archived means the
  guest sees it. Archiving it again hides it from her, which makes Archive the
  lock.
- The guest's `history` payload carries a `past` array, one segment per unlocked
  thread, oldest first, each with its own messages.
- Quote lookup for a guest reply widens from her live thread to her live thread
  plus her unlocked ones. Still her own sessions only, still derived from her
  token.
- Past messages render read-only: reply and quote-jump, no reaction control and
  no attachment delete.
- Unlocking reaches a connected guest immediately. Restoring is no longer
  invisible to her, because sharing is now what it means.
- The admin's History control stops being a labelled button and becomes a dot
  that opens on three taps, the same gesture the cover site's footer uses. The
  overlay is already behind a passcode; this is for the case where the phone is
  already unlocked and someone is looking at it.

## Out of scope

- A guest-side history panel or list. One timeline, not a second screen.
- Writing into an old thread. Every guest write still goes to her live session,
  which is what keeps one-live-thread, the unread clocks, and the cover-site
  signals correct.
- Any change to what the guest resumes on sign-in.
