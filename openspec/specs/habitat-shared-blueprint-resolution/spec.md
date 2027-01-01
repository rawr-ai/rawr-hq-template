# habitat-shared-blueprint-resolution Specification

## Purpose
Define how an installed Habitat release supplies one exact shared blueprint set
while each consumer repository retains authority over its instances and local
policy.
## Requirements
### Requirement: Selected package members are exact blueprint authority
The Habitat catalog SHALL admit the ordered unique blueprint members declared
by the selected policy pack, SHALL resolve every member and runner asset inside
that package root, and SHALL reject a missing, escaping, mismatched, duplicate,
or malformed member.

#### Scenario: Package member resolves
- **WHEN** the selected SDK manifest names an admitted blueprint file whose id,
  version, and runner assets match the member declaration
- **THEN** the catalog resolves that blueprint with exact policy-pack
  provenance

#### Scenario: Package member is invalid
- **WHEN** a member path escapes the selected package, does not name a regular
  file, conflicts with another member, or disagrees with the parsed definition
- **THEN** catalog resolution rejects the complete request without falling back
  to repository policy

### Requirement: Repositories own instances without copying shared law
A repository SHALL select package-owned blueprints only through local
`habitat.toml` instances. Habitat initialization SHALL NOT copy shared
blueprint definitions or runner assets into the repository.

#### Scenario: Installed consumer selects package blueprint
- **WHEN** a clean consumer installs the fixed Habitat SDK/CLI release and adds
  a valid instance manifest for a packaged blueprint
- **THEN** resolve, check, and inferred Nx application targets use the packaged
  definition without a local blueprint copy

#### Scenario: Repeated initialization is inert
- **WHEN** an already initialized consumer repeats the Habitat initializer
- **THEN** its repository policy and integration files remain byte-identical

### Requirement: Selected blueprints bind source topology to project
Each selected blueprint SHALL expose only its required `project` anchor root.
Every source-specific native structure scope SHALL bind that root and SHALL
carry its exact `src/**` path in the blueprint-owned `relativePath`. Instance
manifests SHALL NOT supply an independent `source` root.

#### Scenario: Source topology resolves from project
- **WHEN** an admitted instance binds `project` and its selected blueprint
  evaluates a source-specific structure scope
- **THEN** the scope resolves its blueprint-owned `src/**` path below project
  without a caller-authored source binding

#### Scenario: Instance attempts source redirection
- **WHEN** an instance manifest supplies a `source` root
- **THEN** catalog resolution rejects it as an unknown root role

### Requirement: Conflicting definition copies fail closed

An exact checked-in copy of a selected package definition SHALL be
non-authoritative and resolve with package provenance. A local definition with
the same id and version but different admitted content SHALL reject catalog
resolution.

#### Scenario: Producer source equals packaged definition

- **WHEN** the Habitat repository contains the exact source definition used to
  build a selected package member
- **THEN** the catalog reports one package-owned definition and one set of
  applications

#### Scenario: Local definition conflicts with package

- **WHEN** a repository declares different admitted content at a selected
  package member's id and version
- **THEN** catalog resolution rejects the conflicting identity

### Requirement: Package assets preserve provenance through execution
Resolved definitions, applications, and runner assets SHALL distinguish local
repository provenance from selected policy-pack provenance. Package assets
SHALL execute from their resolved package path and SHALL NOT be projected as
workspace file inputs.

#### Scenario: Nx hashes package authority
- **WHEN** Nx projects an application backed by a package-owned runner asset
- **THEN** the target hashes the exact Habitat CLI/SDK dependency closure and
  does not add the package asset as a workspace path

#### Scenario: Local overlay remains local
- **WHEN** a repository-owned compatibility rule resolves beside package
  applications
- **THEN** its manifests, runner assets, and subjects remain repository inputs
  with local provenance

### Requirement: Resource failure law is package-owned

The released `resource@1` and `resource@2` blueprints SHALL reject explicit
unqualified global `Error` and same-source `Error` subclasses in production
resource/provider Effect failure channels, while admitting contract-owned or
provider-owned tagged failures and native Effect catch construction.

