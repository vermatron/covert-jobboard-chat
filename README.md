# Covert job-board chat

A fake job board (**cover**) that hides a covert 1:1 chat. Built for a Raspberry
Pi with the port exposed to friends. Implements OpenSpec change
`covert-jobboard-chat`.

## Layout

```
secret-keeper-ui/   React/Vite job board + hidden chat state machine
server/             Node service: static serve + WebSocket hub + auth + file store
secret-keeper-api/  RETIRED (old Kotlin API, kept for reference)
```

## Run

```bash
cd secret-keeper-ui && npm install && npm run build   # produces dist/
cd ../server        && npm install && npm start        # serves dist/ on :8080
```

Set your admin password once, then start:

```bash
ADMIN_PASSWORD='your-secret' npm start
```

Config via env: `PORT` (default 8080), `DATA_DIR` (default `server/data`),
`ADMIN_PASSWORD` (the fixed admin login — set this; dev default warns if unset).

### Codes

- **Guest code** = `day * month + year`, using the pinned timezone
  (`America/New_York`). Example: 2026-07-25 → `25*7 + 2026 = 2201`. Tell friends
  the rule once; they compute today's code themselves. Changes daily, never on
  restart.
- **Admin password** = fixed, whatever you set in `ADMIN_PASSWORD`. Never rotates.

Print today's codes anytime without touching the running server:

```bash
npm run codes
```

## Using it

1. Open the site — it's just a job board.
2. Click the **`·`** dot in the footer copyright line **3 times** (within ~1.2s).
3. A passcode box appears (URL never changes).
   - **Guest**: enter a name + today's guest code → your private 1:1 chat.
   - **Admin**: click the faint `·` at the bottom of the box, enter the admin code
     → inbox of every guest thread.
4. The chat closes back to the job board on: tab close, minimize, switching tab,
   losing window focus, or 2 minutes idle — and needs the code again to reopen.

## How the pieces connect

- **Star topology**: one admin (you) is the hub; each guest has a private thread
  and can't see other guests. Guests are keyed by the **nickname** they type.
- **Two clocks, and they are unrelated.** Don't conflate them:
  - **Auth lifetime - 2 minutes** (`useCovert.js`, `IDLE_MS`/`AWAY_MS`).
    Client-side. Idle, blur, hidden tab, or close and the overlay shuts and the
    in-memory token is gone. You retype the passcode. This is the primary
    deniability control.
  - **Session lifetime - 60 minutes** (`store.js`, `SIXTY_MIN`). Server-side.
    How long the server will hand your thread back when you re-auth with the
    same nickname. Unread admin messages extend it to 2 days.

  So the away timer can throw you back to the job board twenty times an hour and
  you still resume the same conversation each time. Presence counts as activity:
  authenticating or connecting a socket advances the 60-min clock, so a thread
  you're sitting in quietly doesn't age out from under you. "New session" starts
  fresh and archives the previous one, so a nickname always has exactly one live
  thread.
- **Storage**: `MessageStore` interface, backed by append-only JSONL per session
  (`store.js`). Swap for SQLite later without touching callers. "Delete" is
  wired as `archive()` (retains data, hides from listings).

## Admin-initiated chat

