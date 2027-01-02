## ADDED Requirements

### Requirement: A Mac menu grants verified access to one live installed application

An installed AppKit host SHALL retain recovery controls independently of its
child. The native mount MUST bind only the selected menu. A browser handoff
MUST require successful startup and a current, compatible instance serving
the verified web root. Failures MUST be bounded and omit private settings,
paths and raw process output.

#### Scenario: A bound listener still awaits product checks

- **WHEN** the listener binds before the application finishes its readiness and product checks
- **THEN** Open and any verified address remain unavailable until the checks pass
- **AND** rejection rolls back the owned start and preserves recovery

#### Scenario: A second instance selects a different application

- **WHEN** two launches share the same app ID and release but select different providers or incompatible native bindings
- **THEN** the second launch refuses the original address before checking the destination
- **AND** the second launch neither provisions its own process nor stops the owner

#### Scenario: A second instance loses its original owner

- **WHEN** a borrower requests an address after ownership changes or the mount is withdrawn
- **THEN** it refuses the stale destination even if the same port serves the same contents
- **AND** the check neither launches a replacement nor stops an existing process

#### Scenario: Quit overlaps native work

- **WHEN** Quit occurs during startup or an asynchronous address check
- **THEN** any delayed result loses authority and no browser opens
- **AND** the shell settles its own child handles without waiting for or stopping a borrowed owner

#### Scenario: Shutdown overlaps accepted application work

- **WHEN** the installed owner stops with accepted requests pending
- **THEN** publication ends before drain and that instance cannot publish again
- **AND** concurrent stop requests share native teardown and accepted work settles before provider disposal

#### Scenario: A helper never reports readiness

- **WHEN** the helper exits early, sends a malformed frame or never answers
- **THEN** the shell fails closed and keeps Quit available
- **AND** Retry cannot start another owner over a retained child

#### Scenario: A product handles a reopen

- **WHEN** native controls consume the reopen event
- **THEN** the stock menu neither resolves nor opens a page

#### Scenario: A user confirms a change that needs the app stopped

- **WHEN** the selected owner confirms a change for the same generation or recovers a failed reserved start
- **THEN** the host waits for clean owner exit and holds an exclusive reservation while the change runs
- **AND** a borrowed start, stale confirmation or competing owner cannot apply the change
- **AND** any later restart is explicit and cannot repeat the change

#### Scenario: Quit overlaps a confirmed change

- **WHEN** Quit overlaps a change waiting for the helper to exit
- **THEN** the pending change does not run
- **AND** if a change already began the host waits for it and suppresses restart