#### Scenario: Untyped failure channel is rejected

- **WHEN** a resource or provider declares global `Error` or a same-source
  `Error` subclass in an explicit Effect failure channel
- **THEN** the exact selected resource failure application reports the source as nonconforming

#### Scenario: Typed resource failure is admitted

- **WHEN** a resource contract owns a tagged failure and a provider translates
  vendor failure into that type
- **THEN** the exact selected resource failure application reports no finding for that declaration

### Requirement: Public release is one fixed Habitat pair
The activation capability SHALL ship through the existing fixed
`@habitat-ai/sdk` and `@habitat-ai/cli` release group as one ordinary minor
release. No additional public workspace package SHALL be required by a
consumer.

#### Scenario: Registry-installed product works
- **WHEN** a disposable Nx consumer installs the released CLI and its exact SDK
  dependency from npm
- **THEN** package resolution, checking, target inference, initialization, and
  repeated initialization pass without a repository checkout or private
  implementation package

#### Scenario: Candidate source remains inactive
- **WHEN** the SDK ships a blueprint authoring directory that is absent from
  `habitat-pack.json`
- **THEN** catalog resolution does not admit or expose that blueprint as
  selectable package authority

### Requirement: Successor definition versions are complete exact identities

Each blueprint version SHALL be a complete, independently resolvable
definition. Version 1 SHALL remain at the blueprint root. A canonical decimal
successor version `N >= 2` SHALL live at `versions/N/blueprint.toml`, declare
the same blueprint id and exact version `N`, and own every runner asset it
references beneath that version closure. Selection SHALL activate exactly the
requested id and version. A successor SHALL NOT inherit, traverse to, fall
back to, or rewrite assets from another version.

The admitted `service@2` and `resource@2` definitions SHALL preserve their
respective version-1 structure and semantic law while owning version-qualified
rule identities and narrower declared `rootPatterns`. This equality is an exact
property of those two admitted successors, not a promise that arbitrary future
versions are semantic equivalents.

#### Scenario: Existing and successor selections coexist

- **WHEN** a package contains both version 1 and a canonical successor for one blueprint id
- **THEN** a version-1 instance resolves only the version-1 closure
- **AND** a successor instance resolves only the exact successor closure
- **AND** selecting the successor emits no version-1 application for that instance
- **AND** both definitions retain their own applications, provenance, and cache inputs

#### Scenario: A successor locator disagrees with its definition

- **WHEN** a successor directory is noncanonical or its manifest id/version disagrees with its locator
- **THEN** catalog resolution rejects the complete definition before application emission

#### Scenario: A successor asset is missing

- **WHEN** a selected successor references an asset absent from its own version closure
- **THEN** catalog resolution rejects the successor rather than borrowing the version-1 asset

### Requirement: Both SDK producer projects select complete structure rules

The Habitat repository SHALL select `runtime-schema@1` for the private
runtime schema adapter and `terminal-sdk@1` for the public SDK. Each SHALL
have one project anchor, one enforced structure rule and one owner in the
existing Nx schedule. The SDK SHALL carry both definitions and their runner
assets through the ordinary policy pack while preserving existing member
bytes and paths. Installation alone SHALL NOT select either instance.

#### Scenario: The producer checks both projects

- **WHEN** Habitat resolves its own project and policy graphs
- **THEN** `runtime-schema` at `packages/core/runtime/schema` remains a package-less project with no private project dependencies
- **AND** `@habitat-ai/sdk` at `packages/core/sdk` retains its existing public faces and private assembly edges
- **AND** each project check reaches its own selected structure rule

#### Scenario: The installed rules distinguish support files

- **WHEN** a repository selects both definitions from the installed SDK
- **THEN** the private adapter admits TypeScript helpers and tests and rejects a package manifest
- **AND** the SDK admits typed modules and the existing web and restricted-build assets in their own fixture locations
- **AND** a mixed asset in a similarly named or nested ordinary fixture fails with its path and the selected rule
- **AND** removing the misplaced files restores a passing check

### Requirement: The policy pack describes project locations once per kind

