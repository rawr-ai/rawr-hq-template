## ADDED Requirements

### Requirement: A production source retains its owner across module spellings

Full placement SHALL check the ownership of a relative module's literal and resolved source destinations, including the relative URL pathname and a Bun query's underlying source. It SHALL check the live source files addressed by a package export pattern, including repeated substitutions and nested alternatives. It SHALL retain an exact runtime file in preference to a Bun fallback and preserve TypeScript's separate resolution. Both surfaces MUST use the existing workspace observation and report the declaration or caller, destination and repair. They MUST NOT execute modules or inspect another workspace.

#### Scenario: A tool loads under a URL spelling

- **WHEN** a production import adds a query or fragment to a reviewed repository tool, or percent-encodes a character in its filename
- **THEN** the finding preserves the reference and names the actual tool
- **AND** the equivalent spelling for admitted production source is allowed

#### Scenario: A wildcard exports a test

- **WHEN** the target of an export pattern names a live test file, even under a conditional fallback or beside a more specific null entry
- **THEN** the package entry fails with the relevant field and file
- **AND** narrowing the pattern to admitted production files clears that finding

#### Scenario: A substituted segment repeats

- **WHEN** the target is `./test/*-*.mjs`
- **THEN** the declaration covers `./test/k-k.mjs` and leaves `./test/k-j.mjs` alone
- **AND** a literal key with no star performs no substitution
- **AND** a key ending in a star also covers the empty capture accepted by Bun

#### Scenario: Bun loads a typed implementation

- **WHEN** a JavaScript address reaches an existing TypeScript implementation through the workspace's Bun substitution
- **THEN** the implementation needs a production owner even if the compiler returned a declaration
- **AND** absent sources and ignored generated output cannot supply ownership evidence
