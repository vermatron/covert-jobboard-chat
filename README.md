# Covert job-board chat

A fake job board (**cover**) that hides a covert 1:1 chat. Built for a Raspberry
Pi with the port exposed to friends. Implements OpenSpec change
`covert-jobboard-chat`.

## Layout

```
secret-keeper-ui/   React/Vite job board + hidden chat state machine
server/             Node service: static serve + WebSocket hub + auth + file store
server/inspector/   Internal read-only archive viewer (separate service, started by hand)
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
`ADMIN_PASSWORD` (the fixed admin login - set this; dev default warns if unset).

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

1. Open the site - it's just a job board.
2. Click the **`·`** dot in the footer copyright line **3 times** (within ~1.2s).
3. A passcode box appears (URL never changes).
   - **Guest**: enter a name + today's guest code → your private 1:1 chat.
   - **Admin**: click the faint `·` at the bottom of the box, enter the admin code
     → inbox of every guest thread.
4. The chat closes back to the job board on: tab close, minimize, switching tab,
   losing window focus, or 2 minutes idle - and needs the code again to reopen.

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
yet - you enter a nickname and can leave messages. When that person later
authenticates with the **same nickname** (+ the day's guest code), they resume
that exact thread and see everything you left. If a live thread for that
nickname already exists, + New just opens it instead of creating a duplicate.

## Archive & restore

The admin **Archive chat** button removes a thread from both sides (it vanishes
from your inbox and, if the guest is connected, they're dropped back to the job
board). Archiving **retains the data on disk** - it is not deleted.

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

## Composing, replying, copying

The composer is one component (`Composer.jsx`) used by both chats. Every control
in it except the text field is a **fixed 44px icon button** - photo, GIF, send -
and the field is the only thing that flexes. That is not styling: both chats used
to hand-maintain the same row ending in a text "Send" button, and on a phone in
portrait that button was pushed off the right edge, leaving the app's primary
action unreachable. Fixed squares plus one flexible field fits 320px with about
150px left for typing, and a long draft can no longer move anything.

**Reply to a message.** Tap the ↩ under a bubble, and the message you are
answering appears above the composer. Send, and your message carries a quote of
it: sender label, one line of the original text (or 📷 for a photo), and a
colored bar. Tap the quote and the thread scrolls to the original and flashes it
for a moment.

The quote is **built by the server from its own stored record**, not sent by the
client. Only the target's id travels on the wire, so a modified client cannot put
words in someone else's mouth, and the lookup is scoped to one thread - quoting
across threads is impossible by construction rather than by a check. The excerpt
is flattened to a single line and capped at 140 characters when it's written, so
the quote can never be longer than the reply. Cancelling a pending reply keeps
your draft text; only the quote goes.

Replies are ordinary messages in every other respect: they advance the 60-minute
session clock, they raise the green icons, and they reload after a restart. A
quote of a message that can't be resolved (an id from another thread, a corrupt
record) is **dropped, and the message still sends** - losing the decoration beats
losing what someone typed.

**Copy a message.** Every message with text has a copy control beside its
timestamp. When the text contains a URL it copies just the URL and shows 🔗;
otherwise it copies the whole message and shows ⧉. A tick confirms it worked.

Copy has to work on plain HTTP, which is how this runs on the Pi, and a non-HTTPS
origin isn't a secure context, so `navigator.clipboard` doesn't exist there at
all. `clipboard.js` therefore tries the async API when it's available and falls
back to an off-screen textarea with `document.execCommand('copy')`, restoring
focus afterwards. On the Pi the fallback is the only path, and it fires no `blur`
or `visibilitychange`, so copying never trips the away timer.

**Colors.** The chat overlay uses its own `chat.*` palette (dark panels, a blue
accent) defined next to the cover site's `alibaba.*` one in
`tailwind.config.js`. The two never mix: the job board keeps its orange, and the
accent is blue rather than green because green already means "there's something
waiting" on the cover site. Repainting the chat is therefore contained - every
`chat-` class lives under `src/covert/`.

## The phone keyboard

`position: fixed; inset: 0` is measured against the layout viewport, and the
layout viewport does not shrink when the software keyboard opens. Only the visual
viewport does. So on a phone the chat overlay stayed the full height of the
screen with a third of it behind the keyboard, the composer down there with it,
and Safari scrolled the document to drag the focused field into view - which
slid the whole fixed overlay up and left a band of the job board showing above
the keyboard.

`viewport.js` measures `window.visualViewport` instead and pins the overlay to
whatever is visible, so the composer sits on top of the keyboard. Two things back
that up. The document scroll is locked for as long as a chat is open, by pinning
the body rather than setting `overflow: hidden`: hidden stops the reader
scrolling but leaves a scroll container the browser is still free to move, and
the chase-the-focused-field scroll is that kind. And a chat-coloured backstop
sits behind the overlay, because the overlay is only as tall as the visible area
and the keyboard takes a moment to slide in; without it those pixels are the job
board. Closing the chat hands the cover site back the scroll position it had.

**The field is 16px.** Safari zooms the page when it focuses anything smaller and
does not zoom back out on blur, so one tap on the old 15px field left the chat
permanently wide, side-scrolling, and fixable only by pinching. The row was
re-measured at 320px with the bigger font: the field still gets about 150px.

**Send does not take focus.** The keyboard is up exactly as long as the field
holds focus, so `mousedown` is cancelled on the send button. The tap still
submits, focus never moves, and you can send one message after another without
tapping back into the field. It matters twice over, because the button disables
itself the moment the draft clears and focus on a disabling button falls to
`<body>`. The on-screen Enter key is covered too: both submit handlers refocus
the field.

The passcode card gets the same geometry, so it centres in the space above the
keyboard instead of hiding behind it.

## Attachments (images & gifs)

Both guest and admin can attach images with the **photo** button in the composer.
A gif is just an image file, so uploading a `.gif` you have always works - and
gifs sent that way join the local **gif catalogue** below, so nobody has to
upload the same reaction twice. There is still no Giphy/Tenor search, on purpose:
that would need an API key and phone home, breaking the self-contained posture.

- Allowed types: `png`, `jpeg`, `gif`, `webp`. Max **10 MB** per file.
- Bytes are stored locally in `server/data/blobs/` (already gitignored, never
  committed). The chat transcript stores only a reference, not the bytes.
- Blobs are **content-addressed and deduplicated**: the filename is the sha256
  of the bytes, so the same gif sent ten times is one file on disk. A reference
  therefore carries two ids - a per-send `id` (what 🗑 acts on) and a shared
  `blobId` (the bytes). This is what keeps a crowd-sourced catalogue from
  growing a copy per send.
- **Delete = archive**: either side can tap **🗑** on any attachment. It turns
  into a "removed" placeholder for everyone, but the blob is **never deleted
  from disk** - same retention rule as archived chats. Because one blob can now
  back many sends, archiving a send never touches bytes another send is still
  using.
- Long-press "Save image" is suppressed on the full-screen viewer. Treat it as a
  **deterrent, not a control**: a screenshot still works, and so does opening
  devtools. It's there so a resting thumb doesn't quietly drop a gif into the
  phone's camera roll.

Restore a deleted attachment (command-line only, like chat restore):

```bash
cd server
npm run chats restore-attachment <attachId>   # un-hide; reconnect chat to see it
```

## Gif catalogue

The chat keeps its own gif catalogue: files on the Pi, no external API, no key,
no egress. Any gif sent through the chat joins it, so the collection is
crowd-sourced by whoever is using the thing. Tap **GIF** next to the photo button
to browse and send one - picking from the catalogue sends a reference, so it costs
no upload and no second copy on disk.

Two sets, and they differ by **provenance, not secrecy**:

| Set | Who writes it | Who sees it |
| --- | --- | --- |
| `general` | anyone - every gif sent joins it | everyone, always |
| `curated` | admin only (composer tab, or the CLI) | the admin, plus a guest whose thread has it switched on |

**`curated` is not hidden and not access-controlled.** Say that plainly, because
the name invites the opposite reading. It's a second shelf the admin fills and
switches on when they want it, and that's all. Specifically:

- Both sets live in the same flat `blobs/` bag. A curated gif isn't
  distinguishable on disk from any other attachment, and set membership is a
  field in `gifs.jsonl`, never a directory.
- `/api/blob/<id>` is token-gated but **not set-scoped**. Any authenticated
  client that learns a `blobId` can fetch those bytes. Sets scope the *picker
  and the send path*, not the bytes.
- The catalogue is **global, not per-thread**. A gif one guest sends is offered
  to the next one. That's what crowd-sourcing costs, and it was accepted
  deliberately: if you wouldn't want it seen by another guest, don't send it.

Curated *writes* are admin-only server-side: a guest's contribution files to
`general` whatever their client claims. Only `image/gif` is catalogued at all -
a photo someone sent must never turn up in another guest's picker.

### Switching curated on for a thread

The admin's thread header has a **Curated on/off** toggle. It applies to **that
one thread**, takes effect live (the guest's extra tab appears and disappears
with no reload), and is refused from a guest socket - there is no guest-side
control, and the server has no code path for one.

It's **not a third clock** (see "Two clocks, and they are unrelated" above). It
isn't time-based at all - just a flag on the thread's metadata. So:

- it holds straight through the 2-minute away timer and every re-auth, because
  those hand you back the *same* thread;
- it survives a server restart, since it sits on disk with the rest of the
  session metadata;
- it **dies with the thread**. "New session" or **Archive chat** ends it, because
  a nickname has exactly one live thread and the flag stayed with the old one.
  No expiry timer, no cleanup step, nothing to remember to switch off.

Scoping is enforced on read *and* on write. A guest whose thread is off doesn't
receive the curated set at all - the key is absent from the payload rather than
present and empty, so their picker shows no seam - and a modified client that
sends a curated `gifId` anyway is refused server-side.

### Seeding a set (CLI)

Bulk curation is command-line only, like chat restore. Copy a folder of gifs onto
the Pi and point the importer at it; the files can live anywhere, since the
importer files them by record, not by moving them into a set directory.

```bash
cd server
npm run gifs -- list [set]                    # gifId, set, size, tags
npm run gifs -- import ./drop --set=curated   # hash, store and register a folder
npm run gifs -- move <gifId> curated          # move between sets
npm run gifs -- retire <gifId>                # withdraw from the picker
```

Mind the `--` and the `--set=` form: `npm run` swallows a bare `--set curated`.
Called directly (`node gif-cli.js import ./drop --set curated`) either form
works.

`import` is idempotent on bytes - re-running it writes no second file and no
second catalogue entry. Disallowed types and oversize files are skipped and
listed at the end. `retire` hides a gif from the picker and **keeps the bytes**:
every past send of it still renders, the same retain-never-delete rule as
everywhere else. The running server folds `gifs.jsonl` on every read, so
`move`/`retire` need no restart - reconnect the chat to refresh a picker that is
already open.

Keyword search is designed for but not built: every entry carries a `tags` array,
the fold already understands a `gif-retag` record, and the picker holds the search
box's slot open. See "Not yet".

## Full-screen media

Tapping any photo or gif in any thread opens it full screen. This used to be
gated on the thread's curated flag, which meant "can I tap this photo?" depended
on a switch the guest can't see, so the same photo was tappable or not for
reasons that looked like a bug. The viewer was always general-purpose; only the
gate was specific, so the gate is gone. Curated still does its real job, which is
which gif shelves the picker offers. The "removed" placeholder for an archived
attachment is never tappable - there is nothing behind it to show.

It's an **in-page overlay**, deliberately not the platform full-screen API and
not a new tab:

- The **URL never changes** - no new path, no `#hash`, no `window.open`. Not
  navigating is the entire point (see "Links in chat" under "Not yet" below).
