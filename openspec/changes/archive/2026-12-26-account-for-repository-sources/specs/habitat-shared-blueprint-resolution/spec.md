## ADDED Requirements

### Requirement: Repository source has a finite role outside production

Full placement SHALL account for live Git-visible JavaScript and TypeScript modules outside production locations. Unclaimed source SHALL fail even when it has no caller. The finding SHALL name the unexpected path, the required ownership and a repair. A repository-only role MUST NOT grant production status, replace a required kind, or admit root `src/`. An existing local rule, project name, coverage pattern or source import alone MUST NOT supply a role.

#### Scenario: A repository tool gains a helper

- **WHEN** a qualified local version-three structure scope marks an exact file or closed set of exact required direct files for repository use
- **THEN** full placement accepts those files for that purpose
- **AND** a new adjacent worker, an imported but undeclared helper and a worker moved under a new directory each need their own ownership
- **AND** the same files remain ineligible as production imports, public exports and package commands

#### Scenario: A declaration loses its authority

- **WHEN** the selected overlay or role disappears, uses an unbounded selector or cannot be admitted
- **THEN** it supplies no source role
- **AND** old structure documents keep their prior topology semantics
- **AND** ordinary discovery and focused checks remain usable to repair the declaration

#### Scenario: A root or renamed file has no reference

- **WHEN** a source file exists under root `src/`, at the workspace root or under a newly named directory without an admitted owner
- **THEN** the standalone full check and explicit placement resolution report the file
- **AND** repair restores the earlier report using one shared inventory observation per request
