# Capability: chat-presence

## ADDED Requirements

### Requirement: Admin last-seen shown to guests as a bare timestamp

A guest SHALL be able to see when the admin was last around, rendered as a bare
local time with no name, no label, and no online/offline wording.

Recorded at admin authentication. Precision beyond a rough time is unnecessary
and less covert.

#### Scenario: Guest sees a bare local time
- **WHEN** a guest opens their chat and the admin has authenticated at least once
- **THEN** the chat header shows a bare time derived from the admin's last login
- **AND** the text contains no name, no "admin", and no "last seen" or "online" wording

#### Scenario: Rendered in the viewer's own timezone
- **GIVEN** timestamps are stored as epoch milliseconds
- **WHEN** any viewer renders one
- **THEN** it displays in that viewer's local timezone with no timezone conversion code

#### Scenario: Rounded, not precise
- **WHEN** a last-seen time is rendered
- **THEN** it is rounded to the nearest 15 minutes

#### Scenario: Nothing recorded yet
- **WHEN** the admin has never authenticated
- **THEN** no timestamp is shown and the header renders as it does today

### Requirement: Admin presence state is not mistaken for a session

Admin presence state SHALL be stored so that no session-iterating operation can
interpret it as a chat session.

The active-session listing filters only on the archived flag, so an object
stored under a pseudo-session key would pass that filter and render as a
blank-nickname row in the admin's own inbox.

#### Scenario: Inbox is unpolluted
- **GIVEN** admin presence state has been recorded
- **WHEN** the admin inbox is listed
- **THEN** it contains only real guest threads and no blank or synthetic row

#### Scenario: Resume lookup is unaffected
- **WHEN** a guest's resumable session is looked up by nickname
- **THEN** admin presence state is never considered a candidate

### Requirement: Admin sees each guest's last activity

The admin thread list SHALL show each thread's last activity as a bare local
time, unlabelled, as it does today.

#### Scenario: Thread list shows a bare time
- **WHEN** the admin views the thread list
- **THEN** each row shows the nickname and a bare local time with no label

### Requirement: Live presence is out of scope

This change SHALL NOT add online/offline indicators, presence rosters, or
WebSocket presence broadcasts.

A last-seen timestamp carries the value without the bookkeeping, and with the
2-minute away timer a live roster would flicker constantly.

#### Scenario: No presence traffic added
- **WHEN** a chat session is open
- **THEN** no presence-specific messages are exchanged and existing message flow is unchanged
</content>
