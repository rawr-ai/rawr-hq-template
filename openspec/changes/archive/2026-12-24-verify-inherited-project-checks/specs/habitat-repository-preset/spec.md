## ADDED Requirements

### Requirement: A reviewed selection survives deletion

A standalone project using the full Habitat check SHALL retain a reviewable
expectation independent of current discovery. It SHALL distinguish a reviewed
empty project from a missing expectation or an omitted owner. The catalog
remains the only source of selected rules. The record MUST NOT select
rules, copy the SDK's rule inventory or depend on installation paths.

#### Scenario: A new project has no product owners

- **WHEN** a developer checks a fresh standalone foundation before generating
  a product
- **THEN** the reviewed empty state passes with its workspace checks intact
- **AND** a native Nx project with no Habitat policy can run its own checks

#### Scenario: An owner, definition or overlay changes

- **WHEN** a required manifest disappears, even the last one, or its
  placement, selection, local assets or overlay no longer match review
- **THEN** the full check fails and identifies the owner and the discrepancy
- **AND** ordinary execution and repeat setup cannot approve the change

#### Scenario: An author reviews an intentional change

- **WHEN** an author proposes an addition, update or removal
- **THEN** the proposal can be inspected before replacement and committed
  with the affected source
- **AND** adding one generated owner cannot accept unrelated drift
- **AND** a package upgrade that preserves the selected policy and its
  provenance leaves the record unchanged

### Requirement: One full check verifies its own foundation

The standalone check SHALL invoke one native Nx graph through both
`bun run check` and its installed pre-push hook. Success MUST require the
workspace verifier to run, every required owner's own dependencies to be
connected, the effective tasks to implement their required checks and Nx
to succeed. A missing prerequisite SHALL yield a remedy identifying the
affected owner or foundation file. Failure and cancellation MUST propagate.

#### Scenario: A scheduled check has moved

- **WHEN** a service's boundary task is scheduled only by another project
- **THEN** the full check names the disconnected service and dependency
  even if the set of scheduled tasks is unchanged

#### Scenario: Nx can succeed without the verifier

- **WHEN** the tooling project or plugin disappears, or a successful
  replacement task stands in for the verifier
- **THEN** the full check fails even on an empty foundation and after an
  earlier successful invocation
- **AND** a focused or affected Nx command does not claim full coverage

#### Scenario: An override changes the check

- **WHEN** a selected configuration or override substitutes a successful
  command, weakens required inputs or detaches an owner check
- **THEN** full verification fails and names the affected target
- **AND** additional native `verify` work and inherited dependencies remain
  usable when they preserve the required checks

#### Scenario: A rule is inert for one governed file

- **WHEN** an owner has authored inputs subject to the preset boundary
  rule, but an effective configuration ignores one input or disables that
  rule there
- **THEN** the check identifies the affected input even if ESLint exits zero

### Requirement: Installed consumers can adopt and undo the full check

The released CLI SHALL support fresh creation and explicit adoption in a
Bun and Nx workspace. Adoption MUST preserve unrelated consumer checks and
refuse an ambiguous replacement before changing consumer files. Repeating
a completed adoption MUST preserve consumer edits and reviewed requirements.

#### Scenario: An existing check belongs to the consumer

- **WHEN** a workspace has an incompatible root scheduler
- **THEN** adoption identifies the conflict without overwriting it
- **AND** an independent nonrecursive check can participate once through
  the native `verify` extension after the author resolves the conflict

#### Scenario: An application upgrades and rolls back

- **WHEN** a consumer upgrades its published pair with core and local
  selections, then restores the earlier pair and matching project files
- **THEN** each matching combination passes and a changed required
  selection or an incompatible foundation fails with repair guidance
- **AND** a workspace using only the standalone CLI keeps that path