The selected SDK SHALL supply a closed protocol-2 pack. Each group declares a unique id, an ordered nonempty set of exact positive versions and a placement. A production placement SHALL declare an ordered nonempty set of bounded path templates. A template can name a repository location or a location relative to a separately selected, top-level parent kind. A star SHALL occupy exactly one whole project-name segment. A tooling placement SHALL grant no production location.

The catalog SHALL derive the canonical file for each version, validate its declared identity and assets under the selected package root, and preserve the group's placement and exact versions in the resolved pack. It MUST reject ambiguous templates, unknown or nested parent references, malformed paths, unsorted or repeated identities, extra fields, and other protocol versions. A template MUST NOT activate any blueprint.

#### Scenario: One location has independent versions

- **WHEN** two projects select different shipped versions of a kind at distinct permitted roots
- **THEN** each selection resolves only its own declared rules, runner assets and owner
- **AND** one placement declaration governs both locations

#### Scenario: The pack cannot assign a unique role

- **WHEN** templates from different groups match the same root, including after expanding a parent
- **THEN** the catalog rejects the pack before emitting applications

### Requirement: A full check compares occupied projects with packaged selections

An unfiltered check SHALL validate production placement against the selected pack. It SHALL reject a displaced production kind, a project at a reserved location that selects the wrong kind or a local substitute, a nested project missing its declared parent and an occupied independent child directory missing its selection. A parent's selection SHALL NOT authorize a child. An occupied child directory has visible project contents beneath the mount. A file directly beside the directories does not establish a child project.

Use the same source inventory as other check applications. Missing required observations MUST fail the full decision. Findings SHALL identify the location, expected selection and remedy. Ordinary discovery and explicitly filtered checks SHALL remain available for diagnosis. A full check SHALL retain application outcomes alongside placement findings.

#### Scenario: Surviving files lose their selection

- **WHEN** a resource remains selected and a provider directory still has source after the provider's manifest and project file disappear
- **THEN** the full check fails at the provider path and names the required packaged kind
- **AND** restoring the selection and project repairs the check without reselecting the parent

#### Scenario: A local rule passes in a provider directory

- **WHEN** a local blueprint checks a file successfully in the place reserved for a provider
- **THEN** the unfiltered result reports that rule's success and the provider's placement failure
- **AND** a scoped check of that rule still reports its own outcome

#### Scenario: A project moves intact

- **WHEN** the public SDK project moves to an unrelated tools directory with an updated project root and a valid file layout
- **THEN** the full check identifies the actual root and its expected package location

#### Scenario: Legitimate independent roots

- **WHEN** a repository contains a service namespace with a leaf service, a resource with independently selected providers, direct family helpers and a locally governed tool outside production locations
- **THEN** placement accepts those arrangements without producing new applications or inferring any child from its path

#### Scenario: A selection loses its parent

- **WHEN** a provider still selects a packaged definition but its enclosing resource manifest is missing
- **THEN** the full check identifies the missing resource and the dependent provider

#### Scenario: The repository has no production projects

- **WHEN** the inventory contains no occupied production projects and no production selections
- **THEN** the complete placement check succeeds with no synthetic owners
- **AND** an inventory failure still fails the full check even if there are no rule applications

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

### Requirement: Source occupying a production location requires a selected project

An unfiltered check SHALL identify live Git-visible JavaScript and TypeScript modules included in catalog discovery at or beneath the production locations in the selected pack. Existing directory exclusions apply even to tracked outputs. The check SHALL report a missing owner even without a caller, a project file or a package manifest. It SHALL name the source, expected kind and remedy, retain existing independent selection failures and use the shared inventory. It MUST NOT activate a project or treat local rule coverage as a production owner.

#### Scenario: A project disappears before its last source file

- **WHEN** a file remains under an app location with no project selection
- **THEN** both the standalone and ordinary workspace checks identify the file and the missing app
- **AND** restoring the app and moving its source back under that selection clears the finding

#### Scenario: Alternative anchors for one kind

- **WHEN** one selected service owns private nested code and another selected service occupies a namespace
- **THEN** placement accepts both
- **AND** an unselected sibling in the namespace cannot use the other service's selection

