## ADDED Requirements

### Requirement: Cancellation during mount preserves native cleanup

The mounting owner MUST close invocation admission when pending startup is cancelled and MUST prevent activation. It MUST retain custody of each native handle returned before or during cancellation and use the existing reverse native stop and process stop sequence. Cancellation after activation MUST leave the running process and its stop handle unchanged.

#### Scenario: A native mount returns after cancellation

- **WHEN** cancellation arrives while a native mount is pending and that mount later returns a handle
- **THEN** mounting starts no further harness and never activates the process
- **AND** an invocation attempted after cancellation is refused while the mount is still pending
- **AND** it stops the late handle before the mounted prefix, keeping dependencies alive until native stops settle
- **AND** a stop failure is reported on the cancellation outcome while remaining cleanup continues

#### Scenario: Activation won the race

- **WHEN** the process has activated and its startup signal is aborted
- **THEN** invocation admission remains open until normal stop
- **AND** sibling startups and processes keep their own independent lifetimes
