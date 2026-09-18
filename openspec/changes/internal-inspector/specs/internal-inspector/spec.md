# Capability: internal-inspector

## ADDED Requirements

### Requirement: The inspector is a separate, manually started service

The inspector SHALL run as its own process on its own port, started by hand, and
SHALL NOT be reachable from, linked to, or required by the chat service.

#### Scenario: Started independently of the chat server
- **WHEN** the operator runs `npm run inspect` in `server/`
- **THEN** a second HTTP service starts on `INSPECTOR_PORT` (default 8081) and the chat service on `PORT` is unaffected whether it is running or not

#### Scenario: The chat service does not depend on it
- **WHEN** the inspector is not running, or is killed mid-request
- **THEN** the cover site, guest chat, admin inbox, and every existing endpoint behave exactly as before

#### Scenario: Not a second front door to the cover site
- **WHEN** a request arrives on the inspector's port for a cover-site path, a static asset, `/api/auth`, or a `/ws` upgrade
- **THEN** it is answered 404; the inspector serves no static files, has no SPA fallback, and accepts no WebSocket

#### Scenario: No new dependencies
- **WHEN** the inspector is started
- **THEN** it runs on Node built-ins only and requires no package beyond what the chat service already installs

### Requirement: The inspector is read-only

The inspector SHALL NOT create, modify, delete, or re-timestamp anything under
the data directory, and its store objects SHALL raise rather than write.

#### Scenario: Browsing everything leaves the data directory byte-identical
- **WHEN** the operator logs in and exercises every endpoint - the overview, every person's timeline, every blob, and logout
- **THEN** every file under the data directory has the same size, modification time, and contents as before

#### Scenario: A write attempt raises instead of writing
- **WHEN** any code in the inspector calls a mutating method on its store, blob store, or gif catalogue - `append`, `archive`, `unarchive`, `touch`, `createSession`, `markGuestSeen`, `markAdminSeen`, `recordAdminLogin`, `setCuratedActive`, `archiveAttachment`, `restoreAttachment`, `reactToMessage`, a blob `write`, or a catalogue `add`/`move`/`retire`/`retag`
- **THEN** a `ReadOnlyViolation` is raised, nothing is written, and the attempt is logged as a violation rather than reported as a bad request

#### Scenario: Reading a thread does not mark it seen
- **WHEN** the operator opens a person's timeline in the inspector
- **THEN** no seen marker, activity clock, or unread signal changes, and the cover site's icons are unaffected

#### Scenario: A missing data directory is not created
- **WHEN** the inspector is started with a `DATA_DIR` that contains no `sessions.json`
- **THEN** it prints the path it tried, exits non-zero, and creates no file or directory

### Requirement: The inspector shows every chat, archived included

The inspector SHALL present every session on disk regardless of archived state,
and SHALL apply the same folds the chat service applies when reading a
transcript.

#### Scenario: Archived threads are listed
- **WHEN** a session has been archived, whether by the admin's Archive button or by being superseded when a new session started for that nickname
- **THEN** it appears in the inspector, marked archived, with all of its messages

#### Scenario: A person whose only thread is archived still appears
- **WHEN** every session belonging to a nickname is archived
- **THEN** that person is still listed, with their message count and timestamps

#### Scenario: A session with no messages still appears
- **WHEN** a thread was created - for example by the admin's `+ New` - and nothing was ever sent in it
- **THEN** the person appears with that session listed and a message count of zero

#### Scenario: Transcript folds match the chat service
- **WHEN** a transcript contains attachment tombstones or reaction records
- **THEN** the inspector shows the same folded result the chat service would show, because it reuses the same reader rather than a second implementation

#### Scenario: A corrupt row costs that row only
- **WHEN** a transcript contains a line that does not parse
- **THEN** that line is skipped and every other message in the thread is still shown

### Requirement: A person's chats are clubbed together in one timeline ordered by timestamp

Sessions SHALL be grouped by the same lowercased nickname key the chat service
keys sessions by, and a person's messages from every one of their sessions SHALL
be merged into a single timeline ordered by timestamp.

#### Scenario: Several sessions for one nickname become one person
- **WHEN** a nickname has more than one session, some archived and some not
- **THEN** the inspector lists that nickname once, with the count of their sessions, how many are archived, and their combined message count

#### Scenario: Merged strictly by timestamp, not grouped by session
- **WHEN** two of a person's sessions contain messages that interleave in time
- **THEN** the timeline is ordered by timestamp across both sessions rather than showing one session's messages and then the other's

#### Scenario: Session boundaries stay visible
- **WHEN** consecutive messages in the merged timeline belong to different sessions
- **THEN** a boundary is shown between them, naming the session and whether it is archived

