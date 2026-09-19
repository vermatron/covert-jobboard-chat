# Capability: chat-sessions

## MODIFIED Requirements

### Requirement: A new session supersedes the old one

Creating a session for a nickname SHALL archive that nickname's other live
sessions, **except** any session the admin restored by hand.

A restored session carries a `restoredAt` stamp. The supersede rule skips it,
because a deliberate act outranks an automatic one: the alternative is that the
guest's next ordinary sign-in silently undoes the admin's restore.

#### Scenario: The superseded thread is the un-restored one
- **GIVEN** a nickname with one live thread and one restored thread
- **WHEN** a new session is created for that nickname
- **THEN** the live thread is archived
- **AND** the restored thread stays live
- **AND** the new thread becomes the one the guest resumes

#### Scenario: Data that predates restore behaves as it always did
- **GIVEN** a live thread with no `restoredAt` stamp, as every existing session has
- **WHEN** a new session is created for that nickname
- **THEN** it is archived, exactly as before this change

#### Scenario: Archiving again removes the exemption
- **GIVEN** a restored thread
- **WHEN** the admin archives it
- **THEN** its `restoredAt` stamp is cleared
- **AND** restoring it later re-earns the exemption

## ADDED Requirements

### Requirement: One person may hold more than one live thread

The system SHALL support several live sessions for the same nickname, and the
guest SHALL still resume exactly one of them: the newest resumable.

Restoring is the only way this arises. Without it the guest experience would
depend on how many threads the admin happened to have open, which would make an
administrative action visible to the other person.

#### Scenario: The guest still gets one thread
- **GIVEN** a nickname with two live threads
- **WHEN** that guest authenticates
- **THEN** they resume the newest resumable thread
- **AND** they are shown no choice and no second thread

#### Scenario: The admin sees both
- **GIVEN** a nickname with two live threads
- **WHEN** the admin inbox is listed
- **THEN** both appear as separate rows
- **AND** each opens its own transcript

### Requirement: Nothing that predates a restore counts as new

Activity older than a session's `restoredAt` stamp SHALL NOT be treated as new:
not for the two-day unread resumability window, and not for the cover site's
derived signal icons.

Restoring is a read. It must be unobservable to the guest and invisible on the
job board, or a stranger loading the cover site could see that the admin went
looking through history.

#### Scenario: Restoring lights no cover-site signal
- **GIVEN** an archived thread holding an admin message the guest never read
- **WHEN** the admin restores that thread
- **THEN** the cover site's signal icons are unchanged for every visitor

#### Scenario: An old unread does not make a restored thread resumable
- **GIVEN** an archived thread whose newest admin message is a day old and unread
- **WHEN** the admin restores it and the guest then authenticates
- **THEN** the guest does not resume that thread

#### Scenario: A new message in a restored thread does count
- **GIVEN** a restored thread
- **WHEN** the admin sends a message in it
- **AND** the guest then authenticates
- **THEN** the guest resumes that thread

#### Scenario: Undo inside the hour still works
- **GIVEN** a thread archived by mistake with activity minutes ago
- **WHEN** the admin restores it
- **THEN** the guest can resume it immediately

### Requirement: Reading history changes nothing

Opening an archived thread SHALL NOT move any seen marker, and a message SHALL
NOT be appendable to an archived session.

Deciding whether to restore something requires reading it first, and a list
where looking at a row has side effects is a list nobody can use safely.

#### Scenario: Peeking moves no marker
- **GIVEN** an archived thread with guest messages the admin never opened
- **WHEN** the admin opens it from the history panel
- **THEN** the admin's seen marker for that thread is unchanged

#### Scenario: A reply into an archived thread is refused
- **WHEN** a send arrives for an archived session
- **THEN** no record is appended
