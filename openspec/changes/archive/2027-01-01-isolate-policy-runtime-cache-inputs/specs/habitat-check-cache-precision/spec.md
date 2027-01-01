## ADDED Requirements

### Requirement: Policy reuse follows the installed evaluator

Focused rules and owner checks SHALL include the workspace Bun configuration,
root dependencies, installed registry resolutions and declared patch contents
in their cache identity. When Habitat cannot establish a stable evaluator,
it SHALL disable reuse for the affected checks. A narrower runtime input
SHALL preserve both native affected selection and any direct file input.

#### Scenario: A declared patch changes in place

- **GIVEN** a passing policy result and a declared patch to its SDK
- **WHEN** the patch changes a rule at the same path and the author installs it
- **THEN** ordinary execution reports the new violation as fresh execution does
- **AND** the old passing result cannot satisfy a repeat of the changed check
- **AND** the result is correct even if the daemon has yet to observe the edit

#### Scenario: A check intervenes before installation

- **GIVEN** a declared patch has changed but the old SDK rule is still installed
- **AND** a check passes with that old rule
- **WHEN** the author installs the changed SDK rule and repeats the check
- **THEN** the result agrees with fresh execution of the installed rule
- **AND** the intermediate pass cannot mask a new violation

#### Scenario: Only an unrelated workspace dependency changes

- **GIVEN** a frozen, isolated registry install with no workspace path into
  the evaluator and default dependency selection
- **WHEN** a non-root workspace adds or removes an edge to an existing workspace
  without changing any shared resolution or the root importer
- **THEN** the native affected graph still selects the policy checks
- **AND** a check whose other inputs are unchanged can reuse its result
- **AND** a check that reads the edited manifest or whole lockfile runs again

#### Scenario: Resolution or selection needs a wider input

- **WHEN** a changed root importer, package resolution or declared patch can
  alter execution, or a custom affected mode requires a whole-file input
- **THEN** the relevant change remains visible to the policy check
- **AND** a local evaluator dependency whose code can change independently of
  its locked locator prevents reuse