- It fires **no request**: the overlay reuses the same `/api/blob/...` source the
  thumbnail already loaded.
- No download link, and long-press save is suppressed (deterrent only, as above).
- Close it with the ✕, the Escape key, or a tap on the backdrop.

**A long watch will still lock you out, and that's intended.** The viewer doesn't
suppress the idle timer and doesn't ping to keep the session alive. Watch a gif
loop for two minutes without touching anything and the client locks exactly as it
would anywhere else: viewer and chat close together, and you're back on the job
board. The idle timer is the primary deniability control, and a media viewer
isn't a good enough reason to poke a hole in it.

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

## Inspector (internal, read-only)

A second service that shows you **everything on disk** in a browser: every chat
including archived ones, every image, and the whole gif catalogue. It exists
because this app archives rather than deletes, so all of that is retained and
almost none of it was readable - `npm run chats show <sessionId>` needs a UUID
you have to find first and prints text with no pictures.

It is **not part of the app**. Separate process, separate port, started by hand.
It binds loopback by default and can be opened to your LAN, never to the
internet. The cover site does not link to it and the chat server does not know it
exists. Start it when you want to look at the archive, stop it when you're done.

```bash
cd server
ADMIN_PASSWORD='your-secret' npm run inspect     # http://127.0.0.1:8081
```

