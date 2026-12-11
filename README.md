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
4. The chat closes back to the job board on: tab close, 15 seconds minimized, on
   another tab or with the window out of focus (this one also reloads the
   homepage), a lost connection, or 2 minutes idle - and needs the code again to
   reopen. Two exceptions, both in `awayHold.js`: the 15 seconds are not counted
   while a note is being recorded or uploaded with the page showing, or while
   the camera or photo picker opened by the attach button is up; and the 2
   minutes are not counted while a note is being recorded, uploaded or played.
   A locked phone stops a recording, so it is 15 seconds like any other absence.

## How the pieces connect

- **Star topology**: one admin (you) is the hub; each guest has a private thread
  and can't see other guests. Guests are keyed by the **nickname** they type.
- **Two clocks, and they are unrelated.** Don't conflate them:
  - **Auth lifetime - 2 minutes** (`useCovert.js`, `IDLE_MS`/`AWAY_MS`).
    Client-side. Idle, blur, hidden tab, or close and the overlay shuts and the
    in-memory token is gone. You retype the passcode. This is the primary
    deniability control.
  - **Session lifetime - 1 day** (`store.js`, `RESUME_WINDOW`). Server-side.
    How long the server will hand your thread back when you re-auth with the
    same nickname. Unread admin messages extend it to 2 days.

  So the away timer can throw you back to the job board twenty times an hour and
  you still resume the same conversation each time. Presence counts as activity:
  authenticating or connecting a socket advances the 1-day clock, so a thread
  you're sitting in quietly doesn't age out from under you. "New session" starts
  fresh and archives the previous one, so a nickname normally has exactly one
  live thread - the one exception is a thread the admin restored by hand, which
  survives (see [Archive & restore](#archive--restore)). Either way the guest
  only ever resumes the newest one and is shown no choice.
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

Restore is the other half, and it does two jobs: it brings a thread back into your
inbox, and it hands that conversation to the guest to read. Archive undoes both.

### The history panel

Past conversations live behind **three taps on the `·`** in the thread header -
the same gesture as the footer dot on the job board. It opens everything one
person has ever had, live and archived together, newest first. It is scoped to
that person: the server derives who they are from the open thread's sessionId, so
no nickname travels for the lookup and there is no global list of everybody.

A labelled "History" button was the first version and it was the one control in
the overlay that said out loud what the app is for - everything else in that
header reads as ordinary chat furniture. The overlay is already behind a
passcode; the dot is for the phone that is already unlocked and in someone else's
hand.

A row is identified the way a human remembers a conversation, not by its uuid:

```
Yesterday                      ARCHIVED        [ Restore ]
9:12 PM - 10:40 PM · 24 messages
Kim: ok talk tomorrow
```

The day, the span it ran, how many messages, and the last thing said. Two
conversations on the same afternoon are told apart by the span, which is exactly
what the CLI's single last-activity stamp cannot do. The sessionId travels in the
payload as the handle for open/restore/archive and is never drawn.

Each row carries the one action its state allows: **Restore** on an archived
thread, **Archive** on a live one. Tapping the row body opens that thread to
read.

### Opening an archived thread

You can read one, and only read it. There is no composer, no ⊕ reaction button
and no 🗑 on attachments, and the server refuses `send`, `react`,
`archive-attachment` and `curated` on an archived session regardless of what a
client asks for. Reactions already on the messages still render - they are part
of the transcript. Reading also moves no clocks: `markAdminSeen` no-ops on an
archived thread, so the guest never learns you went looking.

### What restoring changes

Restore stamps the session `restoredAt`, and that stamp does three things:

- **It shares the conversation with the other person.** A restored, un-archived
  thread is one the guest can read - see [What the guest sees](#what-the-guest-sees).
  This is the only admin action that deliberately shows up on her screen, so the
  panel says so on the row and in its header before you press anything.
- **The guest's next "new session" does not archive it.** The supersede loop skips
  restored threads, so only the un-restored live thread is retired. A deliberate
  act outranks an automatic one - otherwise an ordinary sign-in would silently
  undo your restore. This is why one nickname can legitimately hold two live
  threads, and the admin inbox marks the restored one.
- **Nothing that predates the restore counts as new activity.** An old unread
  message does not make the thread resumable again (the guest finished that
  conversation; she should not be handed it back), and it does not light the
  search or briefcase icon on the cover job board. Without that last rule,
  reading history would turn a signal green for every stranger who loads the job
  board.

Send a message in a restored thread and the last two lift: it behaves like any
other thread from then on. Archiving it again clears the stamp entirely, which
also un-shares it.

None of this touches the 1-day window, so a restore inside the window is an
undo: an archive you didn't mean hands the thread straight back.

### What the guest sees

Her side is amnesiac by default. She resumes one thread and every older
conversation is invisible to her, which is most of the deniability story - and
also means she cannot answer something said last Tuesday. Restore is how you hand
one back.

An unlocked conversation appears **in her own chat, above today's messages, in
the same scroll**, separated by a heading with the day it happened (the time span
too, when two of them fall on the same day). Not a second screen and not a
history list: one timeline, oldest first. If she is sitting in the chat when you
restore it, it turns up while she watches; **Archive** takes it back off the same
way.

The heading arrives on its own, with a **Show conversation** control under it.
Its messages are fetched only when she taps that, a page at a time like today's
thread, so handing back a long conversation full of photos costs her nothing
until she reads it.

Old messages are read-only in place. No ⊕ and no 🗑 - but she can **quote** any
of them, and that reply lands in **today's** thread with the quote attached.
Tapping the quote scrolls up to the original, paging in whichever thread holds
it first if that part is not loaded yet.

So every guest write still goes to exactly one thread, which is what keeps
one-live-thread, the unread clocks, and the cover-site signals honest. The
widening is only on the read side: the server builds the list of threads a reply
may quote from her own token, so it can never be pointed at anyone else's
conversation. Reading unlocked history moves no clock on the thread being read and
lights nothing on the job board.

### The CLI, still there

Useful when you'd rather not open the overlay at all, and as the fallback if the
UI won't load. Run on the Pi against the same `DATA_DIR`:

```bash
cd server
npm run chats list [nickname]     # list archived chats
npm run chats show <sessionId>    # print an archived chat's messages
npm run chats restore <sessionId> # un-archive: chat returns to the inbox
```

`npm run chats restore` writes straight to disk behind the running process, so
restart the server afterwards to make it reload metadata. Restoring from the
panel needs no restart.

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

Replies are ordinary messages in every other respect: they advance the 1-day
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

## Voice and video notes

Both sides can record a note in the page and send it. There is no extra button:
while the draft is empty, the send button's slot shows a **microphone**. Tapping
it swaps the composer row for the recorder, with **Voice** and **Video** tabs.
Record, stop, listen back, then send or discard.

Recording needs **HTTPS** (see Deploy below). Browsers only hand out the camera
and microphone on a secure page, so on `http://<pi>:3000` the microphone is not
drawn and the slot is the send button it always was. Notes other people sent
still play there.

- **Length**: 3 minutes for a video note, 10 minutes for a voice note. Both are
  longer than the 2-minute idle lock, so the idle clock does not run while a
  note is being recorded, uploaded or played, and starts again from zero when
  that ends.
- **Size**: up to 150 MB per recording. The recorder asks for about 1 Mbit/s, so
  a full-length video note is normally near 24 MB and a voice note near 5 MB.
- **Format**: whatever the recording browser can produce that the most devices
  can play: H.264/AAC mp4 where available, otherwise webm (ogg for Firefox
  voice). An iPhone older than iOS 17.4 cannot play webm; the bubble says
  "Can't play" there instead of failing silently.
- **Sending** shows how much of the note has uploaded, as a percentage and a
  bar. A recording is megabytes over a phone's uplink, and a bare "Sending…"
  looks like a hang.
- **Full screen**: a video note has an expand button next to its time. It is
  the same player restyled as an in-page overlay, like the photo viewer, so
  playback carries on through the switch and it goes away with the chat when
  it locks. It is not the browser's native fullscreen, which would bring back
  the system controls and their Download item.
- **Camera and microphone are on only while recording** (video also shows a
  live preview first). Stop, discard, send, switching apps, and the chat locking
  all release them. Locking mid-recording sends nothing.
- **Nothing is saved to the device.** A note is fetched on tap with the token in
  a header, held in memory, and played from there. The server sends it
  `no-store` and refuses a recording over a `?token=` URL, so no link to one
  exists to copy, cache or paste. The player has no download item, no
  picture-in-picture and no casting. Same caveat as the image viewer: this is a
  **deterrent, not a control**. A screen recording still works.
- **At rest**: recordings live in `server/data/blobs/` next to the images,
  unencrypted, and follow the same rules: 🗑 archives the send and the bytes
  stay on disk. They get no thumbnails and never join the gif catalogue.

The recorder and the player are both in `secret-keeper-ui/src/covert/media.jsx`,
which opens with the three rules above and why each exists.

### Thumbnails

Every blob gets two webp renditions next to it in `data/blobs/thumbs/`: `sm`
(200px longest side, for the gif picker) and `md` (480px, for chat bubbles),
plus a `<blobId>.json` holding the original's displayed `{ w, h }`. Gifs
become animated webp, so they still move. Asking for one is
`/api/blob/<id>?token=…&size=sm|md`. If the rendition isn't built yet, or the
size isn't one of those two, the original is served. The full-screen viewer
always gets the original.

New uploads are rendered in the background, one at a time, after the upload
returns. To build renditions for blobs from before this existed (safe to run
while the server is up, and safe to re-run):

```bash
cd server
npm run thumbs
```

Thumbnails are derived data. Deleting `thumbs/` loses nothing, and
`npm run thumbs` rebuilds it. A rough idea of the savings: a 3 MB phone photo
becomes about 50 KB at `md`, and a 3 MB reaction gif becomes a few hundred KB
at `sm`.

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

- it holds straight through the away timer and every re-auth, because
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

A reaction is deliberately **not** a message. It doesn't advance the 1-day
session clock and doesn't flip the green icons, so a stale thread can't be kept
alive, or a signal raised, by tapping an emoji.

## Effects and shared things

The composer's "+" opens a sheet above it. GIFs are its first tab (the GIF
button it replaced), and the rest are these.

**Effects.** Pick Confetti or Hearts and a chip appears above the field; the
next text message carries it (`effect` on the `send` frame, stored on the record
only when it is one of those two). It plays once over the thread when the
message is first seen: on arrival if the chat is open, otherwise the next time
the thread is opened, and then only for the newest unseen one so a backlog does
not stack. The sender sees it once too. Which ones have played is kept in
memory, never in storage; the sparkle on the bubble replays it. With "reduce
motion" on it is a brief still burst.

**Shared things** are messages whose body is a small widget. The server
validates each one and is the only authority on its state; what either side
does to one is an append-only `widget-event` row folded on read, like a
reaction. A valid action counts as activity from that side, so it lights the
unread signal on the cover site the way a message does ("your move").

- **Countdown**: a title (up to 80 characters) and a moment up to five years
  ahead. Both sides see the time left, ticking, and "It's here" at zero.
- **Question**: the question of the day (one per thread per day, picked by the
  New York date from the list in `server/questions.js`) or one typed in (up to
  200 characters). Each side answers once, in up to 500 characters, and an
  answer is final. Neither sees the other's until both have answered: the
  other side's text is held back on every path a message leaves the server by,
  and only the fact that they have answered is sent.
- **Tic-tac-toe**: whoever starts it is X and moves first. Turn order, taken
  cells and the end of the game are enforced on the server.

Archived threads and the past threads handed back to a guest show these without
controls. `npm run chats -- show <id>` prints a widget as `[kind: title]` and,
like any reader without a side, never an unrevealed answer.

## Housekeeping: moving things out of `server/data` (and back)

Two tasks shrink `server/data` without deleting anything. Both move files into a backup folder and write a log of what went where, and a third task moves them back. Stop the server first: it keeps `sessions.json` in memory and would write moved chats straight back on its next save. The CLI refuses to run while something is listening on `PORT`, unless you pass `--force`.

```bash
cd server
npm run backup-media                         # non-gif media no unarchived chat uses
npm run backup-chats                         # archived chats: transcript + sessions.json entry
npm run backup-restore                       # everything in server/backups goes back
npm run backup-restore -- --user=tt          # only tt's chats, plus the media they use
npm run backup-restore -- <run-or-root>... --user=tt,sam   # from specific backup locations
npm run backup-media -- --dry-run            # any task: list what would move, change nothing
npm run backup-chats -- --to=/mnt/usb/bk     # backup root (default $BACKUP_DIR or server/backups)
```

- **What `backup-media` moves:** `png`, `jpg` and `webp` blobs that no unarchived session's transcript names and the gif catalogue doesn't list. Each one takes its thumbnails from `blobs/thumbs/` with it, and restore brings them back together. Gifs never move. A photo deleted with 🗑 in a live chat counts as still used, because `restore-attachment` can bring it back. If `sessions.json` is missing or doesn't parse, the run stops: otherwise every photo would look unused.
- **What `backup-chats` moves:** every archived session's `<id>.jsonl`, plus its `sessions.json` entry. The full entry goes into the log, and the untouched `sessions.json` is saved alongside it as `sessions.before.json`.
- **Where things go:** each run creates its own `<task>-<timestamp>/` folder. Files keep their `server/data`-relative path under `files/`, and `moved.json` lists each one's `from`, `to`, size and time. The log is rewritten after every move, so an interrupted run still describes what it did. `server/backups/` is gitignored, since it holds the same real messages as `server/data/`.
- **Restore:** give it run folders, backup roots, or a mix (default: the backup root). With `--user`, a chat is that person's if its logged entry names them, and a photo is theirs if one of their transcripts references it. Those transcripts can already be in `server/data` or be coming back in the same run. Restored chats come back archived, as they left, so you reopen one from the history panel. Nothing in `server/data` is overwritten: a file already there, or a session id already in `sessions.json`, is skipped and stays in the backup. `moved.json` is never edited. Instead, each run folder a restore used gets a `restored-<timestamp>.json` next to it.

## Tests

```bash
cd server && npm test   # store ordering/archive, code determinism, rate limit,
                        # 1-day window, blob guard + dedup, attachment/reaction
                        # tombstone fold, gif catalogue fold, curated scoping,
                        # reply quote snapshots, restore/supersede + history rows,
                        # unlocked history on the guest side
```

The curated scoping and reply tests drive the real server over real WebSockets,
because what a caller may see or quote depends on their token, not on any one
module. The quote tests are there to pin the two things a unit test of `store.js`
alone would miss: that the snapshot comes from the stored record rather than the
sender's payload, and that a guest cannot quote a message in another thread. The
unlocked-history tests are two sockets at once for the same reason: unlocking is
an admin gesture on a session the guest is not sitting in, so what has to be
checked is what arrives on the socket that did not ask.

What the server can't check is layout, so the UI side is verified in a browser at
320px and 390px portrait: the composer fits with nothing clipped, a reply
round-trips with its quote, tapping a quote jumps and flashes, a photo opens full
screen with curated off, and copy works on a non-secure origin (the
`execCommand` path, which is the one the Pi actually uses). The history panel and
the guest timeline were walked the same way, two pages side by side - three taps
on the dot opens the panel and one tap opens nothing, an unlocked conversation
appears above today's while the guest is looking at it, an old bubble offers reply
but no reaction, and quoting one puts the reply in today's thread. Two real
defects came out of that pass and neither would have shown up in Node: an archived
thread still drawing a ⊕ that would throw on tap, and Restore leaving the panel
open over the very thread it had just opened. The keyboard
behaviour is checked the same way, by shrinking `visualViewport` the way iOS does
and firing its `resize`: the chat ends where the keyboard starts, the send button
is above it, nothing but chat colour is behind it, the field keeps focus through a
send, every field is at least 16px, and the document underneath cannot scroll.
This repo has no UI harness to keep, so the walkthrough lives as a skipped test in
`server/test.js`, next to everything else that gets checked.

## Deploy on the Pi (and the one real security control)

The app itself speaks plain HTTP - passcode and messages are **cleartext on the
wire**. That's fine for LAN, but exposing the port to the internet means anyone
on the path can read everything, and voice and video notes cannot be recorded at
all without HTTPS. So something in front of it has to terminate TLS. Two free
ways, neither needing a code change:

**Caddy + a DuckDNS name** (what the Pi runs now). Forward ports 80 and 443 on
the router to the Pi, then:

```bash
sudo apt install -y caddy
# /etc/caddy/Caddyfile:
#   yourname.duckdns.org {
#       reverse_proxy localhost:3000
#   }
sudo systemctl reload caddy
```

Caddy gets a Let's Encrypt certificate and renews it by itself. The DuckDNS
updater has to keep running, since renewal reaches the Pi through that name.
Once HTTPS works, remove any router forward to the app's own port: while it is
open, the cleartext site is still reachable from outside, and a direct caller
can fake the `X-Forwarded-For` header the passcode rate limit keys on.

Two hardening changes sit behind that. `X-Forwarded-For` is now believed only
when the connection itself comes from loopback (a reverse proxy or tunnel on the
same machine, as above); from anywhere else the socket address is the rate-limit
key, so a direct caller cannot pick a new key per request. And a JSON body that
is not an object (`null`, an array, a bare string) is read as an empty one, where
`null` used to throw and crash the process. Bodies over 64 KB are read as empty
too.

**Cloudflare Tunnel** - hides your home IP and needs no port-forwarding:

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
in the service**, and it is made uninteresting rather than hidden: it carries three
booleans that are already in the markup of any page you loaded, names no lamp or
colour or person, 404s any key it doesn't know, and is rate limited to 30 writes
a minute. The lamps themselves have no path to a thread, a transcript, a token,
or a nickname - `lamps.js` shares no state with the chat at all. The one thing
on this endpoint that does reach a thread is the cover tap, below. Even that
lights no icon: a tap moves no clock, so it is only seen when the chat is next
opened.

## Red header

Tap the search button (magnifying glass, top right) **three times inside 1.2
seconds** and the header turns red - for everyone, on every device. It stays red,
across reloads and server restarts, until somebody does the same triple tap
again. A single tap does nothing, same as before.

It is a third bit on the lamp store above and behaves exactly like a lamp: no
passcode, no ownership, injected into the page as `x-e`, written with `POST
/api/prefs {"k":"e","v":true|false}`, and logged in `lamps.jsonl` as
`{ lamp: "red", on, ts }`. `npm run lamps` shows it on its own line.

## Cover taps

Two of the filter chips on the job board answer a **double tap** (two taps
inside 400ms). Double tap **All** and a short line of love appears in her
thread, from her side. Double tap **Remote** and one appears from the admin's
side. A single tap does nothing, same as every other chip. The chip darkens for
a moment so you know the tap registered; it does not tell you what came of it.

Like the lamps, it needs **no passcode** - it is for the moment before you
would bother signing in - and it rides the same endpoint: `POST /api/prefs` with
key `f` (All, speaks for her) or `g` (Remote, speaks for the admin) and `true`.
The server answers with the lamp state **before it attempts the write**, so the
response is identical in content and in timing whether the line was written,
dropped for want of a thread, or refused by a limiter. From outside it cannot be
told apart from a lamp flip.

"Her" is the nickname in `SIGNAL_NICKNAME`, the same one the unread signals
watch. The line is not fixed: the server picks one at random per tap from a
short built-in list (`I love you`, `Love you`, `Miss you. Love you`, and a few
more). `TAP_TEXT` replaces the list, with variants separated by `|`; each is
trimmed and cut to 500 characters:

```bash
SIGNAL_NICKNAME=her TAP_TEXT="I love you|Love you|Thinking of you" npm start
```

What the other person sees: an ordinary bubble, in the usual place, with a small
italic **from the front page** under it in both chats. That label is deliberate.
Every other message here is from someone who signed in; this one is from whoever
tapped a chip, and the transcript says so rather than letting it pass as
signed-in.

What it deliberately cannot do:

- **Choose words.** The request carries a key and `true`, nothing else. The
  text, and the pick between variants, are the server's.
- **Pick a thread.** No session id or nickname is accepted from the request, and
  none is sent back. It goes to her thread and nowhere else.
- **Create a thread, or reach an old one.** It only lands in a thread she could
  resume right now. With none, the tap is dropped; there is no fallback to an
  older thread in the inbox. An anonymous request cannot make the store grow a
  session.
- **Move a clock.** The line is appended and nothing else changes: not the
  thread's activity time, not the last-message times, not a seen marker. So a
  tap cannot keep a thread resumable past its window, cannot bring a quiet one
  back, and lights **no unread icon** on the cover site.
- **Read anything.** The answer is the lamp state and nothing more.
- **Pass as a signed-in message.** The record is stamped `via: 'cover'` and the
  label above is printed for it.

The icon is left dark on purpose. If a tap lit one, any stranger could tap,
reload, and learn that the designated guest has a thread and whether someone is
sitting in it.

It is limited to **4 taps per client per minute** and **20 per hour overall**.
The per-client key is an IP (see the deploy section for when the proxy header is
believed); the hourly ceiling is what no amount of lying gets around. Over a
limit the tap is dropped without a word, not 404ed, because a 404 would be the
one answer that says "you have done this too often".

What it gives up: it is the only path from an anonymous request to a transcript.
Anyone who finds the gesture can add that one marked line, a few times an hour
(20 at most). They cannot write anything else, read anything, or learn anything
from the response. The cost of the missing icon falls on the two of you: **a tap
is only seen the next time the chat is opened, or at once if it is already
open.** Nothing on the cover site tells her it happened. A double tap is also an
easier accident than the triple tap used for the red header and the passcode, so
a stray pair of taps on a chip can send one, and there is no undo from the page.

## Cover notes

Three taps on the **Rolefinder** name in the footer open a small box: a text
area, a code field, a **Send** button and an unlabelled dot under them. It sends
one typed message into the designated guest's thread without opening the chat,
and shows nothing back. It only opens from the bare cover site, never over the
passcode or an open chat.

The dot is the same switch as on the passcode card. **Off**, the note goes from
her to the admin and needs today's guest code. **On**, it goes from the admin to
her and needs the admin password.

Unlike a tap, it is **not anonymous**, and it grants nothing a sign-in would
not. It posts to the same two routes sign-in uses (`/api/auth` and
`/api/admin/auth`, with `text` in the body), under the same **5-per-minute**
limiter, and a wrong code or an empty message is the same 404. A wrong code
here spends the same budget, so the box is not a second door to guess the code
through. No token is issued and nothing is read; the answer is an empty object.

The message is an ordinary one: no `via` mark, no "from the front page" label,
because it was proved the same way every other message was. It lights the unread
icons like any typed message, and it may create her thread if she has none (it
uses her resumable thread, else her newest one in the inbox, else a new one).
Text, trimmed and capped at 4000 characters, or one voice note; no pictures,
video, quote or gif. For a voice note the microphone in the box swaps the text
area for the chat's recorder (voice only). The recording is the body of the
request to the same route, with the code in the `Authorization` header, and the
code is checked before any of it is read. A wrong code keeps the take for
another try. A cover voice note is capped at 25 MB (ten minutes of voice is
about 5 MB) and at 30 an hour across everyone, since all it takes to send one
is the day code. The
admin's note also counts as an admin login for the last-seen timestamp.

The box is a view like the chat, so the same two clocks apply: two minutes idle,
fifteen seconds away (which also reloads the homepage), and it closes back onto the cover site, as it does after a
successful send. A failed send keeps the typed words in the box.

What it gives up: a message box now exists on the cover site for anyone who
triple-taps the footer name, which is one more thing a curious visitor can
stumble on. It tells them nothing and does nothing without a code.

## Secrecy model - be clear-eyed

Everything except the tunnel is **deniability, not security**: 3-click trigger,
no URL change, date-formula passcode, wrong-code-looks-like-404, chat endpoints
404 without a token. A determined attacker who guesses the date formula could
still get in over an exposed port; rate limiting (5/min) slows brute-force. The
passcode is a swappable `computeCode(date)` - upgrade to HMAC-with-shared-secret
in `auth.js` when you want real resistance, no other changes needed.

The **one exception to "everything 404s without a token"** is `/api/prefs`, the
footer lamps and the cover taps. It answers anonymous requests on purpose. What
it can tell a stranger is the same booleans already sitting in the markup of the
page they just loaded, and what it lets them do is turn a dot on - or, through
a cover tap, add one marked line from a short server-side list to her thread
(see "Cover taps"). A tap raises no unread icon, so it cannot be used to probe
for her thread. It cannot read a thread or write anything else. Everything else
still 404s. The cover notes box is not an exception: it goes through the two
auth routes and 404s without the right code (see "Cover notes").

## Not yet (by design)

**Links in chat, as links.** URLs are styled like links and are **not**
clickable, on purpose: tapping one navigates away from the page, which trips the
15-second away timer, closes the overlay, and discards the token. A feature whose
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
