## ADDED Requirements

### Requirement: Production ownership follows used private package imports

Full placement SHALL check local source destinations of private package imports reached through production references. It SHALL use the closest live package manifest, respect exact and more specific matching keys, and keep a used implementation accountable when a declaration resolves elsewhere. A failure MUST identify the production caller, written private name, destination and remedy. The check MUST reuse the existing workspace observation without evaluating consumer modules.

#### Scenario: Only the package map changes

- **WHEN** an application maps a used private name or pattern to test code under a runtime condition while its types still resolve to production
- **THEN** the standalone and ordinary workspace checks report the support dependency
- **AND** redirecting the same name to production clears the finding

#### Scenario: A mapping has no production caller

- **WHEN** a mapping to a tool is unused, shadowed by a closer package or only imported by test code
- **THEN** that mapping does not create a production reference

#### Scenario: A declaration has no runtime import

- **WHEN** an explicitly erased private import resolves to a declaration
- **THEN** the declaration needs a production owner
- **AND** an implementation used only by tests does not become a production dependency

#### Scenario: Host and compiler select different implementations

- **WHEN** a trailing star matches an empty name on Bun or a static import in a CommonJS file selects a different implementation
- **THEN** both reachable local sources need a production owner
- **AND** an earlier exact key still takes precedence over a wildcard
