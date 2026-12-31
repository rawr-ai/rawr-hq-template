# habitat-repository-preset Specification

## Purpose

Define what the installed Habitat CLI creates in a Bun and Nx repository,
what it activates after Git initialization and what the consumer owns.
## Requirements
### Requirement: Habitat provides a Bun Nx repository preset
The released `@habitat-ai/cli` package SHALL expose an Nx generator named `preset`
that creates the portable Habitat repository spine in a Bun workspace. The
generator MUST require `packageManager` equal to `bun` and MUST refuse any
alternate package-manager artifact before its first Tree write.
The generated package SHALL select the exact supported Bun and Nx versions.

#### Scenario: Bun workspace is created
- **WHEN** Nx invokes the installed Habitat preset with `packageManager` equal to
  `bun`
- **THEN** the resulting repository contains the portable Bun, Nx, TypeScript,
  Biome, and Habitat architecture-policy configuration
- **AND** the repository uses the installed `@habitat-ai/cli/nx-plugin`

#### Scenario: Non-Bun or unstated workspace is refused
- **WHEN** Nx invokes the Habitat preset without `packageManager` equal to `bun`
- **OR** the repository contains an alternate package-manager artifact
- **THEN** generation fails before the first Tree write

### Requirement: The generated spine is portable and closed
The preset SHALL generate only generic repository scheduler, source-quality,
workspace-kind, and Habitat integration anchors. It MUST NOT generate producer or
consumer product inventory, `.habitat` policy selections, AGENTS content, package
aliases, release groups, hosted CI policy, or product-specific source exclusions.

#### Scenario: Consumer receives no producer state
- **WHEN** the preset completes in a new repository
- **THEN** no Habitat producer path, Rawr identity, product project, blueprint
  selection, or release configuration is present
- **AND** installed Habitat blueprints remain package-owned rather than copied into
  the consumer

#### Scenario: Root scripts remain scheduler faces
- **WHEN** Nx builds the generated project graph
- **THEN** root scheduler scripts are excluded from package-script target inference
- **AND** they delegate to native Nx targets without calling themselves

#### Scenario: Build scheduling is graph-closed
- **WHEN** an existing Bun Nx repository begins without named inputs
- **THEN** the preset installs the generic `default` and `production` inputs
- **AND** a real project build resolves the preset-owned build target defaults

### Requirement: Preset creation and repository activation remain truthful
The preset SHALL leave hook files and Git configuration untouched because Git does
not yet exist. The installed `init` generator SHALL remain the sole post-Git hook
installation and activation surface.

#### Scenario: Pre-Git preset does not claim activation
- **WHEN** Nx runs the preset before repository Git initialization
- **THEN** the generator performs no Git mutation and returns successfully with
  ordinary repository files only

#### Scenario: Post-Git initialization activates hooks
- **WHEN** Git exists and the consumer invokes the installed `init` generator
- **THEN** Husky configures the repository hook path
- **AND** the Habitat pre-push and marked Codex contributions are active without
  replacing unrelated consumer hooks

### Requirement: Generation is repeatable and preserves ownership
The preset and initializer SHALL be byte-stable after convergence. Unrelated
consumer-owned files and configuration MUST remain unchanged.
Generic workspace-kind roots SHALL be additive, while an incompatible value in a
preset-owned Nx, TypeScript, toolchain dependency, Bun resolution field, or Bun
patch for a foundation tool, an incompatible Habitat-owned predecessor, or a
duplicate contribution MUST be refused rather than silently combined. An empty preset-owned foundation file
SHALL be completed; a conflicting nonempty preset-owned foundation file SHALL be
refused.
The exact native Nx custom-preset named inputs SHALL be admitted only as the
vendor bootstrap that the same generator invocation replaces.

#### Scenario: Repeat changes nothing
- **WHEN** the same installed preset planner or initializer runs after convergence
- **THEN** it produces no Tree mutation

#### Scenario: Consumer configuration survives adoption
- **WHEN** an existing Bun consumer has unrelated Nx plugins, Codex hook groups, or
  a nonempty pre-push hook
- **THEN** Habitat preserves those values while adding only its named missing
  contributions

#### Scenario: Reserved foundation conflict is refused
- **WHEN** an existing Bun consumer assigns incompatible behavior to a preset-owned
  Nx scheduler key, TypeScript foundation option, tool dependency, or Bun
  resolution control, or foundation-tool patch
- **THEN** the preset fails before its first Tree write

#### Scenario: Empty foundation anchor is completed
- **WHEN** an existing Bun consumer contains an empty preset-owned foundation file
- **THEN** the preset writes the canonical foundation content

