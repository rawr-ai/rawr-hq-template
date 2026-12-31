## ADDED Requirements

### Requirement: The preset requests affected policies directly

The full preset's `ci:affected` script SHALL request `check:policy` with
`build`, `check` and `test` in one native Nx affected command. Nx SHALL
retain responsibility for task selection, dependencies and result reuse.
Affected feedback MUST NOT claim full coverage.

#### Scenario: An independent project owns the rule

- **WHEN** the default Nx task selection matches an edited file to a
  policy task but does not select that owner's parent check
- **THEN** the affected command includes the policy task and fails when
  the policy rejects the edit

#### Scenario: An owner has two paths into the graph

- **WHEN** the same task is affected directly and required by a selected check
- **THEN** it appears once in the scheduled graph

#### Scenario: No project defines a policy task

- **WHEN** the workspace has no `check:policy` targets
- **THEN** the command retains the existing build, check and test selection

### Requirement: Existing presets can adopt affected policy feedback

The CLI's native Nx migration SHALL update only the original affected
script of a recognized full preset. It MUST leave other scripts intact
and make no further change on replay. Checks-only initialization MUST
preserve the author's affected command.

#### Scenario: An existing full preset upgrades

- **WHEN** the installed migration recognizes the original full scheduler
- **THEN** it updates the affected command without changing other settings
- **AND** applying the full preset directly also accepts the previous command

#### Scenario: The scheduler is custom or incomplete

- **WHEN** the migration finds a customized affected command or cannot
  recognize the full scheduler
- **THEN** it leaves the consumer's scripts untouched