#### Scenario: A surviving project file groups only compatible repairs

- **WHEN** one missing service retains a project file and has source and tests
- **THEN** the check reports one missing service
- **AND** a project file at a namespace with a selected child cannot combine the findings for two missing siblings

#### Scenario: Distinct kinds at different depths

- **WHEN** a module occupies a specific SDK location inside a broader package location
- **THEN** the package selection alone cannot supply the SDK selection

#### Scenario: Support, navigation and empty directories

- **WHEN** tooling outside the pack's production locations, author guidance and empty directory markers remain without production selections
- **THEN** the full check requires no synthetic applications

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

### Requirement: Production references need a production destination

Full placement SHALL apply the package source ownership decision to relative module destinations observed by the shipped TypeScript compiler under Habitat's bundler settings. It SHALL also check any distinct exact workspace source explicitly addressed by that reference and relative compiler path references. The observation SHALL use the existing live inventory and read only canonical, Git-visible production sources as compiler inputs. A failure to read an origin MUST be actionable. A reference finding SHALL identify the origin, reference, destination and repair.

#### Scenario: A nested helper loads a project fixture

- **WHEN** a production file imports a helper and that helper imports a file from its project's test directory
- **THEN** placement reports the helper and the fixture
- **AND** the reverse import from a test into production remains possible

#### Scenario: The compiler selects a declaration outside all production projects

- **WHEN** a type reference in a production file names a relative JavaScript address and TypeScript selects an unowned declaration file
- **THEN** placement reports the written path and actual declaration
- **AND** moving the declaration into an appropriate selected owner and updating the reference removes the finding

#### Scenario: A relative import selects a directory

- **WHEN** an observed relative import selects a directory whose package metadata supplies a declaration
- **THEN** placement checks that declaration independently and, for a runtime reference, also checks the local source selected by Bun even when the directory has no index
- **AND** an explicitly type-only reference needs no runtime lookup
- **AND** an unselected index or entry alone creates no finding for that reference

#### Scenario: A compiler directive includes a declaration

- **WHEN** a relative triple-slash path or type directive selects a support declaration, including by an extensionless path
- **THEN** placement identifies the source file and that declaration
- **AND** a path directive alone does not imply a directory index

#### Scenario: A selected provider needs its resource contract

- **WHEN** a selected provider imports its separately admitted resource's production contract
- **THEN** placement finds both owners and leaves project direction to the existing dependency checks
- **AND** a local tool or proof file cannot borrow the surrounding owner's production role

#### Scenario: The compiler needs only positive workspace evidence

- **WHEN** a workspace includes tests, unreferenced repository tools, dependency installations and built outputs
- **THEN** the compiler observation does not read their contents to classify a production import
- **AND** the absence of a compiled output alone creates no placement finding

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

### Requirement: A production source retains its owner across module spellings

Full placement SHALL check the ownership of a relative module's literal and resolved source destinations, including the relative URL pathname and a Bun query's underlying source. It SHALL check the live source files addressed by a package export pattern, including repeated substitutions and nested alternatives. It SHALL retain an exact runtime file in preference to a Bun fallback and preserve TypeScript's separate resolution. Both surfaces MUST use the existing workspace observation and report the declaration or caller, destination and repair. They MUST NOT execute modules or inspect another workspace.

#### Scenario: A tool loads under a URL spelling

- **WHEN** a production import adds a query or fragment to a reviewed repository tool, or percent-encodes a character in its filename
- **THEN** the finding preserves the reference and names the actual tool
- **AND** the equivalent spelling for admitted production source is allowed

#### Scenario: A wildcard exports a test

- **WHEN** the target of an export pattern names a live test file, even under a conditional fallback or beside a more specific null entry
- **THEN** the package entry fails with the relevant field and file
- **AND** narrowing the pattern to admitted production files clears that finding

#### Scenario: A substituted segment repeats

- **WHEN** the target is `./test/*-*.mjs`
- **THEN** the declaration covers `./test/k-k.mjs` and leaves `./test/k-j.mjs` alone
- **AND** a literal key with no star performs no substitution
- **AND** a key ending in a star also covers the empty capture accepted by Bun