#### Scenario: Conflicting foundation anchor is refused
- **WHEN** an existing Bun consumer contains noncanonical behavior in a
  preset-owned foundation file
- **THEN** the preset fails before its first Tree write

### Requirement: Installed-package acceptance uses native package and Nx surfaces
Release acceptance SHALL inspect the packed preset factory and schema, exercise
native Bun/Nx generation, and test `nx add` from a fixture where
`@habitat-ai/cli` is initially absent. Existing-repository adoption MUST begin
from an empty Nx configuration and exercise one real project build. Acceptance
MUST distinguish file generation from post-Git hook activation.

#### Scenario: Packed candidate creates and adopts a repository
- **WHEN** acceptance installs the packed Habitat products through native package
  and Nx commands
- **THEN** preset discovery, dependency closure, generated graph, repeated
  generation, and post-Git initialization all pass
- **AND** no workspace path or producer source is required at runtime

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

### Requirement: A reviewed selection survives deletion

A standalone project using the full Habitat check SHALL retain a reviewable
expectation independent of current discovery. It SHALL distinguish a reviewed
empty project from a missing expectation or an omitted owner. The catalog
remains the only source of selected rules. The record MUST NOT select
rules, copy the SDK's rule inventory or depend on installation paths.

#### Scenario: A new project has no product owners

- **WHEN** a developer checks a fresh standalone foundation before generating
  a product
- **THEN** the reviewed empty state passes with its workspace checks intact
- **AND** a native Nx project with no Habitat policy can run its own checks

#### Scenario: An owner, definition or overlay changes

- **WHEN** a required manifest disappears, even the last one, or its
  placement, selection, local assets or overlay no longer match review
- **THEN** the full check fails and identifies the owner and the discrepancy
- **AND** ordinary execution and repeat setup cannot approve the change

#### Scenario: An author reviews an intentional change

- **WHEN** an author proposes an addition, update or removal
- **THEN** the proposal can be inspected before replacement and committed
  with the affected source
- **AND** adding one generated owner cannot accept unrelated drift
- **AND** a package upgrade that preserves the selected policy and its
  provenance leaves the record unchanged

### Requirement: One full check verifies its own foundation

The standalone check SHALL invoke one native Nx graph through both
`bun run check` and its installed pre-push hook. Success MUST require the
workspace verifier to run, every required owner's own dependencies to be
connected, the effective tasks to implement their required checks and Nx
to succeed. A missing prerequisite SHALL yield a remedy identifying the
affected owner or foundation file. Failure and cancellation MUST propagate.

#### Scenario: A scheduled check has moved

- **WHEN** a service's boundary task is scheduled only by another project
- **THEN** the full check names the disconnected service and dependency
  even if the set of scheduled tasks is unchanged

#### Scenario: Nx can succeed without the verifier

- **WHEN** the tooling project or plugin disappears, or a successful
  replacement task stands in for the verifier
- **THEN** the full check fails even on an empty foundation and after an
  earlier successful invocation
- **AND** a focused or affected Nx command does not claim full coverage

#### Scenario: An override changes the check

- **WHEN** a selected configuration or override substitutes a successful
  command, weakens required inputs or detaches an owner check
- **THEN** full verification fails and names the affected target
- **AND** additional native `verify` work and inherited dependencies remain
  usable when they preserve the required checks

#### Scenario: A rule is inert for one governed file

- **WHEN** an owner has authored inputs subject to the preset boundary
  rule, but an effective configuration ignores one input or disables that
  rule there
- **THEN** the check identifies the affected input even if ESLint exits zero

### Requirement: Installed consumers can adopt and undo the full check

The released CLI SHALL support fresh creation and explicit adoption in a
Bun and Nx workspace. Adoption MUST preserve unrelated consumer checks and
refuse an ambiguous replacement before changing consumer files. Repeating
a completed adoption MUST preserve consumer edits and reviewed requirements.

#### Scenario: An existing check belongs to the consumer

- **WHEN** a workspace has an incompatible root scheduler
- **THEN** adoption identifies the conflict without overwriting it
- **AND** an independent nonrecursive check can participate once through
  the native `verify` extension after the author resolves the conflict

#### Scenario: An application upgrades and rolls back

- **WHEN** a consumer upgrades its published pair with core and local
  selections, then restores the earlier pair and matching project files
- **THEN** each matching combination passes and a changed required
  selection or an incompatible foundation fails with repair guidance
- **AND** a workspace using only the standalone CLI keeps that path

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