Config: `INSPECTOR_PORT` (default 8081), `INSPECTOR_HOST` (default `127.0.0.1`,
see below), `DATA_DIR` (must point at the live data directory - it will **not**
create one, and exits if `sessions.json` isn't there). Login is the same
`ADMIN_PASSWORD` as the admin inbox.

Running it from a different checkout than the live server? Point it at the real
directory:

```bash
DATA_DIR=/path/to/live/server/data ADMIN_PASSWORD='your-secret' npm run inspect
```

**It cannot write.** Not by policy - `server/inspector/readonly.js` subclasses
`FileStore`, `BlobStore`, and `GifCatalogue` and replaces each one's write
chokepoint with a throw, so `archive()`, `append()`, a reaction, a seen marker,
or a blob write all raise instead of touching your data. Reading a thread here
does not mark it seen and does not disturb the cover-site signals. The test that
guarantees this hashes every file in the data directory before and after using
every endpoint and asserts it is byte-identical.

What it shows that the app hides:

- **Chats grouped by person, not by session**: a nickname keeps one live thread,
  so someone you've talked to ten times is ten sessions with nine archived. Here
  they're one row, and their messages from every session are merged into one
  timeline ordered by timestamp, with a marker at each thread boundary.
- **Archived threads and archived attachments**, shown and labelled rather than
  hidden. A deleted image still renders, greyed, marked "removed".
- **Every blob, with provenance**: who sent it, when, in which thread, whether
  that send was deleted, and whether it's in the gif catalogue. Because blobs are
  content-addressed, one file can back many sends across many threads - this is
  the only place that's visible.
- **Unreferenced bytes**: blobs nothing points at any more. Nothing here ever
  unlinks, so they accumulate; this is what a future `prune-archived` would need
  to read before deleting anything.
- **Retired catalogue gifs**, which the picker will never offer you again.

It picks up writes from the running server without a restart, unlike
`npm run chats restore`.

It has **no** restore, un-archive, or delete - that stays in `npm run chats` -
and no link from the cover site. One password here opens every conversation ever
held, including ones both sides think are gone, which is why it reaches no
further than your own network and stays off unless you start it.

### Seeing it from your phone or laptop: `<pi-ip>:8081`

Set `INSPECTOR_HOST` and it works like any dev server on your wifi: type the
Pi's IP and the port into any browser in the house.

```bash
INSPECTOR_HOST=0.0.0.0 ADMIN_PASSWORD='your-secret' npm run inspect
```

It prints the addresses it can be reached on, so you don't have to look them up:

```
inspector (read-only) on http://0.0.0.0:8081
  reachable on this network at http://192.168.1.39:8081
  open to the local network: anyone on this wifi can reach the
  login page, and traffic is plain HTTP. Do not forward this port.
```

Binding your exact LAN address (`INSPECTOR_HOST=192.168.1.39`) is tighter than
`0.0.0.0`, because it listens on that one interface instead of every present and
future one. The cost is that `127.0.0.1` on the Pi itself stops working, and the
address changes if DHCP moves it.

Opening the bind removes the control that was keeping this off the network, so
three others take over:

- **A private caller is required.** Every request's source address must be
  RFC1918, link-local, or v6 unique-local; anything else gets 403 and a logged
  line. The check reads the socket, never `X-Forwarded-For`, so it cannot be
  faked with a header. A forwarded port or a misaimed tunnel therefore still
  cannot hand the archive to someone off your LAN.
- **The dev-default password is refused.** `INSPECTOR_HOST` with `ADMIN_PASSWORD`
  unset exits 1 instead of putting every conversation on the wifi behind a
  password that is published in this repo.
- **Loopback is still the default.** You have to ask for the open bind on the
  command line that starts it, every time.

What this does not give you is confidentiality on the wire. It is plain HTTP, so
anyone who can read your wifi traffic can read the archive as you browse it. That
is the same posture as the chat itself on the LAN. If that matters, use the SSH
forward below instead.

### Running it on the Pi

No build and no `npm install`. Its whole dependency closure is Node built-ins:
nothing pushes, so `ws` is never imported, and it serves its own HTML, so there
is no `dist/` to produce. A bare checkout of `server/` runs it.

Leave the running server's checkout alone and use a second worktree pointed at
the live data directory:

```bash
ssh pi@raspberrypi.local
cd ~/covert-jobboard-chat && git fetch origin
git worktree add ../inspector internal-inspector    # one-time
cd ../inspector/server
DATA_DIR=~/covert-jobboard-chat/server/data \
  INSPECTOR_HOST=0.0.0.0 ADMIN_PASSWORD='your-secret' npm run inspect
```

Then open `http://<pi-ip>:8081` from any device on the wifi. Ctrl-C when you're
done. Once this branch is on `main` the worktree is unnecessary: `git pull` in the
server checkout and `npm run inspect` picks up the default `DATA_DIR`.

Two things to get right. Run it as the **same user that owns `server/data`**, or
it cannot read the transcripts. And use the **same `ADMIN_PASSWORD` the server
runs with** - if that lives in a systemd unit or a pm2 ecosystem file, read it
from there rather than retyping it from memory, because a mismatch just looks
like a wrong password.

Do not put it in pm2 or a systemd unit. Being off unless deliberately started is
part of what makes it safe to have.

Prefer not to put it on the wifi at all? Drop `INSPECTOR_HOST` and forward the
port over SSH instead, which also encrypts it:

```bash
ssh -L 8081:127.0.0.1:8081 pi@raspberrypi.local     # keep this session open
```

Then the URL is `http://127.0.0.1:8081` on your own machine. This is the only
option that works from outside the house, and it needs no open port either way.

**Never forward port 8081 on the router**, and never put it behind the Cloudflare
Tunnel that fronts the chat. The chat is exposed on purpose and holds one
conversation; this port reaches every conversation the Pi has ever stored. The
private-caller check would refuse an internet client anyway, but do not make it
the only thing standing there.

## Tests

```bash
cd server && npm test   # store ordering/archive, code determinism, rate limit,
                        # 60-min window, blob guard + dedup, attachment/reaction
                        # tombstone fold, gif catalogue fold, curated scoping,
                        # reply quote snapshots,
                        # inspector grouping + read-only guarantee
```

The curated scoping and reply tests drive the real server over real WebSockets,
because what a caller may see or quote depends on their token, not on any one
module. The quote tests are there to pin the two things a unit test of `store.js`
alone would miss: that the snapshot comes from the stored record rather than the
sender's payload, and that a guest cannot quote a message in another thread.

What the server can't check is layout, so the UI side is verified in a browser at
320px and 390px portrait: the composer fits with nothing clipped, a reply
round-trips with its quote, tapping a quote jumps and flashes, a photo opens full
screen with curated off, and copy works on a non-secure origin (the
`execCommand` path, which is the one the Pi actually uses). The keyboard
behaviour is checked the same way, by shrinking `visualViewport` the way iOS does
and firing its `resize`: the chat ends where the keyboard starts, the send button
is above it, nothing but chat colour is behind it, the field keeps focus through a
send, every field is at least 16px, and the document underneath cannot scroll.
This repo has no UI harness to keep, so the walkthrough lives as a skipped test in
`server/test.js`, next to everything else that gets checked.

The inspector tests (`server/inspector/inspector.test.js`) spawn the real
inspector process against a seeded data directory and drive it over HTTP. The
load-bearing one hashes every file before and after using every endpoint and
asserts the directory is byte-identical, so "read-only" is checked by observation
rather than by reading the code.

## Deploy on the Pi (and the one real security control)

The app runs plain HTTP - passcode and messages are **cleartext on the wire**.
That's fine for LAN, but exposing the port to the internet means anyone on the
path can read everything. **Put it behind a Cloudflare Tunnel** - free HTTPS,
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

## Signal lamps in the footer

Two small dots in the bottom row of the job board - blue at the left edge, pink
at the right. Tap one and it glows for both of you. Tap it again and it goes
out. That is the whole feature: the cheapest thing you can say in this app.

Unlike everything else here, the lamps need **no passcode**. That is the point -
they exist for the gesture that isn't worth a conversation, and a passcode would
make it one. Which means, plainly: **anyone who can load the page can flip
them**, including a stranger who found the port. There is no ownership, so
either of you can also switch off a lamp the other one lit.

Off is a muted grey dot - findable if you know it's there, unremarkable if you
don't. On is a coloured dot with a halo and a slow pulse, meant to be caught out
of the corner of your eye. The tap target is 44px square around a 10px dot, so
it works with a thumb; the dot itself stays small enough to pass as footer
punctuation. The 3-click passcode trigger still sits between them and is
unaffected.

State gets around the way the unread signals do: the two bits are **injected
into `index.html` at serve time**, so a freshly loaded page makes no request to
find out. After that:

- tap -> one `POST`
- tab comes back to the foreground -> one `GET`
- page sitting in the background -> nothing at all

There is no timer and no polling. A page you left open and never touched will go
stale until you touch it, which was the accepted trade for a cover site that
never phones home on its own.

On disk, `server/data/lamps.json` holds current state and
`server/data/lamps.jsonl` is an append-only log of every transition. A log row
is `{ lamp, on, ts }` and nothing else - no IP, no user agent, no fingerprint.
Either of you can flip a lamp without identifying yourself, and the log is safe
to read out loud: it says a lamp changed, never who changed it. A tap that
changes nothing isn't logged, so the log reads as a history rather than a stream
of duplicates.

Read it back on the Pi:

```bash
cd server
npm run lamps           # current state of both lamps
npm run lamps log       # transitions, newest first
npm run lamps log 200   # more of them
```

The endpoint behind the lamps (`/api/prefs`) is the **one unauthenticated route
in the service**, and it is made uninteresting rather than hidden: it carries two
booleans that are already in the markup of any page you loaded, names no lamp or
colour or person, 404s any key that isn't one of the two, and is rate limited to
30 writes a minute. There is no path from it to a thread, a transcript, a token,
or a nickname - `lamps.js` shares no state with the chat at all.

## Secrecy model - be clear-eyed

Everything except the tunnel is **deniability, not security**: 3-click trigger,
no URL change, date-formula passcode, wrong-code-looks-like-404, chat endpoints
404 without a token. A determined attacker who guesses the date formula could
still get in over an exposed port; rate limiting (5/min) slows brute-force. The
passcode is a swappable `computeCode(date)` - upgrade to HMAC-with-shared-secret
in `auth.js` when you want real resistance, no other changes needed.

The **one exception to "everything 404s without a token"** is `/api/prefs`, the
footer lamps. It answers anonymous requests on purpose. What it can tell a
stranger is the same two booleans already sitting in the markup of the page they
just loaded, and what it lets them do is turn a dot on. Everything else still
404s.

## Not yet (by design)

**Links in chat, as links.** URLs are styled like links and are **not**
clickable, on purpose: tapping one navigates away from the page, which trips the
2-minute away timer, closes the overlay, and discards the token. A feature whose
main effect is to end your session isn't worth it. The 🔗 control beside the
timestamp copies the URL instead, which is the supported way to open one - paste
it wherever you like. There is no `<a>` anywhere inside the chat, and
`MessageBubble.jsx` says so in a comment, because wrapping that styled span in an
anchor is exactly the "fix" someone will reach for.

The full-screen viewer is the counter-example that proves the rule. Media *can*
be opened full screen precisely because doing so never navigates: it's a React
overlay in the same page, the URL is untouched, and closing it leaves you exactly
where you were. Anything that can be built without leaving the page is fair game;
anything that leaves the page ends the session.

**Gif catalogue search.** The one gif gap left. Tags are already on every entry
and the picker already reserves the search box's slot, so this is local work over
`gifs.jsonl` - not blocked on an API key or any egress, unlike the Giphy/Tenor
search that was ruled out. When it lands it must be scoped to the sets the caller
can already see, and must never report that matches exist in a set they cannot.

Also: duress passcode, time-window availability, and the SQLite backend.
