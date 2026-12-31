## ADDED Requirements

### Requirement: A closed local directory participates in affected selection

Habitat SHALL include each literal closed directory admitted by a local
structure rule in the Nx inputs for that rule and its owner's `check:policy`.
The input SHALL cover the path itself and Nx-visible descendants, even
when the directory is absent or a selector excludes the changed path.
Authored coverage SHALL remain independently effective.

#### Scenario: A new file creates an unapproved direct child

- **GIVEN** A closes B's test directory and selects only TypeScript files
- **WHEN** the only change adds `test/new/note.md` in B
- **THEN** an affected request for the rule and policy selects both tasks in A
- **AND** the reported unexpected child is `test/new`, as in a forced check

#### Scenario: An optional root changes kind

- **GIVEN** an absent literal closed directory is allowed to match nothing
- **WHEN** an Nx-visible file appears at that exact path
- **THEN** the rule and owner are selected and report the wrong root kind
- **AND** removing the file restores the valid state

#### Scenario: A rule moves to another directory

- **WHEN** an author changes the admitted literal closed directory
- **THEN** the next affected selection follows the new root
- **AND** the former root alone no longer selects this rule unless another
  input covers it

#### Scenario: An independent selector reaches outside the directory

- **GIVEN** a selector covers TypeScript files outside the closed directory
- **WHEN** a matching file changes and a named input shares the selector's spelling
- **THEN** the rule and its owner remain selected
- **AND** an unrelated edit outside both inputs does not select the rule
  through either input
