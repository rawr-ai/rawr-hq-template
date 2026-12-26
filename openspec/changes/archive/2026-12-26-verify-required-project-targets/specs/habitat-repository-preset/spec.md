## ADDED Requirements

### Requirement: A reviewed workspace can require local executable tasks

The existing reviewed record SHALL allow an author to require a project-local
task independently of a Habitat policy selection. The full workspace check
SHALL verify each requirement against the same scheduled graph used by the
command and hook. It MUST identify the affected project and task on failure.

#### Scenario: A task disappears after a warm run

- **WHEN** a required task is missing, resolves to a no-op, runs continuously
  or is disconnected from its project's check
- **THEN** the ordinary check and pre-push hook fail even if another project
  schedules a similarly named task or previous outputs remain cached
- **AND** restoring the local executable and its dependency restores success

#### Scenario: Nx selects a different package script

- **WHEN** the effective configuration selects an alternate package script
- **THEN** the verifier checks that script in the project's manifest
- **AND** a missing or blank selected script fails even if the inferred
  metadata still names a working default script

#### Scenario: A project groups native checks

- **WHEN** a project chooses a native task behind a local grouping target
- **THEN** the full check accepts the executable through that local group
- **AND** checks with existing direct requirements retain their direct edges

#### Scenario: An application reviews a change

- **WHEN** an author runs selection review or repeats check-only setup
- **THEN** existing explicit task requirements remain intact, including
  requirements for native projects and names missing from the graph
- **AND** an intentional rename succeeds after the requirement, executable
  and dependency agree
- **AND** an independent approved copy can detect removal of the requirement

#### Scenario: A generator adds a package

- **WHEN** a generator adds a package to a verified foundation
- **THEN** it records the package typecheck and any enabled preset Effect
  diagnostics without enrolling unrelated work or a nested provider
- **AND** a change to the effective preset diagnostic command, working
  directory or required inputs fails verification
- **AND** native checks with their own commands remain supported

#### Scenario: A nested provider changes after a cached check

- **WHEN** a resource promises preset Effect diagnostics and has a selected
  nested provider
- **THEN** removing the provider source input fails the check
- **AND** with the input restored a changed provider receives fresh diagnostics

#### Scenario: The team requires no extra tasks

- **WHEN** the reviewed file omits task requirements
- **THEN** the existing owner checks, empty bootstrap and optional native
  projects keep working without a new configuration step
