# Capability: signal-lamps

## ADDED Requirements

### Requirement: Two lamps in the footer, tappable by anyone

The cover site SHALL show two lamps in the footer's last row - one at the left
edge, one at the right - which any visitor can switch on or off without
authenticating.

No passcode, no nickname, no token. The lamps exist for the gesture that is
cheaper than a conversation, and any gate in front of that would make it a
conversation.

#### Scenario: An anonymous visitor lights a lamp
- **GIVEN** a visitor who has entered no passcode and holds no token
- **WHEN** they tap either lamp
- **THEN** that lamp's new state is recorded on the server
- **AND** the response carries the state the server now holds

#### Scenario: No ownership
- **GIVEN** one lamp was switched on from one device
- **WHEN** a different device switches that same lamp off
- **THEN** it goes off, with no check of who lit it

#### Scenario: Both lamps start off
- **WHEN** the service starts with no lamp data on disk
- **THEN** both lamps are off

### Requirement: Lamp state is shared, not per-visitor

Lamp state SHALL be global: every visitor sees the same two bits.

Nobody is authenticated at page load, so the server cannot tell visitors apart
even if per-visitor state were wanted - the same constraint the unread signals
already operate under.

#### Scenario: A second visitor sees the first one's tap
- **GIVEN** one visitor has switched a lamp on
- **WHEN** a different visitor loads the cover site for the first time
- **THEN** that lamp renders as on for them

### Requirement: Lamp state reaches the page without a request on load

Lamp state SHALL be injected into `index.html` at serve time as opaque boolean
meta tags, so a freshly loaded cover site already holds both bits.

#### Scenario: A loaded page has already been told
- **WHEN** the cover site is served
- **THEN** the HTML carries one opaque boolean tag per lamp
- **AND** the page makes no request to discover lamp state

#### Scenario: Tags name nothing
- **WHEN** the injected tags are inspected
- **THEN** they contain no colour, no lamp name, no person, and no count

#### Scenario: Never cached
- **WHEN** `index.html` is served
- **THEN** it is sent with `no-store`, so the tags always describe the present

#### Scenario: Missing tags fail open
- **GIVEN** an `index.html` with no injection point, or a dev server that does
  not inject
- **WHEN** the page loads
- **THEN** both lamps render off and the page behaves as an ordinary job board

### Requirement: A lamp changed elsewhere is picked up when the tab wakes

A page SHALL refresh lamp state when it comes to the foreground, and SHALL NOT
poll on a timer.

A lamp is the message, not a consequence of one, so a lamp the other person
cannot see until they reload is not a signal. What is preserved is that a page
nobody is looking at asks for nothing.

#### Scenario: Waking picks up a change
- **GIVEN** a page that was loaded before a lamp was switched on elsewhere
- **WHEN** that page's tab returns to the foreground
- **THEN** it fetches current state once and the lamp lights up
- **AND** no reload was needed

#### Scenario: A backgrounded page is silent
- **WHILE** a page is hidden or in the background
- **THEN** it makes no lamp requests at all

#### Scenario: A burst of wake events is one request
- **WHEN** visibility and focus events arrive together, as they do on a waking
  phone
- **THEN** at most one request is made

#### Scenario: A failed refresh changes nothing on screen
- **WHEN** a refresh cannot reach the server
- **THEN** the page keeps showing the last state it knew

### Requirement: A tap is recorded as an explicit target, not a toggle

The write SHALL carry the desired state rather than an instruction to flip.

Two people tapping one lamp at nearly the same time is normal here, and with
toggle semantics two taps both meaning "light it" can leave it dark.

#### Scenario: Concurrent taps agree
- **WHEN** two visitors both switch the same lamp on at nearly the same moment
- **THEN** the lamp is on

#### Scenario: The client converges on the server
- **WHEN** a visitor taps a lamp
- **THEN** the dot changes immediately
- **AND** it is then reconciled against the state the server returns

### Requirement: Every lamp transition is recorded, with no identity

The server SHALL keep an append-only log of lamp transitions containing the
lamp, its new state, and a timestamp - and nothing that identifies who acted.

The feature is that either person can flip a lamp without identifying
themselves. An identity column would undo that silently.

