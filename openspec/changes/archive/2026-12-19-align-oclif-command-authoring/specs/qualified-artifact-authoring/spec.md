## MODIFIED Requirements

### Requirement: External extension creation is portable outside Nx

`habitat cli extension create` MUST project the native extension generator
entrypoint owned by `@habitat-ai/cli` while its working directory is a foreign
directory with no Habitat or Nx workspace. The generator MUST require one
explicit destination and produce a self-contained genuine external Oclif
extension package with no workspace-relative runtime dependency. It MUST NOT
call Oclif extension mutation, load generated code, or claim activation.

On repeat creation the generator MUST recognize exact previously generated
Core 4 manifests and README content for the requested extension on each
respective path. It MUST preserve those bytes and write current output only
on missing paths. Any other content that differs from current generated
output MUST count as divergent, including edits to version ranges or whitespace.

#### Scenario: Foreign-directory extension creation succeeds

- **WHEN** the installed Habitat CLI runs from a fresh foreign directory with
  isolated HOME/XDG roots, no Nx files, and an explicit empty destination
- **THEN** the extension package builds and its declared command tests pass from
  its own package contract
- **AND** Oclif installed state, external content, provider state, and app
  runtime state remain unchanged

#### Scenario: Extension collision blocks before write

- **WHEN** any planned extension path already contains divergent bytes
- **THEN** the operation rejects before the first write without installing,
  linking, or mutating Oclif state

#### Scenario: A previous extension survives a repeat invocation

- **WHEN** the destination contains either supported original Core 4 manifest
  and the original README for the same command
- **THEN** the generator leaves both files byte-for-byte unchanged
- **AND** any missing paths receive current output only after the complete
  plan passes validation

#### Scenario: A new extension documents the tested package manager

- **WHEN** the generator creates a new extension in an empty destination
- **THEN** its README provides the Bun commands to install, build and test it
- **AND** its package declares the Core 5 dependency directly
