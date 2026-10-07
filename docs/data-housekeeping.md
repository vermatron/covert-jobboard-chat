# Backing up and restoring chat data

This guide shows how to free space in `server/data` by moving old photos and archived chats into a backup folder, and how to bring them back for everyone or for one person. Nothing is ever deleted. Every move is written to a log, so you can always see where a file went and put it back.

It is for whoever runs the server (on the Pi or locally) and has a shell in the `server/` directory.

## Contents

- [What the three commands do](#what-the-three-commands-do)
- [Before you start](#before-you-start)
- [Move unused photos out](#move-unused-photos-out)
- [Move archived chats out](#move-archived-chats-out)
- [Restore](#restore)
- [Reading the logs](#reading-the-logs)
- [Options](#options)
- [Troubleshooting](#troubleshooting)

## What the three commands do

| Command | Moves | Leaves in place |
|---|---|---|
| `npm run backup-media` | `png`, `jpg` and `webp` files in `data/blobs/` that no unarchived chat uses, plus each one's thumbnails in `data/blobs/thumbs/` | every gif, anything in the gif catalogue, and any photo an unarchived chat references (including photos deleted with 🗑, which can still be restored) |
| `npm run backup-chats` | each archived chat's transcript (`<sessionId>.jsonl`) and its entry in `sessions.json` | unarchived chats |
| `npm run backup-restore` | files from one or more backups back into `data/`, for everyone or only for the people you name | anything that already exists in `data/` |

```mermaid
flowchart LR
  data["server/data"]
  run["server/backups/&lt;task&gt;-&lt;timestamp&gt;/<br/>files/ + moved.json"]
  data -- "backup-media<br/>backup-chats" --> run
  run -- "backup-restore<br/>(optionally --user)" --> data
```

The two backup commands are independent and can run in either order. `backup-media` only looks at unarchived chats, so a photo used only by an archived chat counts as unused.

## Before you start

1. **Stop the server.** It keeps `sessions.json` in memory and rewrites it on every change, so it would put moved chats straight back. All three commands refuse to run while something is listening on `PORT` (default 8080). If you use `pm2`, run `pm2 stop <name>`. With systemd, run `sudo systemctl stop <unit>`.
2. **Go to the server directory:**

   ```bash
   cd server
   ```

3. **Check where the data and backups are.** Run the command with no task to see the paths it will use:

   ```bash
   node backup-cli.js
   ```

   The last two lines show the resolved paths:

   ```
   DATA_DIR   = /home/pi/covert-jobboard-chat/server/data
   BACKUP_DIR = /home/pi/covert-jobboard-chat/server/backups
   ```

   By default, backups go to `server/backups/`, which git ignores. To use another location, such as a USB drive, set `BACKUP_DIR` or pass `--to=<dir>`.

> **Note:** `npm run` swallows flags unless they come after `--`. Write `npm run backup-media -- --dry-run`, not `npm run backup-media --dry-run`.

## Move unused photos out

1. Preview the move. A dry run changes nothing:

   ```bash
   npm run backup-media -- --dry-run
   ```

   ```
   Would move 4 file(s):
     blobs/3f9a…c1.jpg  412k
     blobs/thumbs/3f9a…c1.sm.webp  6k
     blobs/thumbs/3f9a…c1.md.webp  21k
     blobs/thumbs/3f9a…c1.json  0k

   Kept in place: referenced 14, catalogued 3, gif 27, other 0
   ```

   Each photo is listed with its thumbnails (`.sm.webp`, `.md.webp` and `.json` under `blobs/thumbs/`), which move with it. Restore brings them back together.

   `Kept in place` explains why everything else stays: `referenced` means an unarchived chat uses it, `catalogued` means the gif catalogue lists it, and `other` covers temporary uploads and files the command doesn't recognise.

2. Run it:

   ```bash
   npm run backup-media
   ```

   The last line of the output gives the log path:

   ```
   Log: /home/pi/covert-jobboard-chat/server/backups/media-2026-10-07T16-09-00-461Z/moved.json
   ```

If nothing qualifies, you see `Nothing to move; no backup folder created.` and no folder is made.

## Move archived chats out

1. Preview the move:

   ```bash
   npm run backup-chats -- --dry-run
   ```

   ```
   Would move 1 chat(s):
     4b057c1c-0796-4b9a-8f3b-8c29e31ebced  tt  1k

   Kept in place: liveSessions 5
   ```

   A chat that was archived before anyone typed shows `(no transcript, metadata only)`. For those, only the `sessions.json` entry moves.

2. Run it:

   ```bash
   npm run backup-chats
   ```

The moved chats disappear from the admin's history panel. The run folder also holds `sessions.before.json`, an untouched copy of `sessions.json` from before the run.

## Restore

Restore reads the `moved.json` logs and moves files back to their original paths. You can point it at:

- nothing, which uses the whole backup root (`server/backups/` or `BACKUP_DIR`)
- one or more run folders, such as `backups/chats-2026-10-07T16-16-52-329Z`
- one or more backup roots that contain run folders
- any mix of these

Always preview first with `--dry-run`.

### Restore everything

```bash
npm run backup-restore -- --dry-run
npm run backup-restore
```

### Restore one person

```bash
npm run backup-restore -- --user=tt --dry-run
npm run backup-restore -- --user=tt
```

```
Restored 5 item(s) for tt:
  chat   4b057c1c-0796-4b9a-8f3b-8c29e31ebced  tt
  media  blobs/f0ad…aa.png
  media  blobs/thumbs/f0ad…aa.sm.webp
  media  blobs/thumbs/f0ad…aa.md.webp
  media  blobs/thumbs/f0ad…aa.json

Restored chats come back archived - reopen one from the history panel. A restored-<time>.json log sits next to each moved.json used.
```

With `--user`, a chat comes back if its logged session entry belongs to that nickname. The match ignores case, so `--user=TT` and `--user=tt` are the same person. A photo comes back if one of that person's chats references it. The chat can already be in `data/` or come back in the same restore. Other people's photos stay in the backup.

For several people, separate the names with commas or repeat the flag:

```bash
npm run backup-restore -- --user=tt,sam
npm run backup-restore -- --user tt --user sam
```

### Restore from specific locations

List the locations before the flags:

```bash
npm run backup-restore -- backups/media-2026-10-07T16-16-52-250Z backups/chats-2026-10-07T16-16-52-329Z --user=tt
npm run backup-restore -- /mnt/usb/old-backups --user=sam
```

### After a restore

- Restored chats are still archived, the way they left. To reopen one for the guest, open the admin history panel and restore it there.
- Nothing is overwritten. If a file is already in `data/`, or a session id is already in `sessions.json`, the item is reported under `Skipped` and stays in the backup. This makes it safe to run the same restore twice.
- `moved.json` is never changed. Each run folder a restore used gets a new `restored-<timestamp>.json` that lists what came back from it.

Start the server again when you're done.

## Reading the logs

Each backup run creates one folder:

```
server/backups/
  chats-2026-10-07T16-16-52-329Z/
    files/4b057c1c-….jsonl           # moved files, at their data-relative path
    moved.json                       # what moved, from where, to where
    sessions.before.json             # chats runs only
    restored-2026-10-07T16-16-52-541Z.json   # added by each restore that used this run
  media-2026-10-07T16-16-52-250Z/
    files/blobs/f0ad….png
    files/blobs/thumbs/f0ad….sm.webp   # and .md.webp, .json
    moved.json
```

A `moved.json` entry from a chats run looks like this. Media entries have the same `from`, `to` and `movedAt` fields, plus `blobId`, `size` and `mtime` instead of the session fields. Thumbnail entries also carry `"thumbnail": true`.

```json
{
  "sessionId": "4b057c1c-0796-4b9a-8f3b-8c29e31ebced",
  "nickname": "tt",
  "relative": "4b057c1c-0796-4b9a-8f3b-8c29e31ebced.jsonl",
  "size": 630,
  "meta": { "guest": "tt", "nickname": "tt", "archived": true, "...": "..." },
  "from": "/home/pi/…/server/data/4b057c1c-0796-4b9a-8f3b-8c29e31ebced.jsonl",
  "to": "/home/pi/…/server/backups/chats-…/files/4b057c1c-0796-4b9a-8f3b-8c29e31ebced.jsonl",
  "movedAt": "2026-10-07T16:16:52.335Z"
}
```

The top of the file also records `task`, `startedAt`, `finishedAt`, `dataDir`, `backupDir`, the `kept` counts, and a `failed` list. The log is rewritten after each file moves, so if a run is interrupted, `moved` still lists exactly what moved. To check it by hand:

```bash
node -e 'for (const m of require(process.argv[1]).moved) console.log(m.from, "->", m.to)' backups/media-*/moved.json
```

## Options

| Option | Applies to | Effect |
|---|---|---|
| `--dry-run` | all | List what would move. Changes nothing and creates no folder. |
| `--to=<dir>` | `backup-media`, `backup-chats`, and the default location for `backup-restore` | Backup root. Overrides `BACKUP_DIR`. |
| `--user=<nick>[,<nick>]` | `backup-restore` | Restore only these people's chats and the photos those chats use. |
| `--force` | all | Run even though something is listening on `PORT`. Only use this if the listener isn't this server. |

| Environment variable | Default | Effect |
|---|---|---|
| `DATA_DIR` | `server/data` | The data folder to move from or restore into. Same variable the server uses. |
| `BACKUP_DIR` | `server/backups` | Default backup root. |
| `PORT` | `8080` | The port checked to see whether the server is running. |

## Troubleshooting

**`Something is listening on port 8080 - stop the server first (or pass --force).`**

The server is still running. Stop it and try again. If the port belongs to something else, set `PORT` to the server's real port, or pass `--force`.

**`…/sessions.json is not valid JSON - refusing to guess which chats are live`** (or `cannot read …/sessions.json`)

Without a readable `sessions.json`, every photo would look unused, so the command stops before moving anything. Check that `DATA_DIR` points at the right folder. If the file is damaged, recover it first. The `sessions.before.json` from an earlier chats run is one source.

**`no moved.json in <dir> or its subfolders`**

The location you gave restore isn't a run folder and doesn't contain any. Point it at a `media-…` or `chats-…` folder, or at the folder that holds them.

**An item appears under `Skipped`**

Restore found the file already in `data/`, the session id already in `sessions.json`, or the file missing from the backup (because an earlier restore already moved it back). Each skipped line gives the reason, and the backup copy is left in place.

**An item appears under `failed`**

That file stayed where it was, and the error is printed next to it and saved in the log. The command exits with status 1. Fix the cause (for example, permissions on the backup drive) and run the same command again. Items that already moved are not moved twice.

**`Restored 0 item(s) for <name>`**

No backed-up chat belongs to that nickname. Nicknames match ignoring case but must otherwise be exact. To see who is in a backup, run `npm run backup-restore -- --dry-run` without `--user`.
