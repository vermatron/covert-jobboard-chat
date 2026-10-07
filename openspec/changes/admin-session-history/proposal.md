# Change: admin-session-history

## Why

Every conversation this app has ever had is still on disk, and the admin cannot
see any of it.

A nickname keeps exactly one live thread. `createSession` enforces that by
archiving the previous one, which happens on three ordinary paths: the guest
re-authenticates after the resume window closed, the guest taps "New session",
or the admin starts a thread with `+ New` for someone who has no live thread.
So a pair of people who talk most days accumulate one archived thread per
conversation, none of which the admin inbox shows.

Getting any of it back today means SSH to the Pi, `npm run chats list`, read a
list of `crypto.randomUUID()` strings with a last-activity timestamp under each,
guess which one you meant, `npm run chats restore <uuid>`, then restart the
server so the running process reloads `sessions.json`. That is a workflow for
recovering from a mistake, not for looking something up. Nobody is going to do
it from a phone, and the phone is where this app is used.

The missing piece is not storage. It is that an archived thread has no way back
into the UI, and no way to be identified by a human, because the only handle on
it is a UUID.

## What Changes

A **History** panel in the admin hub, scoped to one person, listing every thread
that person has ever had - live and archived together, newest first, each row
labelled by when it happened rather than by its id.

- **Reached from the open thread.** The thread header gets a History button next
  to Curated and Archive. It opens inside the existing admin overlay: no route,
  no URL change, no new page.
- **Identified by date and time.** Each row reads as a calendar entry - the day,
  the span from first to last message, how many messages, and an excerpt of the
  last thing said. The sessionId never appears.
- **Restore or archive from the row.** Both actions live in the list, so the one
  screen covers putting a thread back and taking one away.
- **Read before you restore.** Tapping an archived row opens its transcript
  read-only, with the composer replaced by a note saying so. Looking at history
  writes nothing: no seen-markers move, no reply can be sent.
- **More than one live thread per person becomes legal.** Restoring is how it
  happens. The inbox lists each live thread as its own row and each opens its own
  transcript, which is what makes a restored thread usable at all.

## What this deliberately does not change

- **What the guest sees.** A guest still resumes exactly one thread, still the
  newest resumable one. Restoring a thread does not hand it back to them and does
  not put a second thread in front of them.
- **The cover site.** The two derived signal icons are computed from live threads,
  so restoring one could light them for every visitor. It does not: nothing that
  predates a restore counts as new activity.
- **The CLI.** `npm run chats list|show|restore` keeps working unchanged, still
  needs a restart, and is still the fallback when the UI is not reachable.
- **Auto-archive, for threads nobody restored.** The supersede rule is intact.
  What changes is that it now leaves manually restored threads alone - see
  design.md, "What auto-archive does when a restored thread is in the way".