#### Scenario: Bun loads a typed implementation

- **WHEN** a JavaScript address reaches an existing TypeScript implementation through the workspace's Bun substitution
- **THEN** the implementation needs a production owner even if the compiler returned a declaration
- **AND** absent sources and ignored generated output cannot supply ownership evidence

### Requirement: Production ownership follows used private package imports

Full placement SHALL check local source destinations of private package imports reached through production references. It SHALL use the closest live package manifest, respect exact and more specific matching keys, and keep a used implementation accountable when a declaration resolves elsewhere. A failure MUST identify the production caller, written private name, destination and remedy. The check MUST reuse the existing workspace observation without evaluating consumer modules.

#### Scenario: Only the package map changes

- **WHEN** an application maps a used private name or pattern to test code under a runtime condition while its types still resolve to production
- **THEN** the standalone and ordinary workspace checks report the support dependency
- **AND** redirecting the same name to production clears the finding

#### Scenario: A mapping has no production caller

- **WHEN** a mapping to a tool is unused, shadowed by a closer package or only imported by test code
- **THEN** that mapping does not create a production reference

#### Scenario: A declaration has no runtime import

- **WHEN** an explicitly erased private import resolves to a declaration
- **THEN** the declaration needs a production owner
- **AND** an implementation used only by tests does not become a production dependency

#### Scenario: Host and compiler select different implementations

- **WHEN** a trailing star matches an empty name on Bun or a static import in a CommonJS file selects a different implementation
- **THEN** both reachable local sources need a production owner
- **AND** an earlier exact key still takes precedence over a wildcard

### Requirement: Production imports retain their owners through local TypeScript paths

Full placement SHALL check the local workspace files a production reference selects through `paths` or `baseUrl` in the nearest TypeScript configuration. It SHALL use the same production ownership decision as a relative import. Configuration is limited to canonical Git-visible workspace input and its relative local bases. No extra project graph, filesystem enumeration or execution of workspace code is permitted.

#### Scenario: A change in an inherited configuration redirects a type

- **WHEN** a production module re-exports a type and a relative base maps its name into a test directory
- **THEN** the unfiltered CLI and ordinary workspace check report the caller, reference, destination and remedy
- **AND** restoring the production target clears both findings without a cache reset

#### Scenario: The application overrides a shared alias

- **WHEN** the closest configuration replaces an inherited mapping, or an exact alias wins over a wildcard
- **THEN** the chosen source needs an owner
- **AND** unused or shadowed mappings alone do not introduce dependencies

#### Scenario: A value has separate declarations and code

- **WHEN** a local path supplies an approved declaration and falls back to a test implementation at runtime
- **THEN** a production value import reports the implementation
- **AND** a type-only reference checks the declaration alone

#### Scenario: A configuration has bad input

- **WHEN** a relevant local configuration is unreadable or its path table cannot be used safely
- **THEN** placement gives a repair at that configuration without following a link or throwing a defect
- **AND** discovery and focused checks remain available

### Requirement: A compiled package entry keeps the source owner's role

For a direct local TypeScript build with explicit source and output directories, full placement SHALL apply the existing production ownership decision to the source addresses behind a declared package module entry. This includes conditional and pattern exports and separate declarations. When every candidate is ineligible, the check MUST report the manifest, declaration, output, possible sources and repair. The decision SHALL use the shared workspace observation without running consumer code or scanning outputs. It MUST NOT assert build membership, successful emission or package contents.

#### Scenario: A browser export exposes a private test

- **WHEN** a resource builds a private test and a production contract
- **AND** the browser entry points at the test output while the default and types point at production
- **THEN** both ordinary checks identify the private source even on an empty output tree
- **AND** removing only the browser entry repairs the finding with warm caches

#### Scenario: A declared pattern points at a provider

- **WHEN** an export pattern maps to an independently selected production provider
- **THEN** that provider retains its own production role
- **AND** a separate declaration directory cannot hide a private test exposed by another entry

#### Scenario: Two private files share an output address

