# Capability: admin-history

## ADDED Requirements

### Requirement: A per-person history panel in the admin hub

The admin hub SHALL offer, from an open thread, a panel listing every session
belonging to that thread's nickname - live and archived together, newest first.

Scoped to one person on purpose. A flat list of every conversation the app has
ever held answers a question nobody asks; "what else have I talked about with
this person" is the actual question.

#### Scenario: Opening the panel
- **GIVEN** an open thread
- **WHEN** the admin taps History
- **THEN** every session for that nickname is listed, live and archived
- **AND** the newest is first

#### Scenario: It stays inside the overlay
- **WHEN** the panel is open
- **THEN** the URL is unchanged
- **AND** the panel is a layer inside the existing chat overlay, not a page

#### Scenario: The lock still owns it
- **GIVEN** the panel is open
- **WHEN** the away timer fires, or the tab is hidden or blurred
- **THEN** the panel is gone along with the rest of the chat

### Requirement: Threads are identified by date and time, never by id

Each row SHALL identify its thread by the day it happened, the span from its
first to its last message, how many messages it holds, and an excerpt of the last
one. The session id SHALL NOT be shown.

A UUID identifies a row to the machine. It identifies nothing to the person
deciding which conversation they meant.

#### Scenario: A row reads as a calendar entry
- **WHEN** a thread is listed
- **THEN** its day, time span, message count, and last-message excerpt are shown
- **AND** its session id is not

#### Scenario: Two threads on the same day
- **GIVEN** two sessions that both happened on one day
- **WHEN** they are listed
- **THEN** their time spans distinguish them

#### Scenario: An empty thread
- **GIVEN** a session with no messages
- **WHEN** it is listed
- **THEN** it still shows its day and a zero count rather than failing to render

### Requirement: Restore and archive, both from the list

Each row SHALL carry the action its state allows: Restore on an archived thread,
Archive on a live one. The list SHALL reflect the result without being reopened.

#### Scenario: Restoring from the list
- **WHEN** the admin restores an archived row
- **THEN** that thread appears in the inbox
- **AND** the row now reads as live

#### Scenario: Archiving from the list
- **WHEN** the admin archives a live row that is not the open thread
- **THEN** that thread leaves the inbox
- **AND** the open thread is unaffected

#### Scenario: Archiving the open thread from the list
- **WHEN** the admin archives the row belonging to the thread on screen
- **THEN** the reply pane clears, as it does from the header's Archive button

### Requirement: An archived thread opens read-only

Tapping an archived row SHALL open its transcript with the composer replaced by a
note that the thread is archived.

#### Scenario: Reading before restoring
- **WHEN** the admin taps an archived row
- **THEN** its messages are shown
- **AND** there is no way to send into it
- **AND** nothing about the thread is modified
