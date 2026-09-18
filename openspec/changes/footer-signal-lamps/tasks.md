# Tasks: footer-signal-lamps

One part, shipped together - the lamps are not useful until all three layers
exist. Ordered so each step is verifiable on its own.

## 1. Lamp store (server/lamps.js)

- [x] 1.1 Two fixed lamps (`blue`, `pink`); no dynamic creation, no third
- [x] 1.2 `lamps.json` for current state, read into memory at `init()` and never
      touched on a read path (it is consulted on every page serve)
- [x] 1.3 `lamps.jsonl` append-only transition log; `{ lamp, on, ts }` and
      nothing that identifies who acted
- [x] 1.4 `set(lamp, on, now)` takes an explicit target, not a toggle; returns
      full state, or `null` for an unknown lamp
- [x] 1.5 Skip the write when the lamp is already in the requested state, so the
      log stays a history of transitions
- [x] 1.6 Route writes through a serialized queue, same as `FileStore`
- [x] 1.7 `init()` folds the log when `lamps.json` is missing or unreadable, and
      one unparseable row costs only that row
- [x] 1.8 Wire names (`c`, `d`) mapped via a `Map`, not an object literal -
      `{ c: ... }['__proto__']` returns `Object.prototype` and would pass a
      `?? null` guard
- [x] 1.9 `history(limit)` for the CLI, newest first

## 2. Endpoints (server/index.js)

- [x] 2.1 `GET /api/prefs` -> `{ c, d }`, `no-store`
- [x] 2.2 `POST /api/prefs` `{ k, v }` -> the state the server now holds
- [x] 2.3 Unknown key or non-boolean value -> 404, nothing written
- [x] 2.4 Own rate limiter (30/min), separate from the passcode limiter, loose
      enough that honest tapping never trips it
- [x] 2.5 Comment at the endpoint explaining why the service's one
      unauthenticated route is acceptable, and what it costs
- [x] 2.6 Extend `injectSignals` with `x-c` / `x-d`, keeping the fail-open
      behaviour when the marker is absent

## 3. Footer UI (secret-keeper-ui)

- [x] 3.1 Lift `readSignal` out of `Layout.jsx` into `components/signals.js` now
      that two callers want it
- [x] 3.2 `Lamps.jsx`: owns both lamps' state, lays out the footer's last row
      around the copyright line it is given
- [x] 3.3 Seed state from the injected tags, so there is no request on load and
      no flash of two dark dots
- [x] 3.4 Refresh once on `visibilitychange` / window `focus`, debounced; no
      timer, and nothing while the page is hidden
- [x] 3.5 Optimistic flip on tap, reconciled against the server's response
- [x] 3.6 Fail quiet on every network error - keep showing the last known state
- [x] 3.7 44x44 tap target around a 10px dot, `touch-manipulation`, no tap
      highlight; negative margin so the row is no taller than its text
- [x] 3.8 Grey when off, coloured + halo + `glow` animation when on
- [x] 3.9 `glow` keyframes in `tailwind.config.js` (slow and shallow)
- [x] 3.10 `aria-hidden`, no label or title - same reflex as the hidden trigger
      beside them; note the accessibility cost in the code
- [x] 3.11 Import nothing from `covert/`

## 4. Read the record (server/lamp-cli.js)

- [x] 4.1 `npm run lamps` prints current state
- [x] 4.2 `npm run lamps log [n]` prints transitions, newest first
- [x] 4.3 Read-only, and safe to run against a live server

## 5. Tests (server/test.js)

- [x] 5.1 Store: defaults off, records each flip, survives a reload
- [x] 5.2 Store: a no-op tap writes nothing
- [x] 5.3 Store: unknown lamp refused, including `__proto__`
- [x] 5.4 Store: deleting `lamps.json` costs nothing, state rebuilds from the log
- [x] 5.5 Store: one corrupt log row costs that row only
- [x] 5.6 End-to-end: an anonymous flip works, is readable back, and appears in
      the next page serve's meta tags
- [x] 5.7 End-to-end: unknown key, non-boolean value, and `__proto__` all 404
      and write nothing; a wrong method is byte-identical to an unknown path
- [x] 5.8 End-to-end: flipping lamps lights no unread signal and adds no inbox row
- [x] 5.9 End-to-end: rate limit holds without refusing an ordinary run of taps

## 6. Verify in a real browser

Not assertable in this repo - there is no UI test harness, and the wake path
cannot be driven headlessly at all (see design.md, "What could not be tested
here"). Done by hand against the built bundle and the real server.

- [x] 6.1 Both dots render grey at both edges; footer row unchanged in height on
      desktop, copyright wraps to two centred lines on a phone
- [x] 6.2 Tap target measures 44x44 on desktop and on an iPhone 13 viewport
- [x] 6.3 Tapping lights the dot, and the server and the next page serve agree
- [x] 6.4 A tap from the second device reconciles the first device's stale dot
- [x] 6.5 Either device can switch off a lamp the other one lit
- [x] 6.6 With wake events dispatched by hand: exactly one request, dot updates,
      a burst of six further events debounced to none
- [x] 6.7 The hidden 3-click passcode trigger still works in the same row, and
      opening it changes no lamp

## 7. Docs

- [x] 7.1 README section: what the lamps are, that they need no passcode, what
      is recorded, and how to read it back
- [x] 7.2 Be explicit in the README that anyone who can load the page can flip
      them - this is the one thing about the feature that could surprise someone