#### Scenario: The log carries no identity
- **WHEN** a lamp transition is recorded
- **THEN** the record holds only the lamp, the new state, and a timestamp
- **AND** it holds no address, user agent, cookie, or derived fingerprint

#### Scenario: Only transitions are recorded
- **GIVEN** a lamp that is already on
- **WHEN** someone taps it asking for on again
- **THEN** nothing is appended
- **AND** the current state is still reported back

#### Scenario: State survives a restart
- **GIVEN** lamps have been switched
- **WHEN** the service restarts
- **THEN** both lamps are as they were left

#### Scenario: The log is the record, current state is a cache
- **GIVEN** the current-state file is deleted while the log survives
- **WHEN** the service starts
- **THEN** state is rebuilt from the log

#### Scenario: One corrupt row costs only that row
- **GIVEN** a log containing an unparseable line
- **WHEN** state is rebuilt from it
- **THEN** every other line still applies

#### Scenario: The record is readable without a UI
- **WHEN** the operator runs the lamp CLI against the data directory
- **THEN** they can read current state and the transition history
- **AND** the CLI never writes

### Requirement: The lamp endpoint reveals nothing beyond the two bits

The endpoint SHALL be indistinguishable from ordinary site preferences, and
SHALL treat anything other than the two known keys as a missing feature.

It is the one unauthenticated route in the service, so it is made uninteresting
rather than hidden: the two bits it carries are already in the markup of any
page the caller loaded.

#### Scenario: An unknown key looks like no feature
- **WHEN** a write names a key that is not one of the two lamps
- **THEN** the response is a 404 and nothing is recorded

#### Scenario: A non-boolean value looks like no feature
- **WHEN** a write carries anything other than a boolean value
- **THEN** the response is a 404 and nothing is recorded

#### Scenario: Inherited object keys are not lamps
- **WHEN** a write names a key such as `__proto__`
- **THEN** it is refused like any other unknown key

#### Scenario: A wrong method is not special-cased
- **WHEN** the lamp path is requested with an unsupported method
- **THEN** the response is byte-for-byte what any unknown path returns

#### Scenario: Nothing on the wire names a lamp
- **WHEN** the request and response are inspected
- **THEN** neither contains a colour, a lamp name, or a person

#### Scenario: Taps are rate limited
- **WHEN** one client writes far more often than a person taps a dot
- **THEN** further writes are refused, as a 404
- **AND** an ordinary run of taps is not refused

### Requirement: Lamps are isolated from the chat

The lamps SHALL share no storage, transport, or derived state with the chat.

The chat's posture is that an unauthenticated client cannot tell it exists. The
lamps are unauthenticated by definition, so the two cannot share a subsystem
without the looser one becoming a route into the stricter one.

#### Scenario: A lamp is not a message
- **WHEN** lamps are switched on and off
- **THEN** no unread signal changes and no chat clock moves

#### Scenario: A lamp is not a session
- **WHEN** the admin inbox is listed after lamps have been switched
- **THEN** it contains only real guest threads

#### Scenario: Lamps work with no chat history at all
- **GIVEN** a service where no chat has ever been opened
- **WHEN** a visitor taps a lamp
- **THEN** it works exactly as it does otherwise

### Requirement: A lamp is findable and tappable on a phone

Each lamp SHALL present a touch target of at least 44x44 CSS pixels around a
dot small enough to read as footer decoration.

#### Scenario: Thumb-sized target, dot-sized dot
- **WHEN** the footer is rendered at a phone viewport
- **THEN** each lamp's tap target is at least 44x44
- **AND** the visible dot is around 10px

#### Scenario: Visible when off
- **WHEN** a lamp is off
- **THEN** its dot is a muted grey that is findable without being asked about

#### Scenario: Unmistakable when on
- **WHEN** a lamp is on
- **THEN** it is a coloured dot with a halo and a slow pulse, noticeable at a
  glance

#### Scenario: The hidden trigger still works
- **GIVEN** the lamps sit in the same footer row as the hidden passcode trigger
- **WHEN** that trigger is clicked three times
- **THEN** the passcode box opens as before, and no lamp changes
