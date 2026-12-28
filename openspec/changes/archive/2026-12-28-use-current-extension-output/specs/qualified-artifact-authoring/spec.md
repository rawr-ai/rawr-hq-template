## MODIFIED Requirements

### Requirement: External extension creation is portable outside Nx

`habitat cli extension create` MUST project the native extension generator
entrypoint owned by `@habitat-ai/cli` while its working directory is a foreign
directory with no Habitat or Nx workspace. The generator MUST require one
explicit destination and produce a self-contained genuine external Oclif
extension package with no workspace-relative runtime dependency. It MUST NOT
call Oclif extension mutation, load generated code, or claim activation.

On repeat creation the generator MUST check all planned paths against
current output before staging a write. It MUST preserve exact existing files
and fill only missing paths. If any existing planned file differs, the
generator MUST refuse the whole plan, identify the path and explain how to
generate a separate copy for comparison.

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

#### Scenario: A previous or customized file prevents partial repair

- **WHEN** an older generated manifest, an older README or a customized file
  differs from current output and another planned file is missing
- **THEN** generation fails before staging the missing file
- **AND** the destination remains unchanged and the diagnostic names the
  differing file

#### Scenario: Current files permit repair

- **WHEN** some planned files are missing and every existing planned file
  matches the current generator output exactly
- **THEN** only the missing files receive current output

#### Scenario: A new extension documents the tested package manager

- **WHEN** the generator creates a new extension in an empty destination
- **THEN** its README provides the Bun commands to install, build and test it
- **AND** its package declares the Core 5 dependency directly and its Node engine
  matches the current CLI requirement
