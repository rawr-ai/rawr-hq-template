## ADDED Requirements

### Requirement: A compiled package entry keeps the source owner's role

For a direct local TypeScript build with explicit source and output directories, full placement SHALL apply the existing production ownership decision to the source addresses behind a declared package module entry. This includes conditional and pattern exports and separate declarations. When every candidate is ineligible, the check MUST report the manifest, declaration, output, possible sources and repair. The decision SHALL use the shared workspace observation without running consumer code or scanning outputs. It MUST NOT assert build membership, successful emission or package contents.

#### Scenario: A browser export exposes a private test

- **WHEN** a resource builds a private test and a production contract
- **AND** the browser entry points at the test output while the default and types point at production
- **THEN** both ordinary checks identify the private source even on an empty output tree
- **AND** removing only the browser entry repairs the finding with warm caches

#### Scenario: A declared pattern points at a provider

- **WHEN** an export pattern maps to an independently selected production provider
- **THEN** that provider retains its own production role
- **AND** a separate declaration directory cannot hide a private test exposed by another entry

#### Scenario: Two private files share an output address

- **WHEN** a private test is the only build input at a declared address
- **AND** a second private file could produce the same output name
- **THEN** the declaration still fails with one finding naming the candidates
- **AND** the finding does not claim which source the compiler used

#### Scenario: Output alone cannot establish the source

- **WHEN** a package uses a different builder, lacks an explicit source root or disables the relevant emit
- **THEN** placement does not invent a source from a matching base name
- **AND** files in nested compiler output directories cannot supply inputs to a second projection
- **AND** a mixture of eligible and ineligible candidates needs native evidence to identify the emitter
