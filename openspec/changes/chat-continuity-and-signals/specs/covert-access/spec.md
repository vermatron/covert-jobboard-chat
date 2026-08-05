# Capability: covert-access

## ADDED Requirements

### Requirement: Unread signals are injected at serve time, not fetched

Unread signals SHALL be delivered inside the cover page's HTML at serve time.
The cover site SHALL NOT gain any network request for them.

The cover site makes zero network calls today. A colored icon on a job board is
not evidence of anything, but a job board issuing an unexplained request is a
behavior, and behaviors get noticed. Injection also cannot go stale.

#### Scenario: No new request appears
- **WHEN** the cover site is loaded
- **THEN** the only requests are the document and its static assets
- **AND** no request is made for unread state, at load or afterwards

#### Scenario: No repeated polling
- **WHEN** the cover page stays open indefinitely
- **THEN** no timer, refresh, or long-poll re-checks the signals
- **AND** signals reflect the moment the page was served

#### Scenario: Cover page is never cached
- **WHEN** the cover page document is served
- **THEN** it carries a no-store cache directive so the signals cannot be served stale

#### Scenario: Both serving paths inject
- **WHEN** the cover page is served for the root path
- **OR** served as the fallback for an unknown extensionless path
- **THEN** signals are injected identically in both cases

### Requirement: Signals reveal nothing about who is watched

Injected signals SHALL be identical for every visitor and SHALL NOT include any
nickname, identifier, or count.

Nobody is authenticated at page load, so the server cannot know who is asking.
The designated nickname stays a server-side constant.

#### Scenario: Markup carries no identity
- **WHEN** the served HTML is inspected
- **THEN** it contains no nickname and no per-user value, only opaque booleans

#### Scenario: Every visitor sees the same page
- **GIVEN** two different visitors load the cover site at the same moment
- **THEN** both receive identical signal values

#### Scenario: Signals cannot be probed by identity
- **WHEN** anyone attempts to request signals for a specific nickname
- **THEN** no such capability exists to respond

### Requirement: Waiting mail turns the search icon green

The cover site's search icon SHALL render green when the designated guest has
admin messages newer than that guest last saw.

#### Scenario: Green with waiting mail
- **GIVEN** the designated guest has unseen admin messages in a non-archived thread
- **WHEN** anyone loads the cover site
- **THEN** the search icon renders green

#### Scenario: Normal when nothing waits
- **GIVEN** the designated guest has no unseen admin messages
- **THEN** the search icon renders its normal color

#### Scenario: Archived threads do not signal
- **GIVEN** the only unseen admin messages are in an archived thread
- **THEN** the search icon renders its normal color

### Requirement: Unopened threads turn the briefcase green

The cover site's briefcase logo icon SHALL render green when any non-archived
thread holds messages the admin has not opened.

#### Scenario: Green with unopened guest messages
- **GIVEN** a guest sent a message and the admin has not opened that thread since
- **WHEN** anyone loads the cover site
- **THEN** the briefcase icon renders green

#### Scenario: Opening a thread clears it
- **GIVEN** the briefcase is green
- **WHEN** the admin opens every thread with unopened messages
- **AND** the cover site is loaded again
- **THEN** the briefcase renders its normal color

#### Scenario: Admin read state is tracked
- **WHEN** the admin opens a thread
- **THEN** an admin-seen marker for that thread advances to now

### Requirement: Signal icons remain inert

Both signal icons SHALL keep exactly the interaction behavior they have today.
Turning one green SHALL NOT add or change any behavior.

#### Scenario: Search icon does nothing
- **WHEN** the search icon is clicked, green or not
- **THEN** nothing happens - no navigation, no overlay, no tooltip

#### Scenario: Briefcase keeps navigating home
- **GIVEN** the briefcase sits inside the site logo link
- **WHEN** it is clicked, green or not
- **THEN** it navigates to the home page exactly as it does today

#### Scenario: Green is not a second trigger
- **WHEN** either icon is green
- **THEN** the 3-click footer trigger remains the only way to reach the passcode

### Requirement: Existing covert controls are unchanged

This change SHALL NOT modify the away timer, the 3-click trigger, the passcode
formula, the in-memory token model, or the 404-on-anything-unauthorized posture.

#### Scenario: Unauthorized access still looks absent
- **WHEN** a chat endpoint or WebSocket upgrade is requested without a valid token
- **THEN** it responds as if the feature does not exist

#### Scenario: The URL never changes
- **WHEN** the passcode is opened, a chat entered, or a chat locked
- **THEN** the URL is unchanged
</content>
