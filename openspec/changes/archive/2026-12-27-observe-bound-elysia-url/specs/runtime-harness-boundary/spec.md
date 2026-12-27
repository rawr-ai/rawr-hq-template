## ADDED Requirements

### Requirement: Elysia may report the native bound URL

The Elysia harness MUST accept an optional `onListening` callback. It MUST
validate and capture the callback during cold configuration. After a successful
native bind it MUST call the supplied observer once per listener with a fresh
URL containing the actual bound port. Mount MUST await a returned promise
before handing ownership to the process. It MUST NOT expose the native server or
change the configured origin, process readiness or health contract. A failed
bind MUST NOT deliver an address.

#### Scenario: Independent ephemeral listeners

- **WHEN** two loopback listeners bind port zero concurrently
- **THEN** each observation identifies its own reachable listener
- **AND** stopping one leaves the other operational

#### Scenario: An incumbent keeps its port

- **WHEN** a second listener fails to bind an occupied address
- **THEN** the contender delivers no observation and the incumbent still serves requests

#### Scenario: Address notification fails

- **WHEN** the observer throws or its returned promise rejects
- **THEN** the harness MUST await its existing graceful shutdown before rejecting the mount with the original failure
- **AND** the released address can be bound again
