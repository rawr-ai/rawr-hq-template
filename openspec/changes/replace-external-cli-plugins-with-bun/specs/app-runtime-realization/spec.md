## MODIFIED Requirements

### Requirement: CLI source bundles preserve topic ownership

Each first-party CLI topic MUST own its command declarations, command bodies,
and private topic package. An application MUST select topic membership as cold
data. Derivation MUST retain exactly that selected membership and its native
source references. One topic-neutral private CLI source bundle projects this
cold inventory for Oclif's static explicit discovery and packed manifest.
Live compilation and adapter lowering MUST preserve the same exact selected
refs; the shared Oclif loader/harness MUST match those lowered callbacks to the
cold bundle before managed execution. Cold discovery acquires nothing and needs no
public compiler. The app, loader, public CLI package, adapter, and harness MUST NOT
re-author command bodies, infer topic membership, scan source directories, or
load an unselected topic. Private topic packages MUST NOT become public release
members.

For `@habitat-ai/cli`, the root Oclif `COMMANDS` inventory MUST map exactly two
explicitly admitted sources: (1) selected Habitat commands projected by
`createOclifSourceBundle(...)` into `sourceBundle.entries` and
`sourceBundle.COMMANDS`, and (2) the closed app-native command set attached
through the app-private `attachAppNativeCommand(...)` seam in
`apps/habitat/src/harness/oclif/source-bundle.ts`. That closed app-native set MUST
admit only the already-admitted `version:check` command and the seven canonical
external-extension commands (`plugins`, `plugins:inspect`, `plugins:install`,
`plugins:link`, `plugins:reset`, `plugins:uninstall`, `plugins:update`, with
native aliases `plugins:add`, `plugins:remove`, and `plugins:unlink`). Collision
with any selected Habitat command ID or duplicate app-native ID MUST refuse.
Public `@habitat-ai/cli/host` MUST NOT export `attachAppNativeCommand` or any
arbitrary root-command bypass. Exact root inventory validation in the Oclif
harness MUST still compare every loaded root command ID and exact class identity
(`===`) against that admitted two-source `COMMANDS` inventory before dispatch.
Live mounting and admission invocation MUST remain strictly scoped to
`sourceBundle.entries`; attached app-native commands MUST NOT enter
`sourceBundle.entries`, MUST NOT parse through Habitat's admission binding, and
MUST NOT start Habitat or install Habitat managed signal handlers. The curated
`habitat agent plugins` channel MUST remain selected SDK topic work through
`@habitat-ai/plugin-agent-plugins` and MUST NOT become an app-native command.

The native host MUST defer live Habitat startup until the selected Command's
single native parse admits input. Native Args/Flags parsers and flag
relationships retain admission authority; no second parser, validation DSL
or cached parsed-input replay is admitted. Cold app/provider declarations and
native discovery/Command construction are allowed before admission. Help,
app-native commands, external-plugin commands and refused first-party input MUST
NOT acquire Habitat resources. Command-specific canonical byte inputs MUST retain
their exact bounded invocation-local bytes rather than a trimmed or process-cached
string. Startup rollback MUST NOT await the pre-activation native Command that is
itself awaiting startup; activated command/finally/flush completion still precedes
process release. Native Config reloads do not constitute a second dispatch path.
Habitat's managed signal handling MUST begin only at admitted first-party binding,
before startup. Discovery, asynchronous parsing, app-native commands and
external-plugin commands retain native signal behavior; an open stdin parser
MUST NOT become unkillable because Habitat suppresses native termination before it
owns managed work.

#### Scenario: Native command input is refused

- **WHEN** native parsing rejects an unknown flag, incompatible mode or malformed
  command byte input
- **THEN** no Habitat startup or provider acquisition occurs
- **AND** Oclif retains native failure presentation and finalization

#### Scenario: Native parsing awaits input when a signal arrives

- **WHEN** a native parser awaits an open stdin pipe before first-party input
  admission and the terminal process receives a termination signal
- **THEN** native signal semantics remain unchanged and no Habitat startup occurs
- **AND** no abandoned parser, fabricated managed exit code or managed cleanup
  receipt is claimed

#### Scenario: Startup fails or cancellation arrives before activation

- **WHEN** an admitted Command awaits startup and acquisition fails or a signal
  arrives while acquisition is pending
- **THEN** owned acquisition settlement and rollback do not wait on that suspended
  Command, and no command body runs
- **AND** cancellation retained until acquisition settles does not claim immediate
  interruption of acquisition or early release of still-owned work

Habitat MUST govern the self-host and each selected first-party topic through
separate complete positive closed Oclif-app and CLI-topic blueprints. The app
law owns app/profile/entrypoint topology and selected topic membership; the
topic law owns one topic package, its `commands/` interior, and command-source
closure. Neither law may encode a product path, product niche, legacy negative
`forbids` corpus, alternate launcher, compatibility route, or another owner's
interior. Each law MUST activate only with its first conforming owner.

The Habitat self-host MUST use `plugins/cli/topics/foundation` /
`@habitat-ai/plugin-foundation` for `resolve`, `check`, and `hook`;
`plugins/cli/topics/authoring` / `@habitat-ai/plugin-authoring` for `cli command
create` and `cli extension create`; and `plugins/cli/topics/agent-plugins` /
`@habitat-ai/plugin-agent-plugins` for the curated lifecycle commands and the
qualified `.habitat/overlays/agent-plugin-lifecycle` policy. The app owns
selection of those topic packages and their profile/provider inputs, not their
command implementations or overlay interiors.

#### Scenario: Habitat compiles a selected command inventory

- **WHEN** the Habitat app selects one or more private CLI topics
- **THEN** the derived private source bundle contains exactly the selected
  topic-owned commands in `sourceBundle.entries`, live mounting verifies the
  compiled callbacks against that same selected inventory, and root discovery
  verifies every loaded root command ID and class identity against the exact
  disjoint union of selected Habitat commands and the closed app-native command
  set without scanning or reconstructing membership
- **AND** command bodies for selected topics remain owned by their topic packages
  while `@habitat-ai/cli` owns only the public host, loader, harness, closed
  app-native CLI commands (`version:check` and `plugins*`), and native Nx
  generator mechanics

#### Scenario: Closed app-native commands coexist with selected commands without SDK startup

- **WHEN** standard `Config.load({ root })` or the packed `habitat` binary
  discovers and dispatches an admitted app-native command (`version:check` or one
  of the seven `plugins` commands and their aliases)
- **THEN** Oclif discovers and dispatches it with exact root ID and class-identity
  validation and zero Habitat SDK startup, zero `sourceBundle.entries` membership,
  and zero provider acquisition
- **AND** adding an un-admitted root command, swapping a root command class, or
  attempting to import an arbitrary root-command bypass from `@habitat-ai/cli/host`
  fails before Oclif dispatch

#### Scenario: Unselected or public topic authority is attempted

- **WHEN** a loader discovers an unselected command directory, a public package
  claims a private topic, or an app/loader authors a first-party topic command body
- **THEN** compilation, package closure, or installed acceptance rejects before
  Oclif dispatch

#### Scenario: Oclif law ownership is inspected

- **WHEN** the Habitat app and selected CLI topics are checked against their
  active blueprints
- **THEN** one closed app law and one reusable closed topic law cover their
  distinct owner interiors
- **AND** no product identity, predecessor path, compatibility assertion, or
  duplicate app/topic law remains
