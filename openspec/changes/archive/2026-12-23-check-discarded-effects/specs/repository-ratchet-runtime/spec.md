## ADDED Requirements

### Requirement: A discarded Effect fails the platform check

The platform SHALL use one pinned Effect language service for editor diagnostics
and required semantic checks. Each public project check SHALL reach one shared
Nx task that runs the native compiler with access to the workspace's declarations.
Project typechecks SHALL continue to run the existing compiler and enforce
their own package constraints.

#### Scenario: An author forgets to run an Effect

- **WHEN** an author calls a selected SDK operation inside a function and discards
  its Effect without otherwise introducing a TypeScript error
- **THEN** the configured language server reports the discarded Effect on that line
- **AND** the full and affected repository checks fail through the shared task
- **AND** returning the Effect or yielding it in a generator clears that finding

#### Scenario: An incomplete scan cannot stand in for a successful check

- **WHEN** the project omits eligible TypeScript source, fixtures or tests,
  or the compiler no longer diagnoses a discarded SDK Effect
- **THEN** the activation check fails
- **AND** a required declaration missing from a clean checkout must be built
  or restored before the task can pass

#### Scenario: A result is reused only for the same inputs

- **WHEN** an eligible source, test, compiler setting, dependency identity or
  required declaration changes
- **THEN** the shared task considers that change in its Nx cache identity
- **AND** an unchanged repeat can reuse the verified result
