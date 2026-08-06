# Capability: chat-sessions

## ADDED Requirements

### Requirement: Presence keeps a session resumable

A session's activity clock SHALL advance whenever either party is present, not
only when a message is appended. Presence means guest authentication or a
WebSocket connection for that session.

This exists because the 2-minute away timer forces frequent re-authentication
without typing. An activity clock driven only by `append` ages out a thread that
someone has been sitting in.

#### Scenario: Guest present through a quiet stretch resumes
- **GIVEN** a guest exchanged messages, then neither side typed for over an hour
- **AND** the guest re-authenticated repeatedly throughout (as the away timer forces)
- **WHEN** the guest authenticates again with the same nickname
- **THEN** the existing session is resumed with its full history

#### Scenario: Connecting advances the activity clock
- **WHEN** a guest's WebSocket connection for a session is established
- **THEN** that session's activity clock advances to now
- **AND** no message record is appended

#### Scenario: Genuinely absent guest still ages out
- **GIVEN** a session with no messages and no presence for longer than the resume window
- **WHEN** the guest authenticates with the same nickname
- **THEN** no session is resumed and a new one is created

#### Scenario: Unread fallback still covers real absence
- **GIVEN** the admin left a message and the guest has been absent since
- **WHEN** the guest authenticates within the unread-retention window
- **THEN** the session is resumed and the unread divider is drawn before the first message newer than the guest's last-seen marker

### Requirement: The unread divider marker is unchanged

Advancing the guest's last-seen marker on connect SHALL be preserved as existing
behavior. The divider depends on it, and a connected guest has genuinely seen
those messages.

#### Scenario: Divider still appears after reconnect
- **GIVEN** a guest connects, then the admin sends a message
- **WHEN** the guest reconnects
- **THEN** the divider is drawn before that admin message

### Requirement: A new session supersedes the old one

Creating a new session for a nickname SHALL archive any previously active
session for that nickname, whether the new session was requested explicitly or
created because nothing was resumable.

Without this the admin inbox shows two live rows for one nickname and replies
can land in the thread the guest can no longer reach.

#### Scenario: Explicit new session archives the prior one
- **WHEN** a guest chooses "New session"
- **THEN** a fresh session is created and the prior active session for that nickname is archived
- **AND** the admin inbox lists exactly one active session for that nickname

#### Scenario: Archived data is retained
- **WHEN** a session is archived by being superseded
- **THEN** its transcript remains on disk and is reachable through the existing restore CLI

### Requirement: Authentication reports whether it resumed

The guest authentication response SHALL report accurately whether an existing
session was resumed or a new one was created.

#### Scenario: Resumed
- **WHEN** authentication resumes an existing session
- **THEN** the response reports resumed as true

#### Scenario: Created
- **WHEN** authentication creates a new session because nothing was resumable
- **THEN** the response reports resumed as false

## MODIFIED Requirements

### Requirement: The away timer is unchanged

The 2-minute idle/blur/hidden auth timeout SHALL NOT be modified, lengthened, or
bypassed by this change. It is the primary deniability control.

#### Scenario: Timer still locks on blur
- **WHEN** the window loses focus or the tab is hidden for the away interval
- **THEN** the chat overlay closes, the in-memory token is discarded, and the passcode is required to return

#### Scenario: Re-authentication is frequent but not lossy
- **GIVEN** the away timer has locked the chat many times in an hour
- **WHEN** the guest re-authenticates with the same nickname each time
- **THEN** the same session is resumed every time
</content>