- **WHEN** a private test is the only build input at a declared address
- **AND** a second private file could produce the same output name
- **THEN** the declaration still fails with one finding naming the candidates
- **AND** the finding does not claim which source the compiler used

#### Scenario: Output alone cannot establish the source

- **WHEN** a package uses a different builder, lacks an explicit source root or disables the relevant emit
- **THEN** placement does not invent a source from a matching base name
- **AND** files in nested compiler output directories cannot supply inputs to a second projection
- **AND** a mixture of eligible and ineligible candidates needs native evidence to identify the emitter

### Requirement: Private source belongs to one declared native application

Full placement SHALL grant private production membership only through an enforced qualified local overlay with an adjacent version-three structure document and explicit `sourceRole = "private"`. The scope MUST identify a literal `<project>/src` directory. A closed scope MUST require a nonempty set of distinct direct source files. An open scope MUST list a nonempty set of distinct source files in `members` relative to the source root. Neither form admits other selectors or optional roots. Only an open private scope may declare `members`. The exact parent MUST have canonical Git-visible `project.json` and `package.json` declaring a named application and a named private package. The role MUST NOT create a packaged kind, public face, command, task or host selection.

#### Scenario: One application has a separate checker

- **WHEN** the existing local checker reviews an exact private set under a native project whose name differs from its package name
- **THEN** unfiltered check and explicit placement resolution recognize exactly those members under the native project
- **AND** the checker retains its existing policy ownership

#### Scenario: Removing a marker grants nothing

- **WHEN** either source role is removed, a rule is absent or advisory, or only an unmarked scope, coverage, private package or project remains
- **THEN** no private right arises and otherwise unowned files fail full placement
- **AND** existing repository scopes retain their prior behavior alongside private scopes and unknown roles remain invalid

#### Scenario: Stronger ownership wins

- **WHEN** a private scope claims workspace-root source, an excluded tree, a selected or reserved location, a mounted child, or files already claimed by another role or project
- **THEN** placement rejects the claim and preserves the required kind and any independent selection failure
- **AND** a missing parent declaration cannot borrow authority from an ancestor

#### Scenario: Live evidence changes after a cache hit

- **WHEN** a member is missing, linked, ignored or added without review, a direct-file declaration is opened without an exact list or a selector becomes patterned, or either manifest disappears or loses eligibility
- **THEN** both full placement surfaces fail with the offending path and repair using the shared inventory
- **AND** restoring the evidence repairs placement without requiring a build

#### Scenario: A native route imports a component in a sibling directory

- **WHEN** one open private scope lists a route, a nested component and a declaration file alongside unlisted stylesheets and guidance
- **THEN** full placement recognizes exactly the listed modules, including unimported modules, under the parent application
- **AND** ordinary structure scopes still enforce their own direct-child constraints and the closed private form still refuses extra files

#### Scenario: A module appears beside an asset

- **WHEN** an unlisted source module appears in an open application’s source tree, even inside a directory previously containing only assets
- **THEN** explicit placement and unfiltered check report the extra path and how to review or remove it
- **AND** neither a matching glob nor an asset can confer source membership

#### Scenario: A listed path crosses an ownership boundary

- **WHEN** a listed path crosses another project or package root, an excluded directory, a linked or tracked non-file ancestor, or relies on a noncanonical spelling
- **THEN** placement refuses the path and withholds the private member list
- **AND** a sibling fixture outside the member’s ancestry cannot take its ownership

#### Scenario: The name of a directory reaches a private file

- **WHEN** a relative value import selects a private file or a bare directory index, or a checked package's `main` or `module` selects that file
- **THEN** the import succeeds only from the same private application and the package entry fails
- **AND** a sibling directory's manifest cannot hide a file selected before directory lookup
- **AND** an erased import or exact package export alone does not request the runtime directory fallback

### Requirement: Private source keeps its boundary across observed addresses

Full placement SHALL check private members as production callers. It MUST authorize each observed private destination only for production members of the same scope. It SHALL reject production references to repository support and keep private files ineligible as targets of checked package entries. The check SHALL retain existing resolution of literal, substituted, type and runtime addresses.

#### Scenario: A private module is also a compiler input