In the admin inbox, **+ New** starts a thread with a person who hasn't shown up
yet — you enter a nickname and can leave messages. When that person later
authenticates with the **same nickname** (+ the day's guest code), they resume
that exact thread and see everything you left. If a live thread for that
nickname already exists, + New just opens it instead of creating a duplicate.

## Archive & restore

The admin **Archive chat** button removes a thread from both sides (it vanishes
from your inbox and, if the guest is connected, they're dropped back to the job
board). Archiving **retains the data on disk** — it is not deleted.

Restore is intentionally command-line only (no UI), run on the Pi against the
same `DATA_DIR`:

```bash
cd server
npm run chats list [nickname]     # list archived chats
npm run chats show <sessionId>    # print an archived chat's messages
npm run chats restore <sessionId> # un-archive: chat returns to the inbox
```

After `restore`, restart the server so the running process reloads metadata
from disk.

## Attachments (images & gifs)

Both guest and admin can attach images with the **📎** button in the composer.
A gif is just an image file, so "send a gif" means uploading a `.gif` you have -
there is **no catalog search** (Giphy/Tenor), on purpose: search would need an
API key and phone home, breaking the self-contained/offline posture.

- Allowed types: `png`, `jpeg`, `gif`, `webp`. Max **10 MB** per file.
- Bytes are stored locally in `server/data/blobs/` (already gitignored, never
  committed). The chat transcript stores only a reference, not the bytes.
- **Delete = archive**: either side can tap **🗑** on any attachment. It turns
  into a "removed" placeholder for everyone, but the blob is **never deleted
  from disk** - same retention rule as archived chats.

Restore a deleted attachment (command-line only, like chat restore):

```bash
cd server
npm run chats restore-attachment <attachId>   # un-hide; reconnect chat to see it
```

## Reactions

Either side can react to any message with one of six fixed emoji: 👍 ❤️ 😂 😮
😢 🙏. Tap the small `⊕` under a bubble to open the picker. The button is dim
but always drawn rather than revealed on hover, because hover never fires on a
phone. Selecting the same emoji again removes it; a different one replaces it.
Each person gets one reaction per message, and both are shown side by side with
a faint ring around your own.

The six are enforced server-side (`REACTIONS` in `store.js`); anything else is
dropped, so a modified client can't inject an arbitrary emoji. Reactions are
append-only control records, the same pattern the attachment archive/restore
tombstones already use: nothing is ever rewritten, and a malformed, orphaned,
or outright corrupt record is skipped - message text and attachments always
render regardless.

A reaction is deliberately **not** a message. It doesn't advance the 60-minute
session clock and doesn't flip the green icons, so a stale thread can't be kept
alive, or a signal raised, by tapping an emoji.

## Tests

```bash
cd server && npm test   # store ordering/archive, code determinism, rate limit,
                        # 60-min window, blob guard, attachment/reaction tombstone fold
```

## Deploy on the Pi (and the one real security control)

The app runs plain HTTP — passcode and messages are **cleartext on the wire**.
That's fine for LAN, but exposing the port to the internet means anyone on the
path can read everything. **Put it behind a Cloudflare Tunnel** — free HTTPS,
hides your home IP, no port-forwarding, and **no code changes**:

```bash
cloudflared tunnel --url http://localhost:8080
```

Run the server under a process manager (`pm2`, or a systemd unit) so it restarts
on boot. Note: tokens are in-memory, so a server restart logs everyone out (by
design).

## Unread signals on the cover site

Two icons on the job board change color to say "there's something waiting",
without saying who or what:

- **Search icon** fills solid green (white glyph) when the designated guest has
  admin messages newer than they last saw. A recolored outline was too thin to
  spot at a glance; a filled search button still reads as ordinary chrome.
- **Briefcase** in the Rolefinder logo goes green when any live thread holds
  messages the admin hasn't opened.

Both icons stay completely inert - no click handler, no tooltip, no `title`. The
briefcase still just navigates home because it lives inside the logo link. The
3-click footer dot remains the only route to the passcode.

The signals are **injected into the HTML at serve time**, not fetched. The cover
site issues zero requests for them, at load or after - nothing to poll, nothing
to go stale, no endpoint to find. `index.html` is served `no-store`. If the
injection marker is ever missing the page just renders normal colors.

They are **global by construction**, not per-visitor. Nobody is authenticated at
page load, so the server cannot know who is asking. Both bits are therefore the
same for everyone, and the designated nickname is a server-side constant
(`SIGNAL_NICKNAME`) that never reaches the browser. Inspect the markup and you
find two opaque booleans: no nickname, no counts, nothing to correlate.

## Last-seen timestamp

The guest chat header shows a bare local time - the last time the admin logged
in, rounded to the nearest 15 minutes. The admin's thread list shows each
person's last activity the same way. No name, no label, no "online"/"offline",
no presence dot: a bare time reads as UI furniture, a labelled one reads as a
presence report.

Timestamps are stored as epoch millis and rendered with
`toLocaleTimeString()`, so everyone sees their own device's timezone. There is
no timezone code anywhere.

## Secrecy model — be clear-eyed

Everything except the tunnel is **deniability, not security**: 3-click trigger,
no URL change, date-formula passcode, wrong-code-looks-like-404, chat endpoints
404 without a token. A determined attacker who guesses the date formula could
still get in over an exposed port; rate limiting (5/min) slows brute-force. The
passcode is a swappable `computeCode(date)` — upgrade to HMAC-with-shared-secret
in `auth.js` when you want real resistance, no other changes needed.

## Not yet (by design)

**Clickable links in chat.** Left out on purpose: tapping a link navigates away
from the page, which trips the 2-minute away timer, closes the overlay, and
discards the token. A feature whose main effect is to end your session isn't
worth it. URLs still send and receive fine as plain text - copy and paste.

Also: gif catalog search (needs an API key + egress; upload covers gifs today),
duress passcode, time-window availability, and the SQLite backend.
