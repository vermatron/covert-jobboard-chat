# Design: footer-signal-lamps

## Why the lamps are not part of the chat

They share no code, no storage, and no transport with it, and that is
deliberate rather than tidy.

The chat's entire posture is that an unauthenticated client cannot tell it
exists: every `/api` route 404s without a token, the WebSocket upgrade 404s
without a token, and a wrong passcode is indistinguishable from the feature
being absent. The lamps are unauthenticated by definition - someone taps them
having typed no code at all. Those two things cannot live in one subsystem
without the looser one becoming a way into the stricter one.

So `lamps.js` holds two booleans and knows nothing about sessions, and
`Lamps.jsx` imports nothing from `covert/`. The lamps work identically on a
machine where the chat has never once been opened. There is a test that asserts
this from the outside: flipping both lamps must light neither unread signal and
must not add a row to the admin inbox.

## What the lamps give up

Written down because the rest of this service is stricter, and a later reader
will want to know whether this was noticed:

- `/api/prefs` answers anonymous requests. The service now has exactly one
  endpoint that does. A port scan will find it.
- Anyone who finds it can flip a dot. There is no ownership, so there is also
  nothing to steal.

What that actually leaks, in full: two bits that are *already* in the markup of
any page the visitor loaded. Reading the endpoint teaches nothing that looking
at the footer does not, and there is no path from it to a thread, a transcript,
a token, or a nickname.

What makes it tolerable is that it is **uninteresting rather than hidden**.
`/api/prefs` with `{ k, v }` is what a job board's dark-mode switch looks like.
Nothing in the path, the payload, or the response names a lamp, a colour, or a
person, and an unknown key 404s like the rest of the service - so probing for a
third field looks the same as the feature not being there. Rate limiting
(30/min per client) bounds the only real abuse, which is someone making the log
file large.

The alternative was a passcode, and a passcode makes it a chat. That trade was
the whole point of the feature, so it was not close.

## Why this gets a refresh when the icons did not

`chat-continuity-and-signals` lists "repeated polling" as a non-goal and means
it. This change adds a fetch, so the distinction needs to hold up.

The unread icons are **derived** state: they fall out of transcripts, nobody
sets them, and they only change as a consequence of a message someone sent
through the chat. If you are looking at the cover site and an icon is stale,
the thing that would have changed it is something you will see in the chat
anyway.

A lamp is **set** state, and it is the entire message. A lamp the other person
cannot see until they happen to reload is not a signal, it is a diary entry.

What was kept from the earlier design is the part that mattered: **no timer and
nothing on load.**

- On load: nothing. State arrives in the page as `x-c` / `x-d`, injected at
  serve time - the same mechanism, extended by two tags.
- On tap: one POST.
- On wake (`visibilitychange` or window `focus`, debounced to 1.5s): one GET.

So a page nobody is looking at makes no requests at all, which is the property
that made polling unacceptable. A job board that phones home every 20 seconds
is a behaviour; a job board that fetches something when you come back to the
tab is every job board.

The accepted cost: a page left open and untouched in the foreground goes stale.
Nothing wakes it because nothing happened to it. This was chosen knowingly over
a timer.

## Explicit state, not toggle

`POST /api/prefs` sends the target value (`v: true`), not "flip it".

Two people tapping the same lamp within a second of each other is normal here,
and with toggle semantics the outcome depends on arrival order - both taps
meaning "light it" can leave it dark. An explicit target is idempotent: two
people asking for `on` get `on`. The response is the
authoritative state rather than an ack, so a client that flipped its dot
optimistically converges on what the server holds instead of on who rendered
last.

## Two files, and what is in the log

`lamps.json` is current state; `lamps.jsonl` is an append-only transition log.
The same split as `sessions.json` next to the per-session transcripts, for the
same reason: state is read on every page serve and must not touch the disk,
while the record needs to be durable and append-only.

The log is the record and `lamps.json` is a cache of its last value, so losing
the cache costs nothing - `init()` folds the log to rebuild it. There is a test
that deletes the state file and asserts the state survives.

**A tap that changes nothing is not logged.** The log is a history of
transitions, which is what makes "when did it last come on" answerable by
reading the tail rather than by scanning past a stream of duplicates from
someone idly tapping a lit dot.

**The log records `{ lamp, on, ts }` and nothing else.** No IP, no user agent,
no cookie, no derived fingerprint. This is not an oversight to be corrected
later: the feature is that either person can reach over and flip a lamp without
identifying themselves, and an identity column would quietly undo it. It also
means the log is safe to read out loud - it says a lamp changed, never who
changed it.

## The dot, off

Off is a mid-grey dot on the near-black footer: visible enough to find and tap
without looking for it, flat enough to pass as a separator. That is a choice
between two defensible extremes.

Nearly invisible would be more deniable and would make the lamps hard to find
on a phone in one hand - and a signal you fumble for is a signal you stop
using. Fully coloured-when-off would make the footer ask a question. Grey asks
nothing.

Lit is a bright dot, a coloured halo, and a slow 3.2s breath. The halo is what
makes it read as a bulb rather than a bullet point; the breath is what makes it
noticeable from across a room without being large. This follows the same
finding the search icon already recorded - a recolour too subtle to catch the
eye defeats the point of a signal.

## Accessibility, and a deliberate hole in it

The lamp buttons carry `aria-hidden="true"` and no label, title, or tooltip.

A screen reader announcing "signal lamp, blue, on" would put into the
accessibility tree exactly what is being kept out of the markup, which is the
same reasoning that already applies to the hidden footer trigger next to them.
The cost runs one way: these are decoration to everyone who is not looking for
them, and now they are decoration to assistive technology too. For a two-person
app on a Pi that is an acceptable trade. It would not be in anything with users.

## What could not be tested here, and how it was checked instead

The wake-up path cannot be driven headlessly: in headless Chrome
`document.hidden` never becomes true, and under Playwright each page is its own
window with Chrome reporting every one of them visible *and* focused at once -
so `visibilitychange`, `blur`, and `focus` never fire. A run that "fails" there
is measuring the driver.

What was verified in a real browser, against the real server:

- Both dots render grey, at both edges, with the footer row no taller than
  before on a desktop width; on a narrow phone the copyright wraps to two lines
  and stays centred between them.
- The tap target measures exactly 44x44 on desktop and on an iPhone 13 viewport.
- Tapping the left dot lights it blue with a halo and the `glow` animation, and
  `GET /api/prefs` then reports it, as does the next page serve's `x-c` tag.
- Tapping the right dot from the phone lights pink, and the response reconciles
  the phone's stale blue dot in the same round trip.
- Turning off a lamp from the other device works - no ownership.
- With the wake events dispatched by hand, exactly **one** request is made, the
  dot updates, and a burst of six further wake events is debounced to none.

The remaining untested link is whether the browser itself fires those events on
a tab switch or an app resume, which is ordinary documented behaviour and not
something this repo is going to grow a harness for.