- **WHEN** a sibling and a foreign production caller reach the same private helper
- **THEN** the sibling succeeds and the foreign caller fails even if the helper is already a compiler input
- **AND** relative paths, query variants, local package imports and TypeScript paths resolving to that destination give the same result
- **AND** a bare name alone cannot establish a crossing when the destination lies outside the observation

#### Scenario: A runtime module uses test support

- **WHEN** a private module imports a tool or test through a local alias
- **THEN** placement identifies the caller, reference, resolved target and repair
- **AND** production observation does not need to read test or tool callers

#### Scenario: A compatibility root skips ordinary module checks

- **WHEN** the private parent adds exports, main, module, browser, types, typings, bin, directories.bin or an implicit root index module
- **THEN** both placement surfaces reject the face even outside reserved roots, with or without a compatibility owner and even for absent build outputs
- **AND** an observed module entry or command from the workspace root or a selected or reserved production package targeting private source also fails

### Requirement: The full workspace verifier confirms private project identity

Successful explicit placement resolution SHALL expose the derived private project names, roots and exact sorted workspace-relative members when present. Ordinary discovery MUST omit this observation. The existing full workspace verifier MUST compare names, roots and the closest project for every member with the current Nx project graph independently of task selection before issuing its receipt. It MUST NOT launch a second scheduler or require activation.

#### Scenario: A declared owner is missing from the graph

- **WHEN** static placement succeeds but the application node is missing, ambiguous, renamed, retyped or rooted elsewhere
- **THEN** the full verifier refuses the receipt with the expected identity and location
- **AND** standalone checks make no live graph claim and ordinary discovery and focused checks remain usable

#### Scenario: The host excludes the command

- **WHEN** the project matches but a host-only task selection omits its build and tests
- **THEN** private placement and graph identity can pass without adding any project task
- **AND** neither result certifies that a host used the files

#### Scenario: An inferred project takes part of the source tree

- **WHEN** Nx assigns a listed module to a project rooted between that module and the declared application
- **THEN** the full verifier names the conflicting path and refuses its receipt even when the task selection omits the nested project
- **AND** a project in a sibling directory does not change the module’s owner

### Requirement: Addressed local vendor modules need production ownership

Full placement SHALL check a local JavaScript or TypeScript destination under
a `vendor` directory when a checked package entry or production module
reference addresses it. An enclosing project MUST NOT confer production
membership on that file. The check SHALL preserve the existing explicit
compiler output projection, use the shared source inventory, and leave discovery,
compiler inputs and rule subject selection unchanged.

#### Scenario: A package exports a file without a caller

- **WHEN** a checked package names a live local vendor module directly, through a conditional alternative or through an export pattern matching a Git-visible file
- **THEN** explicit placement and the unfiltered check report the manifest, declaration, destination and repair for an unowned source
- **AND** removing the export restores the prior result with the unused file still present

#### Scenario: A value reference has an adjacent declaration

- **WHEN** a production import or re-export resolves to a local vendor implementation beside a type declaration
- **THEN** full placement reports the caller, reference, implementation and remedy
- **AND** placing the vendor directory under an admitted project's source directory cannot grant it a production role

#### Scenario: A local value import omits the extension

- **WHEN** a relative value import loads a vendor module by an extensionless name or directory index
- **THEN** placement checks the runtime file even if the compiler selects a declaration or finds no module
- **AND** a type-only import of the declaration does not select a sibling implementation

#### Scenario: Live and missing addresses differ

- **WHEN** a concrete package entry or production reference reaches an ignored file or a file through a link under `vendor`
- **THEN** the missing Git entry or noncanonical spelling cannot hide that destination
- **AND** a separately discovered, owned directory named `Vendor` retains its existing role
- **AND** a genuinely absent file alone has no source owner to evaluate, even while its path remains in Git

#### Scenario: A build or installation supplies the implementation

- **WHEN** an explicit supported compiler projection maps the package entry to an admitted production source
- **THEN** the presence of that output in a warm checkout does not introduce a new direct source finding
- **AND** a bare import of an installed package continues to use normal dependency resolution
