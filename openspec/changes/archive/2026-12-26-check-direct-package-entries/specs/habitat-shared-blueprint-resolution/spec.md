## ADDED Requirements

### Requirement: Direct package source entries need production ownership

Full placement SHALL check the repository package and packages at selected or reserved production locations. It SHALL inspect concrete JavaScript and TypeScript source files directly named in `exports`, including conditions and fallback arrays, and in string `main`, `module`, `browser`, `types` and `typings` fields. An observed source MUST be canonical and Git-visible, with a nearest admitted production owner. An owner's project-level `test/` tree and its build and test configuration MUST remain support code. A finding SHALL identify the manifest, declaration, destination and remedy. The decision SHALL use the existing shared inventory and preserve more specific public-interface rules.

#### Scenario: A repository tool becomes an import

- **WHEN** a private root package names a reviewed documentation tool as an export
- **THEN** full placement rejects the declaration while the tool's own checks can still pass
- **AND** removing or blocking that export restores the prior placement result

#### Scenario: A conditional destination reaches a fixture

- **WHEN** an app export points to production code by default and to a test file for another condition
- **THEN** placement reports the test destination even if this runtime uses the default
- **AND** renaming the condition or moving the test entry into a fallback array does not change that obligation

#### Scenario: A resource exposes an independent provider entry

- **WHEN** the package targets a production file of its separately selected provider
- **THEN** the different manifest and source owners alone produce no issue
- **AND** an intervening local selection cannot borrow an outer production owner

#### Scenario: Generated targets have no observed source by that address

- **WHEN** a package names a build output under an excluded directory
- **THEN** the presence of that output in a warm checkout has no effect on the direct source check
- **AND** the check establishes no provenance for the output

#### Scenario: A package reaches outside its directory

- **WHEN** a parent-relative `main` points at a repository tool
- **THEN** placement checks the owner of the resolved file
- **AND** a path outside the workspace fails before any external file is read

#### Scenario: A file resolves under a different spelling

- **WHEN** the host can open a source through a directory link or a case variant missing from the inventory
- **THEN** placement rejects the alias
- **AND** a genuinely absent address alone does not establish a source or its owner
