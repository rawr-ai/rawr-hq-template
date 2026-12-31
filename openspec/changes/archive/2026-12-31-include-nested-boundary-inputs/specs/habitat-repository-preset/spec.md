## ADDED Requirements

### Requirement: Boundary checks cover nested projects in the checked directory

The full preset and checks-only adoption SHALL include Nx-visible files
under each boundary command's working directory in its effective inputs,
including files assigned to nested projects. The ordinary check SHALL
verify these inputs for each required boundary target.

#### Scenario: A nested provider changes after a successful parent check

- **GIVEN** the resource and provider each run `eslint .` from their own root
- **WHEN** a change in the provider introduces a forbidden import
- **THEN** native affected selection includes both boundary tasks
- **AND** the warm parent rejects the import just as a forced run does

#### Scenario: A file moves between providers in different resources

- **WHEN** a file moves between the two provider roots
- **THEN** both containing resources participate in affected boundary selection
- **AND** a resource with no other matching input remains unaffected

#### Scenario: An upgrade preserves an existing preset

- **WHEN** a consumer applies the migration to an adopted local preset default
- **THEN** the input is present once alongside the inferred and custom inputs
- **AND** repeating the migration preserves the resulting configuration

#### Scenario: A local override loses the directory input

- **WHEN** a project drops the required directory input and keeps the other inputs
- **THEN** ordinary verification rejects that boundary target even if the provider passes
