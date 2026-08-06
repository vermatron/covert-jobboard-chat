# Capability: chat-messaging

## ADDED Requirements

### Requirement: Messages display their time

Every message SHALL display its time in the viewer's local timezone, on both the
guest and admin sides.

The record has always carried `ts`; the guest UI never rendered it. Epoch
milliseconds are timezone-free, so local rendering needs no timezone code.

#### Scenario: Guest sees times
- **WHEN** a guest views their chat
- **THEN** each message shows its time as hours and minutes

#### Scenario: Admin sees times
- **WHEN** the admin views a thread
- **THEN** each message shows its time as hours and minutes

#### Scenario: Both sides agree on the instant
- **GIVEN** guest and admin are in different timezones
- **WHEN** both view the same message
- **THEN** each sees their own local time for the same instant

#### Scenario: Attachment-only messages show a time
- **WHEN** a message has an attachment and no text
- **THEN** it still shows its time

### Requirement: Messages accept six emoji reactions

Either party SHALL be able to react to any message they can see with one of six
fixed emoji. Reactions are visible to both parties.

#### Scenario: Add a reaction
- **WHEN** a party selects one of the six emoji on a message
- **THEN** the reaction is recorded and appears on that message for both parties

#### Scenario: Toggle a reaction off
- **GIVEN** a party has reacted with a given emoji
- **WHEN** they select the same emoji again
- **THEN** their reaction is removed for both parties

#### Scenario: Change a reaction
- **GIVEN** a party has reacted with one emoji
- **WHEN** they select a different one
- **THEN** their newer reaction replaces the older one

#### Scenario: Both parties can react to the same message
- **WHEN** guest and admin both react to one message
- **THEN** both reactions are shown

#### Scenario: The set is fixed
- **WHEN** a party opens the reaction picker
- **THEN** exactly six emoji are offered and no arbitrary emoji can be submitted

### Requirement: Reactions are append-only control records

Reactions SHALL be stored as append-only control records folded when a
transcript is read, following the pattern attachment archive and restore already
use. Message records SHALL NOT be rewritten.

#### Scenario: Newest wins per party per message
- **GIVEN** several reaction records exist for one message from one party
- **WHEN** the transcript is read
- **THEN** only that party's newest reaction is applied

#### Scenario: Control records are not messages
- **WHEN** a transcript is read
- **THEN** reaction records do not appear as messages, only as reactions on the messages they target

#### Scenario: Reacting cannot damage a message
- **GIVEN** a reaction record is malformed or targets a message that is absent
- **WHEN** the transcript is read
- **THEN** it is ignored and all message text and attachments render normally

#### Scenario: Reactions survive a restart
- **GIVEN** reactions were added and the server restarted
- **WHEN** the transcript is read again
- **THEN** the same reactions are present

### Requirement: Clickable links are out of scope

Message text SHALL NOT be converted into clickable links by this change.

Opening a link blurs the window and starts the 2-minute away countdown, so
returning from a link would find the chat locked. The away timer takes priority.

#### Scenario: URLs stay plain text
- **WHEN** a message containing a URL is rendered
- **THEN** it renders as plain text with no anchor element
</content>