#### Scenario: Identity follows the chat service's rule
- **WHEN** a nickname was typed with different capitalisation across sessions
- **THEN** those sessions group into one person, because the chat service already lowercases the key, and no looser matching is applied that could merge people the chat service kept apart

### Requirement: The inspector shows every image on disk with its provenance

The inspector SHALL list every blob in the blob store, including blobs that no
message and no catalogue entry references, and for each SHALL report where it
was used.

#### Scenario: An image resolves to who sent it
- **WHEN** a blob is referenced by a message
- **THEN** the inspector reports the person, the session, whether that session is archived, the sender, the timestamp, and the filename for each send

#### Scenario: One blob shared across sends
- **WHEN** the same bytes were sent more than once, in one thread or several, because blobs are content-addressed and deduplicated
- **THEN** the inspector lists every send against the single blob and names each distinct person involved

#### Scenario: A deleted attachment is shown, flagged, not hidden
- **WHEN** an attachment has an `attach-archive` tombstone
- **THEN** the inspector still shows the image and marks that send as removed, in both the timeline and the image's usage list

#### Scenario: Deleted everywhere is distinct from never sent
- **WHEN** every send of a blob has been archived
- **THEN** the blob is marked removed-everywhere; a blob with no sends at all is NOT marked removed-everywhere

#### Scenario: Unreferenced bytes are surfaced
- **WHEN** a blob exists on disk that no message references and no catalogue entry claims
- **THEN** it is listed as unreferenced and counted in the totals, so a future prune can be decided from real data

#### Scenario: In-flight uploads are not shown as images
- **WHEN** the chat service is mid-upload and a `.tmp-` file exists in the blob directory
- **THEN** it is not listed, for the same reason the chat service's blob reader cannot resolve it

### Requirement: The inspector shows the whole gif catalogue, retired entries included

#### Scenario: Retired gifs are listed
- **WHEN** a catalogue entry has been retired and is therefore hidden from the picker
- **THEN** the inspector lists it, marked retired, with its set, contributor, and timestamp

#### Scenario: Catalogue membership is shown against the image
- **WHEN** a blob has a catalogue entry
- **THEN** the image's detail shows its set, its `gifId`, who added it, and when

### Requirement: The inspector is reachable only from a private network, and is password-gated

Access SHALL require both that the request originate from a private network and
that the operator authenticate.

#### Scenario: Loopback by default
- **WHEN** the inspector starts with no `INSPECTOR_HOST` set
- **THEN** it listens on `127.0.0.1` only, and no other machine can reach the port

#### Scenario: Opened to a LAN on purpose
- **WHEN** the operator sets `INSPECTOR_HOST` (for example `0.0.0.0` or the machine's own LAN address)
- **THEN** it binds that address, prints every private URL it can be reached on, and states that the port is open and unencrypted

#### Scenario: A caller off the private network is refused whatever the bind says
- **WHEN** a request arrives whose socket address is not loopback, RFC1918, v4 link-local, or v6 unique-local or link-local
- **THEN** it is answered 403 before routing, and the refusal is logged; the check reads the socket address only, so an `X-Forwarded-For` header cannot defeat it

#### Scenario: An open bind with the default password refuses to start
- **WHEN** `INSPECTOR_HOST` is set to a non-loopback address and `ADMIN_PASSWORD` is unset, so the login would be the repository's dev default
- **THEN** the inspector prints the reason, exits non-zero, and binds nothing

#### Scenario: Unauthenticated requests get no data
- **WHEN** a request without a valid session cookie asks for the overview, a person's timeline, or a blob
- **THEN** it is refused, and the root path serves a login form carrying no chat or image data

#### Scenario: Wrong password is refused and grants nothing
- **WHEN** a login attempt uses the wrong password
- **THEN** it is refused and no session is created

#### Scenario: Repeated attempts are rate limited
- **WHEN** login is attempted more times than the limit inside the window
- **THEN** further attempts are refused until the window passes

#### Scenario: Sessions do not outlive the process or the operator's attention
- **WHEN** the inspector is stopped, or a session sits unused past its expiry
- **THEN** that session is no longer valid, and nothing about who read what was written to disk

### Requirement: The inspector reflects live writes without a restart

#### Scenario: A message sent while browsing appears
- **WHEN** the chat service appends a message, archives a thread, or adds a catalogue entry while the inspector is running
- **THEN** the next inspector request reflects it, without restarting the inspector

#### Scenario: An unchanged directory is not rescanned
- **WHEN** repeated requests arrive and nothing under the data directory has changed
- **THEN** the cached view is reused rather than every transcript being re-read
