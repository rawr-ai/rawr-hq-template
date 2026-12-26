## ADDED Requirements

### Requirement: A manifest edit cannot expose support code through a package entry

A direct source entry that violates placement SHALL fail both the standalone full check and the ordinary workspace check, including after warm task results. The two paths SHALL report the same declaration and repair. Scope-limited checks and catalog discovery SHALL remain available.

#### Scenario: Only the public address changes

- **WHEN** the repository check passed and a package now exports an existing support module
- **THEN** the next ordinary and standalone checks both identify the export
- **AND** restoring an owned source destination clears the fault without a cache reset
