## ADDED Requirements

### Requirement: Each Grit program accounts for every explicit file

Habitat SHALL require every native Grit program to report every distinct
explicit file argument in its own loaded paths before accepting its result.
Habitat SHALL preserve the selected order, argument spelling, duplicates,
and the distinction between files and directory walks. A missing file SHALL
produce an `InvalidOutput` evaluation failure identifying that file. The
failure SHALL prevent a passing result for the affected check and its owner.

#### Scenario: A skipped file accompanies a readable file
- **WHEN** a rule selects two files and Grit reports only the readable one
- **THEN** the check identifies the missing file even if Grit exits successfully
- **AND** the focused and owner checks both fail on repeated Nx runs

#### Scenario: A directory contributes other paths
- **WHEN** a batch selects a directory and an explicit file
- **THEN** a walked file with the same basename cannot satisfy the explicit argument
- **AND** Grit may report walked children without listing the directory itself

#### Scenario: A second program skips a file
- **WHEN** one program loads the entire selection and a subsequent program omits a file
- **THEN** the first program's evidence cannot satisfy the second program

#### Scenario: An explicit file appears twice
- **WHEN** the same file argument occurs twice and Grit reports its spelling once
- **THEN** Habitat accepts that coverage if all other required files are present
- **AND** the original invocation retains both arguments

#### Scenario: A file-only batch reports an unrelated path
- **WHEN** a program reports a loaded path or finding outside the file-only selection
- **THEN** Habitat rejects the report

#### Scenario: The author repairs the input
- **WHEN** every selected file is readable and Grit reports the complete selection
- **THEN** Habitat reports ordinary rule violations as findings
- **AND** a clean result remains eligible for normal Nx reuse
