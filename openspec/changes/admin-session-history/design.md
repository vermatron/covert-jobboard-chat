# Design: admin-session-history

## The one new field

`restoredAt` (epoch millis) on session meta in `sessions.json`. Set by
`unarchive()`, cleared by `archive()`. Its presence means one thing: **the admin
put this thread back by hand.**

Everything below is derived from that field. There is no second flag, no
"pinned" boolean, no state machine. Absent field means never restored, which is
true of every session that exists today, so old data needs no migration and
behaves exactly as it does now.

## What auto-archive does when a restored thread is in the way

This is the question the feature turns on. Today `createSession` archives
*every* non-archived session for the nickname:

```js
for (const m of this._sessions()) {
  if (m.guest === guest && !m.archived) m.archived = true
}
```

With restore in the product, the next ordinary thing the guest does - re-auth
after the window closed, or tap "New session" - would silently re-archive the
thread the admin had just gone looking for. The admin's deliberate action would
be undone by someone else's routine one, with no notice and nothing to see.

**Decision: auto-archive retires the thread it actually supersedes, and never a
thread the admin restored.** The loop skips any session carrying `restoredAt`.

So, concretely, if kim has one live thread and two restored ones and then starts
a new session: the live thread is archived, the two restored ones stay, and the
new thread becomes her active one. Four sessions exist, three of them live, and
which one she gets is unambiguous.

The reasoning is a rule the codebase already follows elsewhere: a deliberate act
outranks a derived one. `touch()` refuses to revive an archived thread because a
socket connecting is not a decision. Restoring **is** a decision, so an
automatic rule does not get to overturn it.

The cost is that live threads can now pile up if the admin restores and never
archives. That is visible in the one place it matters - the inbox the admin is
looking at - and the same panel that creates it can clean it up.

## Nothing that predates a restore counts as new

A restored thread arrives carrying old timestamps, and two derivations read
those timestamps to decide whether something is *new*. Both would misfire.

**The cover-site icons.** `computeSignals()` walks `listSessions()`, which
excludes archived threads and therefore includes a restored one. A thread with
`lastAdminMsgAt > guestSeenAt` from last week would turn the search icon green
for every visitor to the job board, because the admin read something. An
administrative action must never be observable from the cover site.

**Resumability.** `_resumable()` keeps a thread alive for 2 days when it holds an
unread admin message. A restored thread inside that window would become the
newest resumable thread and hand the guest a conversation she had already
finished.

One guard covers both:

```js
export function countsAsNew(m, ts) {
  return !!ts && (!m.restoredAt || ts > m.restoredAt)
}
```

Applied to the unread hatch in `_resumable`, and to both bits in
`computeSignals`. A restored thread starts silent and only speaks up if someone
sends a message in it after the restore, which sets fresh timestamps and clears
the guard on its own. No expiry, no cleanup step - the same derive-don't-mutate
posture as `isCuratedActive`.

**The deliberate false-negative.** Archive a thread by accident, restore it a
minute later, and the icons stay dark even though a genuine unread message is
sitting there. Dark-when-it-should-be-lit is a missed nudge; lit-when-nothing-
happened is a signal leaking an admin action to anyone loading the job board.
The first is recoverable by sending a message. The second is not recoverable at
all, so the guard errs that way on purpose.

**What a restore does not suppress.** The ordinary 60-minute window is left
alone. Undo an accidental archive inside the hour and the thread is immediately
resumable again, which is exactly what undo should mean.

## Two live threads for one person

Restoring is what makes this reachable, so it has to be correct rather than
merely tolerated. The read paths were checked one at a time:

| Path | Behaviour with two live threads |
|---|---|
| `activeSessionFor` | Already picks the newest resumable. The guest gets one thread, deterministically. |
| Guest socket / token | Carries its own `sessionId`. Never looks up by nickname. |
| `listSessions` | Returns both rows, sorted by activity. The inbox is keyed by `sessionId`, so both render. |
| Admin `+ New` | Reuses `activeSessionFor`, so it opens the newest live thread instead of creating a third. |
| `computeSignals` | Iterates every live thread and ORs the bits. Two threads simply contribute two chances to be lit. |
| `findSessionByAttachment` | Already scans all sessions. |

Nothing assumed one-live-thread-per-guest except `createSession` itself, which is
the rule being relaxed.

## Reading history writes nothing

Opening an archived thread to decide whether to restore it must not change
anything, or the list becomes a minefield.

- `markAdminSeen` no-ops on an archived session, mirroring `touch()`. Peeking
  cannot clear the briefcase bit.
- `send` refuses an archived session server-side. The client also swaps the
  composer for a note, but the guard is on the server because the client is not
  the thing being trusted.

## Transport

Two additions, both inside the admin branch of the WS handler, which is the same
place `curated` lives and is admin-only by construction rather than by a check:

- `{ type: 'history-list', sessionId }` -> `{ type: 'history-list', guest, rows }`.
  The guest is derived from the sessionId server-side, so the panel is scoped to a
  person without the client naming them.
- `{ type: 'restore', sessionId }` -> re-push the inbox to every admin socket and
  the list to the asking socket.

Archiving from the list reuses the existing `{ type: 'archive' }`, which already
kicks a connected guest and re-pushes the inbox. It gains one line: clear
`restoredAt`.

No HTTP endpoint. An endpoint is reachable without a socket and is one more thing
that has to 404 convincingly for a stranger; the WS is already authenticated and
already carries every other admin operation.

Each row carries `count` and a bounded excerpt of the last message, which means
reading the transcript. Scoped to one nickname and only when the panel opens, so
it is a handful of small files per tap on a machine that is already serving them.

## Identifying a thread without a UUID

A row has to answer "was this the one from that Sunday?" Four things do that,
and the sessionId is not among them:

```
Sun 14 Sep                              Archived
9:12 PM - 10:40 PM  .  23 messages
kim: ok talk tomorrow
```

Day, span, volume, and the last thing said. The date formatter drops the year
for the current year and shows "Today"/"Yesterday" for the two days most likely
to be in play. Two sessions on the same day are separated by the time span,
which is why the span is a range and not just the last-activity stamp the CLI
prints.

## Covertness review

- No route, no URL change, no `<a>`, no `window.open`. The panel is an
  `absolute inset-0` layer inside the existing `fixed` overlay - absolute, not
  fixed, because with the keyboard up those two are different heights (see
  `viewport.js`).
- The idle/blur lock still owns the session. The panel is a child of
  `AdminInbox`, so locking unmounts it with everything else.
- Nothing new is served to an unauthenticated visitor, and the two cover-site
  bits are provably unchanged by a restore (see above, plus a test that asserts
  the injected meta tags stay false).
- The guest UI gets no new message type and no new state. A guest socket sending
  `history-list` or `restore` hits a handler that has no case for either.
