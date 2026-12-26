## ADDED Requirements

### Requirement: Production imports retain their owners through local TypeScript paths

Full placement SHALL check the local workspace files a production reference selects through `paths` or `baseUrl` in the nearest TypeScript configuration. It SHALL use the same production ownership decision as a relative import. Configuration is limited to canonical Git-visible workspace input and its relative local bases. No extra project graph, filesystem enumeration or execution of workspace code is permitted.

#### Scenario: A change in an inherited configuration redirects a type

- **WHEN** a production module re-exports a type and a relative base maps its name into a test directory
- **THEN** the unfiltered CLI and ordinary workspace check report the caller, reference, destination and remedy
- **AND** restoring the production target clears both findings without a cache reset

#### Scenario: The application overrides a shared alias

- **WHEN** the closest configuration replaces an inherited mapping, or an exact alias wins over a wildcard
- **THEN** the chosen source needs an owner
- **AND** unused or shadowed mappings alone do not introduce dependencies

#### Scenario: A value has separate declarations and code

- **WHEN** a local path supplies an approved declaration and falls back to a test implementation at runtime
- **THEN** a production value import reports the implementation
- **AND** a type-only reference checks the declaration alone

#### Scenario: A configuration has bad input

- **WHEN** a relevant local configuration is unreadable or its path table cannot be used safely
- **THEN** placement gives a repair at that configuration without following a link or throwing a defect
- **AND** discovery and focused checks remain available