### Requirement: A reviewed workspace can require local executable tasks

The existing reviewed record SHALL allow an author to require a project-local
task independently of a Habitat policy selection. The full workspace check
SHALL verify each requirement against the same scheduled graph used by the
command and hook. It MUST identify the affected project and task on failure.

#### Scenario: A task disappears after a warm run

- **WHEN** a required task is missing, resolves to a no-op, runs continuously
  or is disconnected from its project's check
- **THEN** the ordinary check and pre-push hook fail even if another project
  schedules a similarly named task or previous outputs remain cached
- **AND** restoring the local executable and its dependency restores success

#### Scenario: Nx selects a different package script

- **WHEN** the effective configuration selects an alternate package script
- **THEN** the verifier checks that script in the project's manifest
- **AND** a missing or blank selected script fails even if the inferred
  metadata still names a working default script

#### Scenario: A project groups native checks

- **WHEN** a project chooses a native task behind a local grouping target
- **THEN** the full check accepts the executable through that local group
- **AND** checks with existing direct requirements retain their direct edges

#### Scenario: An application reviews a change

- **WHEN** an author runs selection review or repeats check-only setup
- **THEN** existing explicit task requirements remain intact, including
  requirements for native projects and names missing from the graph
- **AND** an intentional rename succeeds after the requirement, executable
  and dependency agree
- **AND** an independent approved copy can detect removal of the requirement

#### Scenario: A generator adds a package

- **WHEN** a generator adds a package to a verified foundation
- **THEN** it records the package typecheck and any enabled preset Effect
  diagnostics without enrolling unrelated work or a nested provider
- **AND** a change to the effective preset diagnostic command, working
  directory or required inputs fails verification
- **AND** native checks with their own commands remain supported

#### Scenario: A nested provider changes after a cached check

- **WHEN** a resource promises preset Effect diagnostics and has a selected
  nested provider
- **THEN** removing the provider source input fails the check
- **AND** with the input restored a changed provider receives fresh diagnostics

#### Scenario: The team requires no extra tasks

- **WHEN** the reviewed file omits task requirements
- **THEN** the existing owner checks, empty bootstrap and optional native
  projects keep working without a new configuration step

### Requirement: The workspace verifier checks current production locations

The existing uncached verifier SHALL request the same production placement decision as the unfiltered CLI from its current catalog resolution. It SHALL do so once per complete workspace check, independently of cached rule results. Missing owners and disconnected checks MUST remain independently detectable. Project discovery and each focused policy evaluation SHALL NOT repeat a full placement check.

#### Scenario: A cached workspace gains an unselected provider

- **WHEN** a user adds a provider directory with source and no selection after a successful workspace check
- **THEN** the next ordinary check fails at that provider with the required kind and remedy
- **AND** the installed pre-push hook gives the same verdict without a nested scheduler

#### Scenario: The location is repaired

- **WHEN** the user restores the authorized state and reruns the check
- **THEN** it succeeds without clearing caches or changing an unrelated approval

### Requirement: Ordinary checks observe direct package commands

The installed CLI and ordinary Nx check SHALL report the same direct command ownership failures through the existing placement decision without an additional scheduler or source inventory request.

#### Scenario: Only the registering manifest changes

- **WHEN** all project checks pass and a root package adds a command pointing to a repository tool
- **THEN** the unfiltered CLI and ordinary Nx check reject that target even with a warm cache
- **AND** restoring the declaration to a selected app launcher repairs the check

#### Scenario: The command file alone disappears

- **WHEN** a valid command file is removed while its registration remains
- **THEN** both checks report the absent target on a clean or warm run

### Requirement: A manifest edit cannot expose support code through a package entry

A direct source entry that violates placement SHALL fail both the standalone full check and the ordinary workspace check, including after warm task results. The two paths SHALL report the same declaration and repair. Scope-limited checks and catalog discovery SHALL remain available.

#### Scenario: Only the public address changes

- **WHEN** the repository check passed and a package now exports an existing support module
- **THEN** the next ordinary and standalone checks both identify the export
- **AND** restoring an owned source destination clears the fault without a cache reset

### Requirement: An internal source edit can invalidate a reviewed production entry

The installed standalone full check and ordinary workspace check SHALL apply the same relative reference decision even when the owner, package metadata and reviewed policy have not changed. Discovery and focused checks SHALL remain available without this observation.

#### Scenario: A warm project changes one implementation file

- **WHEN** both checks passed before an internal file began importing a test fixture
- **THEN** both checks identify the offending reference without an ownership or graph change
- **AND** repairing the reference permits both checks to pass without a cache reset

