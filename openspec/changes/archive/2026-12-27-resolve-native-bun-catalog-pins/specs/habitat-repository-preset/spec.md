## ADDED Requirements

### Requirement: Verify declared versions through the workspace catalog

The preset SHALL validate supported Bun catalog selectors against the current
Nx tree in each dependency section where the declaration occurs. It SHALL
preserve valid selectors and their tables. The same version and placement
rules SHALL apply as for direct declarations.

#### Scenario: Nx upgraded a catalog before running the Habitat migration

- **WHEN** Nx updates the CLI and SDK in the selected catalog and the root still references that catalog
- **THEN** Habitat advances the recognized literal pins in generated packages and preserves the root manifest
- **AND** repeating the migration leaves the manifests and refreshed lockfile unchanged

#### Scenario: A tool declaration cannot establish the required pin

- **WHEN** a selected tool is missing from its catalog, duplicated across default tables, or resolves to an incompatible version in any checked section
- **THEN** Habitat reports the affected declaration and a repair before writing any files

#### Scenario: The preset fills missing tools

- **WHEN** an existing workspace declares a compatible tool through a named catalog
- **THEN** initialization preserves that reference and adds only missing tool declarations
