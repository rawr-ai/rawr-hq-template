## ADDED Requirements

### Requirement: Direct package commands enter through an admitted application

Full placement SHALL check the repository package and the package at each selected or reserved production project root for direct installed commands. It SHALL use the native registration and demand a live, Git-visible, canonical source file within the launcher or host source of an SDK-selected app at an authorized location. It SHALL identify the registering package, offending command or field, target and repair without executing the command or consulting an additional registry.

#### Scenario: A private root package exposes a reviewed tool

- **WHEN** a private root package maps a command to a checked repository tool
- **THEN** full placement rejects that command even when every local tool rule passes
- **AND** discovery and the focused tool check remain available

#### Scenario: A package uses its native launcher

- **WHEN** a root package registers a selected app's host source or an app package names its own launcher
- **THEN** both registrations are eligible regardless of launcher filename or app version
- **AND** changing just a package script or nested command metadata creates no installed command

#### Scenario: A command directory has multiple files

- **WHEN** a package registers a command directory
- **THEN** every immediate file must qualify, including files without an extension
- **AND** files inside a child directory do not become commands

#### Scenario: A target loses its owner or file identity

- **WHEN** a registered target is missing, aliased, outside the package, under a nested non-app owner, a cold declaration, in the app’s designated `test/` subtree or only available as generated output
- **THEN** full placement reports the failed ownership claim and how to repair it
- **AND** a local selection or a missing app manifest cannot silently supply the owner
