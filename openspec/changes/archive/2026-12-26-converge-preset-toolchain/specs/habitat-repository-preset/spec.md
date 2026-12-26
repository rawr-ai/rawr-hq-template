## ADDED Requirements

### Requirement: Workspace upgrades converge on the current toolchain

Before 1.0 the preset SHALL target one Bun and Nx toolchain per release.
Initialization, check-only adoption and generated pin migration MUST refuse
conflicting tool selections before writing. Same-version plugins SHALL
follow the installed Nx migration group. Independent packages keep their
own versions.

#### Scenario: A workspace has a mismatched Nx companion

- **WHEN** a declared same-version companion differs from the supported Nx version
- **THEN** setup names the conflict and directs the author to native Nx migration
- **AND** it leaves the workspace unchanged

#### Scenario: The preceding release upgrades through Nx

- **WHEN** the author finishes Nx's plan and applies the current Habitat migration
- **THEN** recognized generated packages advance together to the current release
- **AND** author-maintained checks and custom pins remain unchanged
- **AND** applying the plan again leaves manifests and the frozen lock unchanged

#### Scenario: The ESLint configuration must remain in the cache key

- **WHEN** a required boundary check loses its always-hashed workspace ESLint input or changes its scope
- **THEN** the ordinary check fails even if all the expected tasks remain present
- **AND** restoring the native input restores the check