### Requirement: Ordinary placement distinguishes check inputs from application sources

The generated workspace SHALL remain usable without a production project. The installed check caller and active workspace ESLint configuration SHALL retain their repository roles, including when a local wrapper calls the checker. These controls MUST NOT authorize neighboring files or production reuse. A cached policy selection MUST NOT conceal a new unowned source.

#### Scenario: An installed workspace changes without adding a project

- **WHEN** a workspace with a successful ordinary check gains an unowned worker in a new directory
- **THEN** the installed CLI and ordinary check identify the same source and remedy
- **AND** removing the worker restores success without resetting caches

#### Scenario: A repository role changes

- **WHEN** a repository owner expands a local role to include a new helper
- **THEN** the ordinary check requires review of the changed overlay
- **AND** reviewing the intended change grants no production rights and does not implicitly admit any sibling

#### Scenario: A required source disappears outside the cached rule's coverage

- **WHEN** a reviewed structure requires a repository file and the author deletes that file without changing a covered cache input
- **THEN** the full CLI and ordinary workspace checks identify the missing path even on a rule cache hit
- **AND** restoring the file restores the previous verdict without clearing the cache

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

### Requirement: The preset requests affected policies directly

The full preset's `ci:affected` script SHALL request `check:policy` with
`build`, `check` and `test` in one native Nx affected command. Nx SHALL
retain responsibility for task selection, dependencies and result reuse.
Affected feedback MUST NOT claim full coverage.

#### Scenario: An independent project owns the rule

- **WHEN** the default Nx task selection matches an edited file to a
  policy task but does not select that owner's parent check
- **THEN** the affected command includes the policy task and fails when
  the policy rejects the edit

#### Scenario: An owner has two paths into the graph

- **WHEN** the same task is affected directly and required by a selected check
- **THEN** it appears once in the scheduled graph

#### Scenario: No project defines a policy task

- **WHEN** the workspace has no `check:policy` targets
- **THEN** the command retains the existing build, check and test selection

### Requirement: Existing presets can adopt affected policy feedback

The CLI's native Nx migration SHALL update only the original affected
script of a recognized full preset. It MUST leave other scripts intact
and make no further change on replay. Checks-only initialization MUST
preserve the author's affected command.

#### Scenario: An existing full preset upgrades

- **WHEN** the installed migration recognizes the original full scheduler
- **THEN** it updates the affected command without changing other settings
- **AND** applying the full preset directly also accepts the previous command

#### Scenario: The scheduler is custom or incomplete

- **WHEN** the migration finds a customized affected command or cannot
  recognize the full scheduler
- **THEN** it leaves the consumer's scripts untouched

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

### Requirement: The full check detects source missing from Nx

The ordinary workspace check SHALL identify the reviewed owner and path
when a live, Git-visible JavaScript or TypeScript module subject to
boundary checks is absent from that project's Nx file map. The check
MUST obtain source evidence independently of the tasks in the graph.
Use the closest actual project and its approved identity. A parent’s
approval alone cannot make a nested project a reviewed owner.

#### Scenario: The last source disappears from the map

- **WHEN** an ignore hides a tracked provider module and Nx drops the provider's boundary task
- **THEN** the full check names the provider, the file and how to restore coverage

#### Scenario: A sibling keeps the task alive

- **WHEN** an ignored tracked test changes but another visible file still gives the owner a successful cached check
- **THEN** full verification fails even if the scheduled tasks succeeded
- **AND** restoring visibility permits the normal rule to check that test

#### Scenario: Staging changes membership without changing the file

- **WHEN** a developer force-stages a regular source file that was ignored and absent from Nx
- **THEN** the next full check detects the missing input without a cache reset
- **AND** removing that file from the working tree leaves no live source to report for that path

#### Scenario: Git sees a new test before it is staged

- **WHEN** a developer creates a test or declaration in a reviewed project and only Nx ignores it
- **THEN** full verification reports the path even before the developer stages it
- **AND** the developer can restore coverage without changing policy approval

#### Scenario: A tracked link becomes ordinary source

- **WHEN** Git still records a link that the developer replaced with a regular module or a directory containing a Git-visible module
- **THEN** the verifier detects the missing module in the reviewed project
- **AND** the verifier stops at a live symbolic link when inspecting a missing path

#### Scenario: A consumer reads the catalog

- **WHEN** a consumer requests discovery or prints a placement report
- **THEN** verification does not add a source listing to the command output or approved policy
