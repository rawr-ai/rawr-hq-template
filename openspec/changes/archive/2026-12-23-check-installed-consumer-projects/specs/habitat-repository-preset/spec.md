## ADDED Requirements

### Requirement: Supported plugin packages resolve in a preset workspace

The Bun preset and its native upgrade SHALL include package roots for the
implemented plugin paths. They MUST preserve existing workspace exclusions
and refuse a newly introduced duplicate package name before writing.
Workspace membership MUST NOT select a blueprint or activate a plugin.

#### Scenario: A downstream app imports a plugin

- **WHEN** a Bun app depends on a supported plugin package through `workspace:*`
- **THEN** Bun resolves the local package from the app
- **AND** Habitat evaluates only the plugin's declared blueprint selection

#### Scenario: A newly included plugin would shadow a workspace package

- **WHEN** a new pattern admits a manifest whose name conflicts with another member
- **THEN** the generator identifies both manifests and stages no writes

### Requirement: Generated author projects check discarded Effects

When the preset owns Effect tooling, the CLI MUST use a project-local
TypeScript program for the editor and the required Effect check. Project
builds MUST preserve their source roots and declaration paths. The CLI SHALL
leave the active editor and unrelated compiler projects with the author.

#### Scenario: A warm project check sees a new test

- **WHEN** an author discards a returned SDK Effect in a test outside the package source directory
- **THEN** the ordinary project check fails with the Effect diagnostic
- **AND** returning the Effect clears it without adding test files to the build

#### Scenario: A consumer upgrades a generated service

- **WHEN** Nx applies the matched package migration to an adopted preset
- **THEN** the same generated projects receive the same diagnostic settings as a fresh workspace
- **AND** customized projects and existing Effect checks keep their settings
- **AND** recognized exact predecessor pins advance independently of diagnostic adoption
- **AND** repeating the upgrade leaves the resulting workspace and lock unchanged

#### Scenario: A package already has an Effect script

- **WHEN** an unrelated project declares a script named `diagnostics:effect`
- **THEN** its existing check does not start running that script because of the preset
