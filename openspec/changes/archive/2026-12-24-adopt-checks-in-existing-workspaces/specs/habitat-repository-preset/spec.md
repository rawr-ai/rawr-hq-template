## ADDED Requirements

### Requirement: An existing workspace can adopt only the verified check

The installed CLI SHALL offer an explicit check-only initialization mode
for Bun and Nx workspaces with a reviewed selection. This mode MUST reuse
the preset check and MUST NOT update the reviewed selection, install tools,
activate hooks or change unrelated repository settings.

#### Scenario: An earlier preset has local development settings
- **WHEN** the author previews check-only initialization with customized
  trust, formatting, test inputs, CI and hook behavior
- **THEN** Nx shows only the check changes and no file changes on disk
- **AND** applying the proposed changes preserves those settings
- **AND** repeating the operation produces no further changes

#### Scenario: A workspace has native checks and no preset caller
- **WHEN** the author has installed the tools and reviewed the selection
- **THEN** the author can adopt the caller, verifier and required inputs
  without accepting a full repository preset
- **AND** the generator explains where custom setup needs to invoke the
  caller and how to retain active ESLint boundaries
- **AND** the ordinary check detects a removed owner and a lost dependency
  even after a successful cached run
- **AND** a native check connected through the author’s chosen verification
  step runs once and its failure still fails the command

#### Scenario: Setup encounters a conflicting check
- **WHEN** adopting the check would replace an unrecognized scheduler,
  caller, reserved target or incompatible input
- **THEN** the operation identifies the conflict and a repair before writing
  files and preserves the existing work

#### Scenario: There is no usable reviewed selection
- **WHEN** the required record is missing or malformed
- **THEN** check-only setup refuses before writing any file

#### Scenario: A previously reviewed owner has disappeared
- **WHEN** the author repeats setup with a valid but stale record
- **THEN** the record remains byte-for-byte identical
- **AND** the ordinary check still names the missing owner

#### Scenario: A cache input indirectly excludes governed tests
- **GIVEN** two projects already have a dependency
- **WHEN** a named input or object fileset excludes the test containing
  a cross-project import from the required check's inputs
- **THEN** the verifier rejects the narrowing even after a cached pass
- **AND** an additive project input preserves the check and its caching
