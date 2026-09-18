# Capability: chat-composer

## ADDED Requirements

### Requirement: The composer fits a phone in portrait

The message composer SHALL fit within the viewport at 320px wide with no
horizontal overflow and no control clipped. Every control except the text field
SHALL be a fixed-size icon button; the text field SHALL be the only element that
flexes.

#### Scenario: Send is reachable on the narrowest phone
- **WHEN** the chat is open at a 320px-wide viewport
- **THEN** the attach, gif, text field, and send controls all render fully inside the viewport and the send control is tappable

#### Scenario: Send is an icon, not a text label
- **WHEN** the composer renders at any width
- **THEN** the send control is a fixed-size icon button carrying an accessible label rather than a variable-width text button

#### Scenario: A long draft does not push controls out
- **WHEN** the user types more text than the field can show
- **THEN** the field scrolls its own content and the icon buttons keep their size and position

#### Scenario: Nothing to send
- **WHEN** the text field is empty or whitespace only and no attachment is being sent
- **THEN** the send control is visibly inactive and submitting does nothing

### Requirement: One composer implementation for both chats

The guest chat and the admin reply pane SHALL render the same composer
component, so its layout cannot diverge between them.

#### Scenario: Shared component
- **WHEN** the composer's layout changes
- **THEN** the change takes effect in both the guest chat and the admin reply pane without either file being edited

#### Scenario: Per-chat differences stay outside the composer
- **WHEN** a chat needs its own placeholder, its own upload handling, or its own send payload
- **THEN** those are passed in from that chat, and the composer itself holds no branch on which chat it is in

### Requirement: A pending reply is visible before sending

While a reply is pending, the composer SHALL show what is being replied to and
SHALL offer a way to cancel it.

#### Scenario: Reply preview
- **WHEN** the user chooses reply on a message
- **THEN** the composer shows a preview of that message's text (or "Photo" for an attachment-only message) above the input, and the input takes focus

#### Scenario: Cancel a pending reply
- **WHEN** the user activates the cancel control on the reply preview
- **THEN** the preview disappears, the draft text is preserved, and the next send carries no quote

#### Scenario: Sending clears the pending reply
- **WHEN** a message is sent with a reply pending
- **THEN** the preview clears and the following message carries no quote unless a new reply is chosen

#### Scenario: Switching threads clears the pending reply
- **WHEN** the admin opens a different thread with a reply pending
- **THEN** the pending reply is discarded rather than carried into the new thread
