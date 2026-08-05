# Design: chat-continuity-and-signals

## The two clocks (they are unrelated, and the comments conflate them)

```
  AUTH LIFETIME = 2 minutes            useCovert.js
  ├─ idle 2 min, OR tab blurred/hidden 2 min, OR tab closed
  └─ effect: overlay closes, you are on the job board, retype the code

  SESSION LIFETIME = 60 minutes        store.js (SIXTY_MIN)
  ├─ measured from the last message anyone TYPED
  └─ effect: the server will still hand your thread back by nickname
```

These are independent. A guest can be dumped to the homepage 30 times in an
hour and still resume the same thread each time, provided they stay inside the
60-minute window. `useCovert.js` describes a "60s grace timer" while the
constant beside it is 2 minutes - stale from an earlier value, and the source of
the "is it 60 seconds or 60 minutes?" confusion.

**The 2-minute timer is a fixed constraint of this change.** It is the
deniability control the design rests on. Everything below works with it, not
around it.

## Root cause of the lost-session bug

Reproduced by driving `store.js` directly. The trigger is a quiet stretch after
an exchange, and the mechanism is that presence is invisible to the store:

```
10:00  Sam auths, types "hi"      lastActivityAt = 10:00
10:05  admin replies              lastActivityAt = 10:05   (last TYPED message)

10:07  away timer fires -> re-auth   (lastActivityAt unchanged: nothing typed)
10:09  away timer fires -> re-auth   (unchanged)
  ...  ~20 more re-auths, Sam present and reading the whole time
11:05  60-min window closes, anchored to 10:05
11:06  Sam re-auths -> NO resumable session -> NEW session, history gone
       old session left archived:false -> two live rows for "sam" in the inbox
```

`append` is the only writer of `lastActivityAt`. Auth, WebSocket connect, and
reading do not touch it. So the window measures typing, not presence, while the
away timer guarantees presence without typing.

### Why not "split `guestSeenAt` into two fields"

An earlier reading blamed `markGuestSeen` on connect for disarming the 2-day
unread fallback (`lastAdminMsgAt > guestSeenAt` goes false once the guest
connects). That is real, but it is not the defect to fix:

- Advancing `guestSeenAt` on connect is **correct**. The guest connected and
  saw those messages. The unread divider depends on exactly that meaning.
- The 2-day fallback is a safety net for a guest who has been **absent**. A
  guest who reconnects every 2 minutes is not absent - they should be held by
  the primary window, not by the fallback.

Fixing presence makes the primary window do its job, leaves `guestSeenAt` and
the divider untouched, and yields a smaller diff. The fallback stays for its
actual purpose: someone who walks away for a day and comes back.

### Decision: add `touch(sessionId, now)`

Called on guest auth and on WebSocket connect.

| Option | Effect | Verdict |
|---|---|---|
| Bump `lastActivityAt` on presence | Window means "someone was here" | **Chosen** |
| Split `guestSeenAt` in two | Larger diff, perturbs the unread divider | Rejected |
| Widen `SIXTY_MIN` | Papers over it; a long quiet chat still dies | Rejected |
| Persist tokens across restart | Different problem, weakens the threat model | Rejected |

## Serve-time injection vs. an endpoint

The requirement was "poll once at load, no repeated polling". Zero requests is
available and strictly better:

```
  POLL-ONCE                          INJECT AT SERVE
  GET /             -> html          GET /             -> html, bits baked in
  GET /assets/*.js                   GET /assets/*.js
  GET /api/hint     -> {a,b}  <-tell (nothing)
```

`serveStatic` already reads `index.html` from disk on every request with no
caching, so injection costs one string replace. No new endpoint, no XHR in the
network tab, no request a job board has no business making. A colored icon is
not evidence; an unexplained fetch is a behavior, and behaviors get noticed.

Two obligations: serve `index.html` with `no-store` (it currently sends no cache
headers at all), and inject in **both** places that serve it - the normal path
and the SPA fallback for extensionless paths.

### Why both bits are global, not per-visitor

At page load nobody is authenticated, so the server cannot know who is asking.
Options considered:

| Approach | Cost |
|---|---|
| `/api/hint?who=sam` | Enumerable: anyone can probe nicknames |
| Remember nickname client-side | Breaks the "no client-side trace" invariant the whole design rests on |
| Global bits, no name | Every visitor sees the same icons |
| Only after auth | Pointless - you already know by then |

**Chosen: global bits.** The designated nickname is a server-side constant that
never reaches the browser. A stranger sees two colored icons on a job board and
thinks nothing, because that is not evidence of anything. Arguably *more*
deniable than a per-user signal, since the markup is identical for everyone.

## Where the admin's last-login can live

`sessions.json` is a flat `sessionId -> meta` map, and `listSessions()` filters
on `!m.archived`. An object stored under a pseudo-session key has no `archived`
field, so it **passes** that filter and renders as a blank-nickname ghost row in
the admin's own inbox. (`activeSessionFor` and `_resumable` are safe - they
check `m.guest` first. Only `listSessions` and `listArchived` are exposed.)

Store admin state under a reserved top-level key that every session iteration
skips explicitly, or in a separate small file. Either is fine; the requirement
is that iteration cannot mistake it for a session.

## Rounding last-seen to 15 minutes

More covert *and* less code than exact time. A bare `14:15` with no label reads
as UI furniture. An exact `14:17:43` reads as telemetry, and invites the
question "what is tracking me?"

## Reactions reuse a proven pattern

Attachment archive/restore already establishes control records folded by
`getSession`: collect the newest record per key, apply it to the thing it
targets, filter the control rows out of the returned list. Reactions are the
same shape keyed by (messageId, actor). Append-only, so no message is rewritten
and the JSONL stays replayable.

## Ordering, and why Part 2 gates Part 3

The green search icon reads the same seen-state Part 2 reasons about. Even
though the chosen fix leaves `guestSeenAt` alone, Part 2 changes *when* threads
stay resumable, which changes when a thread is eligible to be "unread with mail
waiting". Ship the continuity fix, let that settle, then build the signal on
settled behavior - otherwise the icon logic gets written twice.

Part 1 is pure render and can ship alongside Part 2. Part 4 is independent of
all of it and can go last or in parallel.

## Fail-safe posture

Communication is the priority, so every part is additive:

- Part 1 renders a field that already exists.
- Part 2 only ever makes a thread *more* likely to resume. Worst case on a bug
  is today's behavior.
- Part 3's signals are read-only booleans. If injection fails, the icons stay
  their normal color and the chat is unaffected.
- Part 4 appends control records. A malformed one folds to "no reaction"; the
  message text is never touched.

No part can lose a message or corrupt `sessions.json`. That is a property of
where the state lives, not of careful coding.
</content>
