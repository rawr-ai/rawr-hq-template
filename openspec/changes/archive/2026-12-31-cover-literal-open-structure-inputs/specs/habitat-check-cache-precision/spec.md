## ADDED Requirements

### Requirement: An open local directory tracks the names it constrains

For an admitted local open directory with a literal root, Habitat SHALL
include each representable literal required or forbidden child in the
inputs of its focused rule and its owner's `check:policy`. A single
directory input SHALL cover those children instead when the root may be
absent or no required literal child can witness its presence. This
substitution SHALL apply only if there is at least one such child and
the root is not the workspace itself.

A representable name is an unambiguous literal in the structure pattern
syntax whose joined path is a safe repository-relative path within the
resolve schema's length limit. An unrepresentable name SHALL NOT prevent
an independent literal input from being derived.

Habitat SHALL preserve authored selectors, existing closed directory
inputs and reviewed policy identity. It SHALL NOT infer new inputs from
private membership, open allow lists, pattern expansion or current
filesystem matches. These guarantees concern changes visible to Nx.

#### Scenario: The first file under a forbidden child appears

- **GIVEN** A requires a test file in B's open test directory and forbids
  `undesired` there
- **WHEN** the only change adds `undesired/note.md` outside the authored
  selector
- **THEN** affected selection includes A's focused rule and policy owner
- **AND** the rule reports the forbidden child as in a forced check
- **AND** a permitted sibling outside all other inputs does not select
  the rule

#### Scenario: A required child disappears but its parent survives

- **WHEN** the last visible file under a required literal child is removed
- **THEN** the focused task and its owner are selected even if the
  parent directory remains present and a sibling rule also selects the owner

#### Scenario: A different child determines root presence

- **GIVEN** an optional directory requires `fixtures` when present
- **WHEN** the first visible file is `new/note.md` or a file appears in
  place of the directory
- **THEN** both tasks are selected and report the same failure as a
  forced check

#### Scenario: A mandatory root has only a literal prohibition

- **WHEN** removing its last permitted file removes the directory
- **THEN** the rule and owner are selected and report the missing root

#### Scenario: An open workspace has a required file

- **GIVEN** an open workspace root requires `AGENTS.md`
- **WHEN** an unrelated file changes outside all declared inputs
- **THEN** the workspace requirement alone does not select the rule
