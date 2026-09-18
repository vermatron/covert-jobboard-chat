# Capability: chat-attachments

## MODIFIED Requirements

### Requirement: View an attachment full screen

Either party SHALL be able to open any non-archived attachment full screen from
within the chat, in every thread, with no mode or flag gating the affordance. The
viewer SHALL NOT navigate, alter the URL, download the file, or start either auth
timer.

#### Scenario: Tap opens the viewer
- **WHEN** a party taps a non-archived photo or gif in any thread
- **THEN** a full-screen overlay renders that image above the chat, with a close affordance

#### Scenario: The affordance does not depend on curated mode
- **WHEN** a thread's `curatedActive` is absent, false, or true
- **THEN** attachments are tappable identically in all three cases; `curatedActive` affects only which gif sets the picker shows

#### Scenario: Applies to every allowed image type
- **WHEN** the attachment is a `png`, `jpeg`, `gif`, or `webp`
- **THEN** it opens in the viewer identically; the viewer is not gif-specific

#### Scenario: Archived attachments are not viewable
- **WHEN** an attachment has been archived and renders as the "removed" placeholder
- **THEN** it is not tappable and no viewer opens

#### Scenario: The URL never changes
- **WHEN** the viewer opens or closes
- **THEN** the browser URL, history, and document are unchanged - the viewer is an in-tree overlay, not a navigation, a new tab, or the Fullscreen API

#### Scenario: Opening the viewer issues no request and downloads nothing
- **WHEN** the viewer opens for an attachment already rendered in the transcript
- **THEN** no new request is made for the bytes and no download is initiated

#### Scenario: The viewer does not start the away timer
- **WHEN** the viewer opens
- **THEN** no `blur`, `visibilitychange`, or `fullscreenchange` event is triggered, so `AWAY_MS` does not begin

#### Scenario: The idle timer keeps running while the viewer is open
- **WHEN** the viewer is open and the user watches without interacting for longer than `IDLE_MS`
- **THEN** the idle timer fires and locks as it would anywhere else in the chat; the viewer does not suppress, pause, or periodically reset it

#### Scenario: Locking tears the viewer down with the chat
- **WHEN** either auth timer fires, or the user closes the chat, while the viewer is open
- **THEN** the viewer disappears together with the chat overlay and the token is discarded, leaving nothing rendered above the cover site

#### Scenario: Viewer is not portaled outside the chat tree
- **WHEN** the viewer is implemented
- **THEN** it renders within the chat component's own tree rather than portaled to `document.body`, so unmounting the chat unmounts it without explicit teardown

#### Scenario: Closing the viewer
- **WHEN** the user activates the close control, presses Escape, or taps the backdrop
- **THEN** the viewer closes and the chat is visible again, with the session untouched

#### Scenario: Deleting an attachment does not open the viewer
- **WHEN** the user activates the delete affordance on an attachment
- **THEN** the delete is sent and the viewer does not open
