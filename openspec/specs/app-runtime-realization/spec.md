# app-runtime-realization Specification

## Purpose
Define how app-owned cold composition becomes an isolated running process through
Habitat's seven-phase runtime, preserving exact artifact handoffs, managed resource
and service lifetimes, native execution boundaries, and accepted public package
interfaces.
## Requirements
### Requirement: Application owners own cold composition and selection

Every application built on Habitat MUST own one import-safe `AppDefinition`, its
plugin membership, runtime profiles, one finite cold `ProcessCatalog`, and thin
entrypoints inside one semantic app and one app Nx project. `apps/habitat` is
the platform's self-hosted application for non-core platform capabilities; a
downstream product owns its app in its own repository. Those roles MUST remain
distinguishable in project metadata even though both conform to the same app
contract. A profile MUST select providers, config sources, process defaults,
and harness choices as cold data. A process is a catalog record, not another
app, blueprint kind, child Nx project, supervisor, or deployment unit. MCP is a
`server` surface/process projection, not a role, kind, app, service, provider,
or lifecycle owner. An app, profile, process record, or entrypoint MUST NOT
construct a provider, create an Effect scope or managed runtime, bind a live
service, lower a native payload, mount a host, or control a sibling process.

The app definition MUST live at `apps/<app-id>/<app-id>.app.ts`, and its catalog
MUST live at `apps/<app-id>/runtime/processes.ts`. Every thin entrypoint MUST
produce exactly one `Entrypoint` through `defineEntrypoint(...)`, thereby
selecting exactly one catalog process record, and then pass that exact artifact
to its sole future `startApp(...)` call. `startApp(...)` MUST consume the
artifact without reconstructing app, profile, process, entrypoint, or identity.
The artifact carries the immutable `RuntimeLaunchIdentity`
`{ app, process, entrypoint, deployment, source }`; each live invocation MUST
own only that process's lease, ManagedRuntime, resources, native handles,
health, and idempotent stop. Readiness and liveness MUST be distinct
process-local facts.
An entrypoint filename MUST name its mount or process role. A surface suffix
such as `<name>.mcp.ts` is valid only for an intentionally single-surface
server-process projection; an entrypoint that mounts several plugin surfaces
MUST use its mount or role identity.

The existing `app@1` blueprint and every packed byte in its declared closure
MUST remain unchanged. A future `app@2` successor MUST be complete and
independently resolvable from its own declared closure; it MUST NOT inherit,
fallback to, or mutate `app@1`. No current app selection advances to `app@2`
before its complete law, conforming owner, pack parity, and installed proof
co-land.

#### Scenario: Application process Entrypoint is selected and consumed

- **WHEN** a Habitat self-host or downstream product entrypoint module calls
  `defineEntrypoint(...)` with an app, profile, process, entrypoint id, and
  exact launch identity
- **THEN** it passes that exact selected `Entrypoint` artifact to its sole
  future `startApp(...)` call without reconstructing selection or identity
- **AND** no live resource exists before runtime provisioning

#### Scenario: Repository app topology is inspected

- **WHEN** Nx and Habitat classify projects beneath `apps/`
- **THEN** `apps/habitat` is Habitat's only production application project and
  each downstream product identity exists only in its own repository
- **AND** CLI, server, async, and web process roles are not peer app identities

#### Scenario: Habitat policy tool topology is inspected

- **WHEN** the complete Nx project inventory is inspected
- **THEN** `scripts/habitat` is exactly one `type:tool` / `role:architecture-policy`
  project and is not classified as an application
- **AND** no second Nx project claims that root

#### Scenario: App and entrypoint authoring is inspected

- **WHEN** a Habitat self-host or downstream product app definition and each process
  entrypoint are inspected
- **THEN** the app definition is named `<app-id>.app.ts`
- **AND** `runtime/processes.ts` owns one finite cold process catalog and each
  thin entrypoint module produces one `Entrypoint` via `defineEntrypoint(...)`
  and passes that exact artifact to its sole future `startApp(...)` call
- **AND** each entrypoint contains no provider acquisition, native mounting,
  sibling-process control, or lifecycle implementation
- **AND** a surface suffix appears only on a single-surface mount

#### Scenario: App blueprint versions resolve independently

- **WHEN** packed source and an isolated installed consumer resolve `app@1` and
  the future `app@2`
- **THEN** `app@1` remains byte-identical to its immutable current closure
- **AND** `app@2` resolves from a complete closure without reading, mutating, or
  falling back to `app@1`

#### Scenario: Two records from one app start independently

- **WHEN** server and async entrypoint modules each produce an `Entrypoint` via
  `defineEntrypoint(...)` for two records from the same app process catalog
- **THEN** their immutable launch identities, leases, ManagedRuntimes,
  resources, native handles, readiness, liveness, and stop handles are distinct
- **AND** stopping, restarting, or failing either invocation does not control or
  release its sibling

### Requirement: Habitat self-hosts its qualified non-core catalog service

The Habitat blueprint and rule-admission capability MUST be owned by the
ordinary service project at `services/catalog` with package identity
`@habitat-ai/catalog-service`. `apps/habitat` MUST select that service plus its
source-inventory and rule-evaluation resources through the same app, profile,
runtime, and service-binding contracts used by downstream applications. The
predecessor `services/habitat` path and `@habitat-ai/service` identity MUST NOT
remain as an alias, fallback, duplicate project, or import source.

#### Scenario: Habitat catalog ownership is inspected

- **WHEN** Nx, Habitat topology, package metadata, and imports are inspected
- **THEN** the catalog capability has exactly one service project and package
  identity at `services/catalog` / `@habitat-ai/catalog-service`
- **AND** every reader uses that identity and no predecessor owner remains

#### Scenario: Habitat command uses the catalog

- **WHEN** `habitat resolve`, `habitat check`, or `habitat hook` invokes the
  selected catalog capability
- **THEN** `apps/habitat` supplies only cold selection and the runtime binds the
  service and resources
- **AND** no command or module-global helper acquires a provider directly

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
through the existing app-private `attachAppNativeCommand(...)` seam in
`apps/habitat/src/harness/oclif/source-bundle.ts`. That closed app-native set
admits `version:check` together with the seven canonical external-extension
commands (`plugins`, `plugins:inspect`, `plugins:install`, `plugins:link`,
`plugins:reset`, `plugins:uninstall`, `plugins:update`, with native aliases
`plugins:add`, `plugins:remove`, and `plugins:unlink`). Map-key collision with
any selected Habitat command ID or duplicate app-native key MUST refuse at
`attachAppNativeCommand(...)`; Oclif assigns the runtime class ID during
explicit discovery. Public `@habitat-ai/cli/host` MUST NOT export
`attachAppNativeCommand` or any arbitrary root-command bypass.

Stock Oclif `Config.load({ root })` owns native root/core/`user`/`link`
discovery, alias/hook loading, and direct dispatch without `habitatRuntime` for
app-native and external-extension commands, while selected Habitat commands still
refuse without an admission binding. The nonterminal in-process Nx reader MUST
disable Oclif user and development plugin discovery. To reject root inventory
tampering, `createOclifHost` MUST use `loadNativeConfig()` to compare every
loaded root command ID against the exact admitted two-source `COMMANDS`
keys and verify strict class identity (`(await command.load()) === bundle.COMMANDS[id]`)
for every loaded root command before dispatch, rejecting missing, extra, or
class-swapped root commands with zero Habitat SDK startup. Live mounting and
admission invocation MUST remain strictly scoped to `sourceBundle.entries`;
attached app-native commands MUST NOT enter `sourceBundle.entries`, MUST NOT
parse through Habitat's admission binding, and MUST NOT start Habitat or install
Habitat managed signal handlers. The curated `habitat agent plugins` channel MUST
remain selected SDK topic work through `@habitat-ai/plugin-agent-plugins` and
MUST NOT become an app-native command.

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
  compiled callbacks against that same selected inventory, and `createOclifHost`
  verifies every loaded root command ID and strict class identity against the
  exact disjoint union of selected Habitat commands and the closed app-native
  command set without scanning or reconstructing membership
- **AND** command bodies for selected topics remain owned by their topic packages
  while `@habitat-ai/cli` owns only the public host, loader, harness, closed
  app-native CLI commands (`version:check` and `plugins*`), and native Nx
  generator mechanics

#### Scenario: Stock Config discovers and dispatches app-native commands without SDK startup

- **WHEN** stock `Config.load({ root })` (without `habitatRuntime`) discovers
  `@habitat-ai/cli` and dispatches an admitted app-native command (`version:check`
  or one of the seven `plugins` commands and their aliases) or preexisting typed
  `user`/`link` extension
- **THEN** Oclif discovers and dispatches it with zero Habitat SDK startup, zero
  `sourceBundle.entries` membership, and zero provider acquisition
- **AND** dispatching a selected Habitat command through stock `Config` without
  an admission binding still refuses

#### Scenario: Habitat host validates exact root inventory and rejects tampering

- **WHEN** `createOclifHost` loads `@habitat-ai/cli` for dispatch
- **THEN** it verifies exact root command-ID equality and strict `===` class
  identity for every loaded root command and dispatches admitted app-native
  commands with zero Habitat SDK startup
- **AND** an extra or missing root command or a single swapped root command class
  within the same package root fails before Oclif dispatch with zero Habitat SDK
  startup

#### Scenario: App-private attachment seam enforces key uniqueness and stays unexported

- **WHEN** static module exports of `@habitat-ai/cli/host` and calls to
  app-private `attachAppNativeCommand` are checked
- **THEN** `@habitat-ai/cli/host` omits `attachAppNativeCommand` and exposes no
  arbitrary root-command bypass
- **AND** passing a map key that collides with a selected Habitat command or an
  already-attached app-native key throws before a bundle is returned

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

### Requirement: Runtime realization preserves the seven-phase chain

The platform MUST realize a selected process through the ordered phases
`definition -> selection -> derivation -> compilation -> provisioning ->
mounting -> observation`. Each phase MUST consume the qualified artifact of the
preceding phase and MUST emit the canonical artifact for its downstream owner.
An implementation MUST NOT skip, fuse, reverse, or reconstruct a phase inside
an app, entrypoint, adapter, harness, service, plugin, or provider.

#### Scenario: Narrow process realization is compiled

- **WHEN** an entrypoint starts a process with one selected role and one
  selected surface
- **THEN** the Habitat core derivation owner emits `NormalizedRuntimeTopology`
  and then the complete `NormalizedAuthoringGraph` before the runtime compiler
  synchronously returns one `RuntimeCompilationResult` containing exactly the
  compiled plan, cold reference table, and observation seed
- **AND** provisioning and mounting consume that plan through their declared
  boundaries even when unused plan collections are empty
- **AND** the plan itself contains neither the observation seed nor findings

#### Scenario: A downstream boundary receives upstream declarations

- **WHEN** a harness or adapter is given raw app declarations, a normalized
  authoring graph, or an uncompiled surface plan
- **THEN** runtime admission fails before native host mutation

### Requirement: Each phase handoff is complete and exclusive

At every phase edge, the downstream owner MUST accept the exact artifact emitted
by the upstream owner and MUST NOT reread source, reconstruct an earlier
decision, or substitute an equivalent-looking artifact. A mismatched artifact
MUST fail before the downstream owner emits output or invokes executable work;
for a mutating boundary it MUST also fail before external mutation. Behavior
proof MUST exercise each producer-to-consumer edge independently with the
producer-local authoring bindings or earlier declarations that are not part of
the emitted artifact made unavailable after handoff. It MUST NOT require the
producer's implementation source code to become unavailable.

#### Scenario: Qualified phase artifact is consumed

- **WHEN** a phase producer emits its canonical artifact and producer-local
  authoring bindings outside that artifact become unavailable
- **THEN** the immediate downstream owner completes from that artifact alone
- **AND** an identity-mismatched artifact is refused before downstream output
  or executable work and, where applicable, before external mutation

### Requirement: Selection preserves a complete cold launch identity

Definition and selection MUST agree on app, profile, finite catalog process,
roles, entrypoint and the immutable launch identity. Unknown or disagreeing
selection MUST refuse before a partial artifact is returned. Definition owns
declaration shape and identity uniqueness; derivation owns selected semantic
normalization. A process launch MUST consume the exact selected Entrypoint
rather than accepting an independently reconstructed identity.

#### Scenario: A selected identity disagrees with its catalog record

- **WHEN** app, profile, process, role or entrypoint selection disagrees
- **THEN** the owning cold boundary refuses before emitting a successful artifact
- **AND** no provider, service constructor, descriptor body or loader runs

### Requirement: Derivation normalizes only the selected executable closure

Derivation MUST be the single owner of effective authoring normalization.
Selected process role/surface roots, transitive service dependencies, resource
requirements and selected-provider dependencies determine startup coverage and
binding completeness. Whole-app graph inspection MAY remain a separate tool;
whole-app satisfiability MUST NOT gate an unrelated process.

A profile MAY contain valid unused provider selections. Those selections MUST
NOT introduce dependency traversal, config-value resolution/decode, build or
acquisition obligations for this process. Selected required resources need
exactly one compatible provider; missing or ambiguous coverage MUST refuse
before acquisition. Selected optional absence MUST retain its explicit
nonfatal finding. A selected provider's own resource dependencies enter the
closure. Immediate malformed declarations and imported module initialization
remain at their actual authoring boundary; process selection is not a sandbox.

Config-source order and policy MUST remain explicit. Every required source
authored in the selected profile remains required. Only selected provider
config and service scope/config refs are expanded for value preflight.
First-hit lookup and refusal on a winning decode failure MUST NOT change.

#### Scenario: One app has independent API and async configuration

- **WHEN** API selects no async capability but a sibling role requires a database
- **THEN** API planning succeeds without the sibling's provider/config
- **AND** a reusable profile's unused async provider introduces no config lookup or build
- **AND** async planning/preflight still refuses its own missing requirement

#### Scenario: A profile explicitly requires a missing source

- **WHEN** the selected profile declares a required file that is unavailable
- **THEN** startup refuses before acquisition even if some profile provider entries are unused
- **AND** it does not silently remove the source or fall through after a winning decode failure

#### Scenario: A selected provider adds a transitive dependency

- **WHEN** a selected provider depends on another resource
- **THEN** that resource's coverage, lifetime and selected config become process obligations
- **AND** a dangling, ambiguous or cyclic selected dependency refuses before executable work

### Requirement: Named dependency assignments survive service instances

A service MUST preserve its named dependency slots and MAY target the same
service or resource through several slots. Coarse topology MUST be a deterministic set projection for reachability
and cycle checks, not a loss of the named authoring relation. Distinct slots
that reach the same target MUST NOT be rejected as duplicate author declarations.

An executable binding recipe MUST preserve every declared slot-to-target
assignment, including service localName to child bindingId. Named assignments
MUST participate in the parent's binding identity. A sorted child-id set alone
MUST NOT substitute. Resource/semantic dependency injection likewise retains
enough named relation data to bind without reopening authoring or inverting hashes.

Construction identity is role-local service identity plus optional explicit
instance. Equal complete effective scope/config and dependency requests for
one identity MUST reuse a binding; divergent requests for that identity MUST
refuse. Explicit nonempty opaque case-sensitive instance names request separate
construction identities even when current values match. Absence means default,
not an authored empty string. A plugin injection key alone MUST NOT split child
identity or cache. Selected service cycles, invalid lane overrides, unknown
dependency keys and conflicting declarations/complete exports for one service
id MUST still refuse.

#### Scenario: A comparison service selects two store instances

- **WHEN** left and right dependency slots select distinct named instances/config refs
- **THEN** the parent recipe records both correct named targets
- **AND** swapping those targets changes the parent recipe and binding id even though the child-id set is unchanged

#### Scenario: Two names select one equal instance

- **WHEN** two dependency names reach the same effective service instance
- **THEN** one child binding is emitted and later injected under both names
- **AND** different effective config for the same default identity refuses as a divergent diamond

#### Scenario: Two resource slots share one lifetime identity

- **WHEN** two declared names select the same process-lifetime resource
- **THEN** both named slots resolve to the one provisioned value
- **AND** distinct service instances do not themselves force distinct resource leases

### Requirement: Service selection retains one complete cold executable export

A runtime-selectable service MUST seal its declaration, private callable
contract and typed synchronous constructor together. The public cold export
MUST identify the exact private declaration, contract and constructor by
reference. The service MAY author its upstream declaration before its native
implementation, then seal the join at its public boundary. The upstream base
MUST NOT import its own downstream router to satisfy this contract. Service-use
and service-dependency selection MUST retain that complete export rather than
independently pairing an arbitrary declaration, contract and implementation.

The constructor receives ready declared dependencies and schema-backed decoded
scope/config. It MUST NOT acquire resources, read config sources, run Effect,
start a host or capture invocation. Native oRPC contract/router implementation
and the official implementation-owned Effect bridge remain authoritative.
A native Promise client MAY remain an external convenience but MUST NOT
substitute for the invocation-aware managed Effect-facing binding.

Derivation MUST retain the exact selected transitive service references cold;
compilation MUST pair bindings with those references; process runtime MUST
receive the nonportable reference channel explicitly alongside recipes and
provisioned values. Portable graphs cannot recreate executable capability.
No app-maintained registry, private router import, string lookup fallback or
constructor embedded in ProvisionedProcess/resource values is admitted.

The public selection handle MUST keep the declaration, contract and
constructor private. The SDK MUST preserve the callable client type without
providing a public aggregate contract type or a contract extraction helper.
A copied handle MUST NOT authorize construction.

#### Scenario: A consumer selects a sealed service
- **WHEN** the consumer uses the service as a plugin selection or named dependency
- **THEN** the runtime retains the original private join and the consumer receives a typed client
- **AND** the public selection exposes no contract or constructor

#### Scenario: Producer-local authoring variables leave scope

- **WHEN** a nonempty real native service and provider are selected and cold artifacts are produced
- **THEN** the downstream owner has the exact references needed for later construction without producer locals or a private import
- **AND** all construction, procedure, provider-build and loader counters remain zero during cold planning

#### Scenario: A compiled binding lacks its matching cold export

- **WHEN** process runtime receives an absent or identity-mismatched service reference
- **THEN** it refuses before constructor execution without a service-id lookup fallback

### Requirement: Cold artifacts separate portable facts from executable references

Derivation MUST emit deterministic, recursively immutable data and separate
exact nonportable descriptor, web-loader and runtime-construction references.
Config refs remain refs before provisioning; secrets/decoded values, clients
and live handles MUST NOT enter portable graph, catalog or identity records.
RuntimeObservationPort remains definition-owned and non-authorizing.

Execution descriptors MUST use the canonical boundary-specific identity and
SHA-256/RFC 8785 encoding, with full-ref/boundary/recomputed-id agreement.
Only admitted definition-owned carriers produce entries. Async occurrences
lower to distinct lazy operational descriptors with exact policy/function
references; reused steps under different parents have different full refs.
Non-async variants remain conditional on a real admitted lane carrier, not
synthetic table injection. Lazy web modules preserve exact loader identity.

#### Scenario: Equivalent authoring order changes

- **WHEN** equivalent selected declarations are reordered
- **THEN** normalized semantic data and canonical identities remain equivalent and deterministic
- **AND** no descriptor body, constructor, provider build or lazy web loader runs

#### Scenario: An async step is reused under different parents

- **WHEN** real authored occurrences lower under different workflow/schedule/consumer parents
- **THEN** each has its canonical full ref and operational descriptor
- **AND** constructing or calling the operational descriptor's cold run surface executes no authored body until the returned Effect executes

#### Scenario: Unicode is not representable by canonical encoding

- **WHEN** an identity string contains a lone surrogate, including a trailing high surrogate
- **THEN** admission refuses rather than hashing replacement bytes
- **AND** valid Unicode inputs retain their deterministic canonical encoding

### Requirement: Cold async authoring preserves native callbacks and step membership

Every workflow, schedule, and consumer MUST explicitly author `run(ctx)` and
`steps`. Workflows MUST author `eventName` and `inputSchema`; consumers MUST
author `eventName` and `eventSchema`; schedules MUST author `cron` and preserve
native scheduled-event data. `steps` MUST declare permitted descriptor
membership, not inferred execution order. The selected private
derivation/compiler handoff MUST retain kind, ID, trigger, exact schema/run
references, native options, and exact descriptor-to-precompiled-occurrence
references without executing/parsing callbacks or rediscovering declarations
at mount. No public executable registry is introduced.

The outer context MUST preserve native `GetFunctionInput<Inngest>` fields,
tools, and logger with schema-decoded `event.data` and one private
invocation-bound step capability. Decode MUST occur once before each native
`run` callback/re-entry, not in `stepEffect` or per local Effect retry. Habitat
clients, resources, telemetry/execution bags, and managed runtime MUST NOT enter
that outer context. Only actual native step callbacks receive their decoded
payload, construction-bound clients, bounded resource map, telemetry, and
execution identity through `AsyncStepExecutionContext`.
The step body MUST explicitly supply each selected service's invocation input
through `.withInvocation(...)` before calling its Effect procedures. The bridge
MUST NOT infer that input from event data or execution identity. Service-owned
invocation schemas retain their existing validation and lifetime rules; the
private invocation-bound step capability is not a service invocation binding.

`stepEffect(ctx).run(descriptor)` MUST accept declared `steps[number]`
membership and use exact runtime descriptor identity. Its result MUST follow
native standard-JSON `Jsonify` from `inngest/types`, including `void` to `null`,
`Date` to string, and native optional-property semantics. Habitat MUST NOT add
a serializer or profile-selected output codec. Optional `options` MUST project
native function configuration, including checkpointing, retries, concurrency,
and cancellation options, without overriding authored ID, generated
triggers, or `run`; only its top-level own-data record is snapshotted cold.
Nested native values and callbacks retain exact references. JSON-preserving
native middleware is permitted at either function or client placement;
`onFailure` retains native context without Habitat step capabilities.

#### Scenario: A selected declaration contains unused members

- **WHEN** a callback uses native orchestration and invokes only some declared steps
- **THEN** cold derivation retains every exact occurrence without executing the callback or inventing a sequence
- **AND** an undeclared or same-named copied descriptor refuses before managed execution

#### Scenario: Native re-entry receives encoded event data

- **WHEN** the native engine invokes a selected workflow or consumer callback
- **THEN** its owning schema decodes `event.data` once before `run`, and failure refuses before the authored body
- **AND** local Effect retries reuse the decoded payload while native replay re-enters through the schema boundary

#### Scenario: A native step result is replayed

- **WHEN** a declared step returns a Date, void, or standard-JSON data
- **THEN** initial and memoized results expose the native JSON form rather than the original runtime object type
- **AND** arbitrary output-transform middleware cannot claim compatibility with this fixed result contract

#### Scenario: Multiple native functions match one workflow event

- **WHEN** a workflow's explicitly authored event is admitted natively
- **THEN** every matching native function may receive it without function-ID namespace rewriting or exclusive-targeting claims
- **AND** native host qualification does not retire the separate WorkflowDispatcher/server-admission obligation in task 13.7

### Requirement: Explicit workflow admission is independent of async execution

Server API/internal plugin authoring MUST support optional named `useWorkflowDispatcher` uses of
an exact app-member workflow plugin, a nonempty exact-member workflow subset,
and an existing required native-client resource reference. The use MUST imply
that client's ordinary caller resource requirement without selecting the
target's async execution surface, steps, services, execution resources or host.
This declared dependency is not a security ACL over an otherwise exposed native
resource. Async execution selection alone MUST NOT create unused dispatcher
metadata.

The exact eight-field dispatcher descriptor and digest MUST retain target
identity and sorted requested subset. Identical target subsets MAY share one
descriptor across callers/client selections, but live named bindings and exact
allowlists MUST remain independent. Caller, target and client references belong
in the private selected handoff, not new serialized descriptor fields. Derivation
owns app membership; compilation MUST NOT retain/re-walk a whole app to repeat
that proof.

#### Scenario: A server-only process admits a workflow event

- **WHEN** a selected server projection declares an exact workflow use while the target's execution-only resources are unavailable
- **THEN** provisioning acquires only the caller's selected native client and dependencies, and no async function, step, service or host is materialized
- **AND** the invocation-owned dispatcher validates the payload once, sends the original value with its authored event name, and returns only frozen native event IDs
- **AND** optional authored `id` is forwarded as native source-event identity, without Habitat deduplication, run identity, exclusive targeting or exactly-once claims

#### Scenario: Named groups share metadata but not client binding or membership

- **WHEN** two named uses refer to an identical target subset with different client selections, or disjoint subsets of one target
- **THEN** each send resolves its own exact acquired client and exact member allowlist
- **AND** a copied, foreign or unlisted workflow refuses before native send even if another group contains its ID

#### Scenario: Validation and native serialization retain their boundaries

- **WHEN** a caller supplies a payload to an admitted workflow
- **THEN** the owning schema's `validate` runs before native send, failure sends nothing, and Habitat neither decodes nor substitutes the validator's returned value
- **AND** native serialization and the receiving invocation's decode remain authoritative, without an arbitrary codec round-trip guarantee

#### Scenario: A native send outlives its initiating caller

- **WHEN** an admitted send remains pending in native middleware or transport while its caller stops awaiting, is interrupted, or process stop begins
- **THEN** the existing invocation descendant retains the client until the actual native send Promise settles
- **AND** native rejection is preserved and no synthetic send AbortSignal or premature release is introduced

### Requirement: Compilation lowers one cohesive derivation-owned handoff

The private compiler MUST consume the selected library-produced derivation
handoff containing normalized meaning and its exact cold references, or its
owner-private projection. It MUST NOT accept arbitrary independently pairable
entrypoint and graph data as executable authority or reimplement derivation's
binding semantics as a second normalizer. Public inspection and schema validation
of serialized graph data remain available but do not confer executable authority.
This is an owner/type boundary, not a cryptographic authenticity protocol.

Compiler admission and lowering MUST retain needed consumed-shape, referenced-id,
unique-record, named-slot completeness, selected role/lifetime, cold-reference
identity and output-consistency checks. Provider relations retain dangling,
conflicting-identity and cycle refusal. No fatal mismatch returns partial success.
Compilation reads/decodes no config, builds no provider and executes no body.

For each bound process, plugin, service or provider requirement, the compiler
MUST verify that the consumer's resource descriptor and the selected provider's
`provides` are the same object in this process. This includes every service
slot sharing a selection and every bound optional requirement. The check MUST
use the existing cold handoff and MUST NOT change portable identities or
require supply for an absent optional dependency.

The compiled process plan MUST retain the selected profile's data-only source
declarations in authored order independently of selected value refs. A process
with no config refs still carries its explicitly required source policy; later
preflight needs neither the original profile nor a producer-local lookup.

Normalization work MUST scale with distinct effective requests and edges rather
than all paths through an equal dependency DAG. Reuse MUST compare the full
effective request and retain divergent-diamond refusal.

#### Scenario: A public inspection graph is independently altered

- **WHEN** a caller supplies a portable/independently paired graph as executable compiler authority
- **THEN** the private compiler boundary does not admit it
- **AND** actual data ingress still validates its serialized shape for inspection

#### Scenario: A cohesive handoff is lowered

- **WHEN** the real derivation result includes selected services and providers
- **THEN** compilation emits complete selected recipes and exact cold references without re-normalizing authoring
- **AND** missing ids, wrong references or inconsistent compiler-owned relations refuse without executable work

#### Scenario: A selected provider and a consumer use distinct descriptors with the same ID

- **WHEN** a provider selection names its own descriptor and a bound consumer uses a different object with the same ID, lifetime, role and instance
- **THEN** compilation refuses with `TypeError` before provider build, acquisition or service construction
- **AND** another consumer sharing that selection cannot mask the disagreement
- **AND** an alternate provider using the shared descriptor can satisfy the same demand

#### Scenario: No selected value refers to an explicitly required source

- **WHEN** the selected profile has a required file but its process has no config refs
- **THEN** the cold compiled handoff still preserves that source and its authored order without reading it
- **AND** later preflight refuses an unavailable required source before acquisition without revisiting the profile

#### Scenario: An equal diamond has many paths

- **WHEN** a layered dependency DAG reaches the same complete effective requests repeatedly
- **THEN** a bounded work-count regression demonstrates request/edge-scale work, not path-exponential traversal
- **AND** changing an effective request still triggers the appropriate divergent-identity refusal

### Requirement: Provider plans are cold definition-owned Effect values

`ProviderEffectPlan` MUST remain operational interior of the existing private,
package-less `runtime-definition` owner rather than a Habitat kind, project,
package, bootgraph artifact, or new phase. A `ProviderFx<TValue, TError>` MUST
be the exact curated `HabitatEffect<TValue, TError, never>` value, not a thunk,
Promise, acquired value, or terminal result. `HabitatEffect` MUST be the pinned
native Effect value type behind a curated non-terminal facade, not a duplicate
program representation or interpreter. Native service/resource Effects MUST
compose directly without a second runner. Acquire MUST preserve
typed `TError`. Release MUST be required, receive only the acquired value, and
return `ProviderFx<void, never>`. The `providerFx` facade MUST contain exactly
the enumerable keys `succeed`, `tryPromise`, and `acquireRelease` and MUST be
frozen.

The `RuntimeProvider` interface MUST add its acquire-error generic and required synchronous
`build(...)` while retaining erasure-friendly default config and acquire-error
generics of `unknown` and `unknown`. Only `defineRuntimeProvider(...)` helper
inference MUST default schema-free config to `undefined` and acquire error to
`never`. `ProviderBuildContext` MUST contain exactly already-decoded
`config`, declared-dependency `resources`, and the definition-owned
`observation` port, with no lifecycle scope or telemetry client.
Runtime definition MUST own the `RuntimeResourceMap` TypeScript contract with
`has(requirement)` and three exact `get(requirement)` overload outcomes. Definition MUST create no concrete instance or factory; the substrate owns live construction. `requireResource(...)` MUST preserve
its entire const input type and readonly shape so exact `optional: true`, exact
false, absence, and widened `boolean | undefined` remain visible to the map
overloads. Exact true returns `TValue | undefined`; exact false or absence
returns `TValue`; widened optionality remains safely `TValue | undefined`.

A plan MUST expose exactly enumerable `kind`, `acquire`, and `release` keys.
Its acquire and release records MUST each expose exactly enumerable `boundary`,
`policy`, and `telemetry` keys with the corresponding canonical boundary.
Absent optional metadata MUST retain the `policy` and `telemetry` keys with
`undefined` values; the optional metadata inputs MUST themselves admit only
acquire and release members.
Construction MUST fresh-copy and recursively freeze the plan, boundary records,
policy metadata, telemetry metadata, and private witness container. It MUST
preserve the opaque acquire Effect and release callback by exact identity and
MUST NOT traverse, copy, freeze, or invoke either body. A private
symbol witness MUST retain those exact bodies through a non-enumerable,
non-writable, non-configurable property; its symbol/accessor MUST remain limited
to definition assembly and the future Effect substrate and MUST NOT be exported
by the SDK. Provider plan, build-context, resource-map, and facade contracts
MUST remain TypeScript operational contracts with no fake structural schema,
decoder, or serialized form.

Constructing a provider declaration, ProviderFx or ProviderEffectPlan and
passing a provider through derivation or compilation MUST invoke no callback,
provider build or other declared executable body. The private plan accessor
MUST accept a genuine nominal plan and reject a forged structural lookalike.
The Effect substrate alone owns managed runtime construction, native
acquireRelease adaptation, execution, successful-acquisition finalizer
registration, cleanup observation, rollback, reverse continuation and disposal.
Compiler and bootgraph carry no provider plan or acquire/release body.

Default native acquisition masking MUST preserve successful-acquire finalizer
registration. Explicit authored interruption MUST retain native semantics;
cleanup of partial or unreturned provider acquisitions remains provider-owned.
The substrate MUST NOT inspect/rewrite a program AST or silently introduce a
child fiber to override that choice.

#### Scenario: Plan construction is exact, frozen, and cold

- **WHEN** an author combines one acquire `ProviderFx` and required release
  callback through `providerFx.acquireRelease(...)`
- **THEN** construction invokes neither body and returns a plan whose enumerable
  keys are exactly `kind`, `acquire`, and `release`
- **AND** each public phase record has exactly `boundary`, `policy`, and
  `telemetry` enumerable keys, including explicit undefined metadata, with
  recursively frozen fresh metadata containers
- **AND** the frozen three-operation facade is exact, while the private
  non-enumerable, non-writable, non-configurable witness retains the exact
  opaque Effect and callback references without copying, traversing, or
  freezing them
- **AND** the private accessor accepts the genuine plan and rejects a forged
  structural lookalike without invoking either body

#### Scenario: Acquire and required release inference stays curated

- **WHEN** a typed acquire Effect and its release callback are authored through
  the three-operation provider facade
- **THEN** the plan preserves inferred acquired value and acquire error types,
  while provider Effect requirements remain exactly `never`
- **AND** erasure-friendly `RuntimeProvider` remains defaulted to unknown config
  and acquire error, while only `defineRuntimeProvider(...)` helper inference
  defaults schema-free config to `undefined` and acquire error to `never`
- **AND** release receives only that value and must return
  `ProviderFx<void, never>`
- **AND** a thunk, Promise, raw value, optional release, fallible release Effect,
  or provider Effect with requirements fails TypeScript admission
- **AND** a genuine plan satisfies nominal `ProviderEffectPlan` while a
  structural lookalike fails TypeScript assignment

#### Scenario: Requirement and map typing preserve optionality

- **WHEN** `requireResource(...)` receives exact true, exact false, absent, and
  widened optionality inputs
- **THEN** each result preserves its entire const input type and readonly shape
- **AND** the `RuntimeResourceMap.get(...)` contract returns optional, required,
  required, and safely optional value types respectively
- **AND** definition constructs no map instance or map factory

#### Scenario: Earlier cold phases never build a provider

- **WHEN** real derivation and compilation process an entrypoint containing a
  provider whose `build(...)` is instrumented
- **THEN** both phases complete with zero build calls
- **AND** neither the compiler result nor bootgraph ordering records carry a
  provider plan or acquire/release body

### Requirement: Boot ordering validates owned structure without a hostile-object protocol

Bootgraph MUST consume only compiler-owned in-memory boot data. It MUST keep
ordinary shape and relation admission, unique selection and lifecycle resource
identities, duplicate exact edge refusal, dangling/cycle refusal, deterministic
dependency-first ordering with minimum-ready selectionId tie-breaking, and exact reverse
rollback/release order. Repeated dependency targets deduplicate for a module;
one frozen key object per accepted resource is reused throughout its artifact.

Output MUST be fresh and recursively immutable without mutating or newly
freezing input. No provider/reference body, config decode, observation, Effect
execution or external work occurs. Malformed admitted data refuses before a
result; internal output/schema/relation agreement remains an invariant, not a
fabricated caller-reachable fixture.

This private trusted boundary MUST NOT promise zero-trap admission of hostile
JavaScript Proxies/prototypes or prescribe Node introspection as an API contract.
Coldness concerns declared executable bodies, not a sandbox for arbitrary
imported code. External configuration/manifests/paths and serialized data keep
their real validation boundaries.

#### Scenario: Owned boot data is permuted

- **WHEN** equivalent compiler nodes and edges arrive in a different order
- **THEN** acquisition order and exact reverse orders remain identical with key-reference reuse
- **AND** input is unchanged and no declared executable body runs

#### Scenario: Ordinary boot relations are invalid

- **WHEN** duplicate identities/edges, dangling nodes, self-cycles or longer cycles occur
- **THEN** bootgraph refuses before emitting a partial ordering
- **AND** no hostile-Proxy canary or prescribed introspection algorithm is needed to establish that graph contract

### Requirement: Runtime providers remain cold until selected Effect provisioning

The Effect substrate MUST own one process-scoped managed runtime from one native
lifecycle adapter using the accepted Effect mechanism. Boot order is ordinary
data, not an Effect Layer dependency graph. Domain services are bound services,
not Effect service/Layer nodes. Force the managed context before mount.

Before acquisition, materialize the selected profile's config sources and
preflight all selected provider config and service scope/config refs. Preserve
authored first-hit order, optional-source absence, required-source refusal,
unreadable/malformed-source refusal and winning-decode failure without fallback.
No selected preflight failure may acquire a resource or mount a host.

The substrate's concrete RuntimeResourceMap MUST contain ready dependencies and
use exact declared ResourceRequirement references. An identity-equivalent copy
misses. Required/optional lookup agrees with the definition-owned overloads.
After dependencies exist, build the selected provider with decoded config,
privately recover its genuine plan and adapt through native acquireRelease.
A successful acquisition immediately registers that same plan's release.
A failed acquire registers none. Expected typed failure, build throw/forgery and
Effect defect retain their correct distinct classifications.

Managed runtime owns finalizers and resource lifetime. Release MUST continue
through the reverse dependency order, observe expected cleanup recovery and
unexpected defects without replacing the primary startup/command failure, and
be inert for repeated disposal. No second root scope or release adapter exists.
Provider redaction applies to diagnostic/catalog/telemetry projections, not the
actual provider config. Generic lifecycle proof MUST NOT require a ledger vendor.

#### Scenario: Selected preflight refuses

- **WHEN** a required source/key is absent or the winning value fails its schema
- **THEN** zero providers acquire and no harness mounts
- **AND** an unused sibling provider's config is neither resolved nor decoded

#### Scenario: Provisioning succeeds then a later acquisition fails

- **WHEN** real native Effect acquires a dependency prefix before failure
- **THEN** each successful acquisition releases once in reverse order
- **AND** the failed acquisition registers no release, later cleanup continues and nothing mounts

#### Scenario: Provider errors have different meanings

- **WHEN** tryPromise sees a synchronous throw or Promise rejection
- **THEN** its authored mapper produces the typed acquire failure
- **AND** provider build throws, forged plans and Effect defects remain defects instead of being mislabeled typed failure

### Requirement: Process runtime owns ready service binding and execution

Process runtime MUST construct selected services only from compiled named recipes,
exact complete cold service exports and provisioned dependency values. The cache
key uses immutable launch identity, selected profile and binding id. Plugin
injection names, invocation, decoded value identity and schema/contract object
identity MUST NOT independently split the cache. Named child assignments are
already represented by the parent binding id.

The five lanes remain deps, scope, config, invocation and provided. Module
projection narrows without overwriting. Construction is synchronous over ready
deps/scope/config; invocation enters each call independently and provided is
execution-derived. A constructor failure aborts startup and rolls acquired
resources back before mounting.

ExecutionRegistry MUST match the exact compiled descriptor and refuse after
stop. ProcessExecutionRuntime owns only native boundaries without their own
Effect terminal. Native synchronous/Promise oRPC uses .handler; Effect-backed
oRPC uses the official implementation-owned .effect bridge with native request
fiber, Cause/Promise reconciliation and one module realm. Context/wrap supply
environment, policy and telemetry, never another terminal.

#### Scenario: One binding serves changing invocation contexts

- **WHEN** two native calls use one selected constructed binding
- **THEN** the constructor runs once while each call sees its own invocation
- **AND** the official native execution boundary owns its outcome

#### Scenario: A service constructor throws after provisioning

- **WHEN** a real selected constructor fails
- **THEN** no surface mounts and acquired resources follow their existing rollback owner
- **AND** runtime does not try another registry entry or a Promise-client substitute

### Requirement: Mounting owns process-local native finalization

Adapters MUST lower compiled surface plans without mounting/executing. Harnesses
consume only adapter-lowered input and bounded process access, then return
explicit native handles. A no-op harness still returns an explicit idempotent
handle and marks health not applicable. Public companion harness contracts stay
import-safe; StartedHarness remains mounting-private.

The terminal SDK composes actual derivation, compiler, boot ordering, provisioning
and mounting owners. Mounting alone owns cross-owner single-flight finalization:
stop mounted native handles in reverse order, await native settlement, then
release process resources. Repeated callers share one operation. A deadline
reports pending native work honestly; it does not authorize early resource
release or forced native termination. Adapter failure mounts nothing; later
mount failure stops the mounted prefix and retains the original failure.

Each start and stop concerns only its selected process. Required-resource and
selected required-harness readiness are fail-closed and distinct from liveness.
Health, diagnostics and native handles carry the exact launch identity; no
whole-app aggregate, supervisor or sibling lifecycle controller is introduced.

#### Scenario: Native stop exceeds its deadline

- **WHEN** native work remains pending after the stop deadline
- **THEN** state remains draining and repeated stop shares the pending operation
- **AND** no provider release or completed-drain claim occurs until native settlement

Terminal SDK `startApp` MUST require explicit source input, finite per-start
native integration registrations, and a validated `waitForNativeStop` policy
with a nonnegative native-timer-representable integer deadline in milliseconds.
It MUST resolve already-selected harness IDs and refuse conflicting descriptors,
duplicate pairs, missing harnesses, incompatible roles/surfaces and uncovered
selected surfaces before acquisition. Initial registrations admit agent/tools,
desktop/background or an explicit empty-payload native integration, not arbitrary
lowerers. Public typed payload consumers MUST reject narrower incompatible mount
inputs; only actual process-owned lowered records cross into native hosts.

Successful startup MUST mean successful mounting, not automatically passing
readiness. Explicit per-kind health queries MUST refuse new probes once draining
begins. Native stop MUST settle its already-started probes and report producers.
Reports during mount MUST NOT create a mounted observation before success, and
late reports MUST NOT revive draining/settled readiness. The public result MUST
remain one process's identity, roles, stop, health/finalization and read models,
never resources, native handles, sibling controls or a whole-app controller.

#### Scenario: A later surface fails to mount

- **WHEN** earlier selected surfaces mounted successfully before failure
- **THEN** mounting stops that prefix once and releases resources only after settlement
- **AND** the mount failure remains primary despite cleanup observations

#### Scenario: Two processes of one app run independently

- **WHEN** real built server and async children each accept a native operation
- **THEN** each owns its launch identity, resources, native handles, health and stop
- **AND** stopping/restarting/failing one leaves the sibling live and outside its control

### Requirement: Observation records without controlling realization

Runtime observation MUST implement the definition-owned port and project
RuntimeDiagnostic, RuntimeCatalog and RuntimeTelemetry as non-authorizing
read models. Observation failures MUST NOT select, acquire, invoke, mount, stop,
replace native outcomes or disclose unredacted secrets. Foundational telemetry
attaches once through runtime/harness ownership with no author-written bootstrap;
business code may add semantic enrichment without becoming lifecycle owner.

The initial observation-owned seed MUST preserve actual selected topology from
SDK-adapted compilation data without importing the compiler into observation.
Unknown port payloads MUST be omitted; supported payloads MUST use fixed safe
projections. Unobserved acquisition, execution, mounting or finalization MUST
NOT become successful lifecycle evidence. Detached snapshots and bounded local
histories MUST retain complete selected topology and report history eviction.

Explicit typed telemetry MUST preserve authored names, phase, boundary and
finite JSON metadata, with caller-owned semantic redaction. Omitted annotations
MUST NOT project their values, and product results/errors MUST NOT be appended.
Malformed metadata or synchronous/asynchronous sink failure MUST NOT prevent
the callback or replace its exact outcome. Sink records MUST retain full launch
identity, and span correlation MUST distinguish identical-identity restarts
without changing the five-field launch identity or creating a global registry.

#### Scenario: Observation fails during startup or stop

- **WHEN** an observation sink fails
- **THEN** the process's primary outcome and lifecycle remain owned by their runtime/native boundaries
- **AND** diagnostic projections respect provider redaction and immutable identity

### Requirement: Native host acceptance exercises actual mechanisms

Oclif acceptance MUST use a real built and installed child process, selected
topic inventory and public host path; prove output flush, native error/exit
classification, cancellation, stop ordering and no surviving handles. It MUST
NOT substitute an alternate launcher. Elysia acceptance MUST prove graceful
stop with an admitted gated request, refused new connection and no early release.

Native Inngest Serve/Connect acceptance MUST use SDK 4.28.0, Bun 1.5.0, and
disposable Dev Server 1.59.0 with separate native app IDs for each transport.
Before startup the fixture MUST check the executing Bun version, the SDK
resolved by the native client and the native server's reported release against
the repository pins. The receipt MUST use observed versions.
It MUST prove actual retry, memoization, history, replay re-entry and real
cancellation semantics. A memoized step does
not rerun its Effect callback; an un-memoized attempt may. Native cancellation
does not interrupt an already active step, and Habitat MUST NOT invent a signal.
Serve tracks admitted handler settlement. Both transports track finite native
request attempts through native `wrapRequest` and retain actual managed-step
leases, not outer authored Promises that may suspend for replay. Connect keeps
its native default-worker mode, has zero shutdown-listener delta, and waits for
that scoped drain after native close before releasing resources. Native
close/flush is not proof of delivery; local Dev Server evidence is not Cloud
or production-deployment qualification.
No mock worker, protocol emulator, effect-inngest or custom retry engine substitutes.

Web acceptance MUST exercise real build output and its native mount handoff.
No browser managed runtime exists without a selected browser resource.
Native MCP acceptance MUST exercise one declared server plugin and selected
service on real stdio and Streamable HTTP entrypoints from installed public
faces. It MUST verify tool discovery, argument refusal before the service,
a successful operation returning a selected provider value, a declared
failure and ordered release on each transport. HTTP MUST prove overlapping
caller isolation and cancellation inside the service. Stdio MUST prove an
active operation observes interruption under the selected interrupt-on-EOF policy.
Each claimed protocol and transport combination MUST have direct evidence.
Standalone acceptance MUST NOT imply shared-listener, hosted authentication
or live connector acceptance.

External MCP companion acceptance remains conditional on an independent
package artifact attached through the public generic harness contract.
A copied application artifact, a second protocol implementation or a new
MCP kind or role MUST NOT be introduced.

#### Scenario: A real oRPC request aborts

- **WHEN** an Effect-backed native request is aborted
- **THEN** the official bridge owns interruption and native outcome reconciliation
- **AND** resources release after native settlement with no duplicate Effect runner

#### Scenario: Inngest resumes native replay

- **WHEN** a completed memoized step is replayed
- **THEN** native registration/replay returns the stored result without entering ProcessExecutionRuntime
- **AND** finite native request attempts and active managed steps remain tracked even if a native lease is no longer renewed, without awaiting a replay-suspended outer Promise

#### Scenario: A companion package is unavailable

- **WHEN** no qualified independent external MCP artifact exists
- **THEN** the companion remains unqualified and the native MCP path is assessed separately
- **AND** the required import-safe generic companion-harness interface and core release proceed independently

#### Scenario: A tool calls a selected service over two transports

- **WHEN** the same plugin runs as a stdio child and as an HTTP listener
- **THEN** clients discover the selected tool and a valid call obtains the selected provider result
- **AND** each host uses its own verified caller context, even if arguments claim another identity
- **AND** invalid arguments never enter the service and declared failures remain tool failures
- **AND** stdio diagnostics leave every protocol frame readable and EOF permits ordered process release

#### Scenario: Two callers overlap during cancellation

- **WHEN** one HTTP client cancels after its tool enters the selected service while another call is active
- **THEN** that service invocation runs its interruption finalizer and the sibling returns its own result
- **AND** unauthorized HTTP discovery and a direct tool call both fail without entering the service
- **AND** providers remain available until native cleanup and admitted operations settle

#### Scenario: The local native tools differ from the pinned versions

- **WHEN** Bun, the resolved SDK or the native server reports a different release,
  or the executable is absent or a launcher script
- **THEN** acceptance fails before the server starts
- **AND** no successful native receipt is issued

#### Scenario: An installed consumer presents a protected catalogue

- **WHEN** a public consumer mounts a selected catalogue behind the HTTP verifier
- **THEN** acceptance MUST check current callers on overlapping calls and reused sessions, refusal before discovery, revocation and cancellation
- **AND** an ordinary startup and API consumer MUST remain independent of the explicit native MCP import

### Requirement: Habitat distributes accepted interfaces with sealed private owners

The public SDK MUST remain the terminal assembly facade over package-less private
runtime owners. Real source/build imports establish Nx dependencies; asset
carriage alone does not. Compiler and bootgraph public exports are not introduced
as shortcuts. Internal runtime/resource/service/plugin projects MUST NOT become
a new release cohort. Installed artifacts expose only implemented and accepted
public faces, with cold imports and no unpublished workspace dependency.

The core release MUST include the functioning canonical agent and desktop
projection authoring families, their executable helpers and the agent schema
face, plus web-local executable authoring. Each MUST preserve its typed
descriptor through derivation, compilation, registry matching and actual
process-owned Effect execution with failure, cancellation and post-stop proof.
Empty exports or a type-only fixture do not satisfy an executable interface.
Native agent/OpenShell and desktop host integration is a distinct retained D-4
capability, not a prerequisite for these host-independent interfaces or a claim
established by their acceptance. Web route-module loading remains separate from
web-local Effect execution.

Web routes MUST use one explicit disjoint module-or-Effect membership array.
The route supplies the sole occurrence ID; cold `defineWebEffect` bodies lower
into the existing operational table with private route path projection. The
exact separate module table flows through terminal startup and only selected
compiled refs resolve. Native mount alone invokes module loaders. Request-time
web Effects receive the original native Request and explicit process resources
through ordinary procedure context, return a Response, and share native Effect
execution, cancellation and invocation tracking. No browser runtime, implicit
resource inference, second registry or source-code discovery is introduced.

The native Bun web companion MUST consume native HTMLBundle module exports and
bound Effect request callbacks, refuse exact duplicate path ownership, and leave
asset build/routing/HTTP behavior to Bun. Ahead-of-time installed-package proof
MUST serve actual HTML, JavaScript and CSS with source unavailable. Graceful
native stop closes transport admission; process resource release also waits for
native body reads and asynchronous cancellation cleanup. The underlying source
owns hidden work through its cancel promise; abandoned internal pull work is not
an observable lifecycle promise. An empty web face or synthetic mount is not
native web acceptance.

Selected blueprint definitions MUST remain complete immutable closures.
Successors permit a bounded positive grammar for owner-local TypeScript source
and tests while preserving project anchors, private assembly, ownership and
package boundaries. No historical source/test/file-count inventory is a standing
layout ceiling. Each predecessor remains independently resolvable and byte-identical.

New owners MUST co-land their implementation, selected law, owned boundary
schemas, purpose/interface router, actual dependency edges and the existing Nx
scheduler contract. Test/build remain explicit CI targets; relevant cache hits
and input invalidation are proved. No red policy-only landing, optional shell,
fake schema for an operational capability, ownerless schema dump or extra generic
adapter owner is admitted.

#### Scenario: A private owner adds a legitimate helper

- **WHEN** a selected runtime owner admits a new native host directory
- **THEN** a complete successor law carries its structure and import acquisition together
- **AND** installed positive and negative proofs cover that host while predecessors remain unchanged

#### Scenario: A web response outlives its Effect callback

- **WHEN** a native request returns a streaming Response and later cancels it
- **THEN** the same invocation lease remains active until native reads and source cancellation cleanup settle
- **AND** graceful transport stop alone cannot release its process resources
- **AND** capability access after that lease ends refuses rather than promising to track hidden abandoned source work

#### Scenario: A private owner adds a source helper

- **WHEN** implementation or test support is decomposed within the selected positive grammar
- **THEN** its owner-local source/test structure remains conforming
- **AND** nested packages/owners, wrong file kinds and public/private boundary violations still refuse

#### Scenario: Installed consumers resolve policy versions

- **WHEN** the packed SDK resolves old and newly selected definitions
- **THEN** each closure is complete, source-byte-identical and independently resolvable
- **AND** the package exposes no internal runtime package or source import

#### Scenario: A runtime release is prepared

- **WHEN** exact-main accepted SDK/CLI candidates pass native installed-package acceptance
- **THEN** only that accepted public capability is published with exact provenance and integrity
- **AND** unimplemented ledger/inquiry faces or unrelated product transfers do not gate or appear in the generic runtime release

#### Scenario: Agent and desktop authoring is accepted without a native host

- **WHEN** real tool and background declarations pass cold installed imports and process-owned execution acceptance
- **THEN** their typed authoring and executable faces may be released without loading an unselected native host
- **AND** D-4 native mounting, host security, cancellation and lifecycle acceptance remains explicitly unimplemented

### Requirement: Deferred capabilities retain independent semantic obligations

Deferred capabilities MUST retain durable ownership, preserved intent and
capability-specific acceptance: semantic ledger, temporal inquiry, later Rawr
product adoption and native agent/desktop host integration, rather
than being marked implemented or silently discarded. Ledger retains unrestricted
ancestry-correct merge and its qualification/recovery/conformance requirements.
No database vendor or externally maintained distribution is a generic runtime
prerequisite. Requalification MUST precede an explicit separate external
maintenance commitment. Runtime release and optional capability releases may
occur independently through the same accepted public package boundary.

#### Scenario: A consumer requires a deferred capability

- **WHEN** a Rawr workstream service requires semantic-ledger operations
- **THEN** that adoption waits for an accepted released ledger capability
- **AND** a generic runtime or unrelated service-law consumer does not inherit that dependency

### Requirement: A process can select exact plugin occurrences within its roles

A process MUST support an optional `pluginIdentities` list. Each entry names
a plugin ID and an optional instance. The process catalogue MUST copy and
freeze the list and its records. Omission MUST preserve the union of plugins in the
declared roles. An explicit list MUST select only its exact app occurrences.
An omitted instance MUST match only an unnamed occurrence. An empty list MUST
contribute no plugin roots. Process-owned requirements and declared roles
remain in effect.

Each requested occurrence MUST resolve to exactly one definition across the
app and that definition MUST belong to a selected role. Unknown process fields,
malformed selectors, repeated identities, missing occurrences, ambiguous matches and out-of-role
choices MUST fail before acquisition. The tuple collision rule for plugin
identities applies to selection. Selection order MUST NOT affect the derived
topology, executable roots or command inventory.

Derivation MUST use that same selection for topology, executable references,
mounts and provider demand. References to app members outside the selected
process, including declared workflow targets, MUST retain app-wide membership
validation without starting those members.

#### Scenario: Two MCP catalogues share a plugin ID

- **GIVEN** one app has reader and writer instances and only the reader's dependencies are supplied
- **WHEN** a server process explicitly selects the reader
- **THEN** only the reader's services, providers and catalogue start
- **AND** a direct call to the writer's operation fails without invoking it
- **AND** selecting the writer under the same profile instead refuses its missing dependency

#### Scenario: An identity would widen execution

- **WHEN** an explicit selector is malformed, repeated, absent from the app, ambiguous across roles or outside the declared roles
- **THEN** selection fails before any provider starts
- **AND** it never falls back to the role union

#### Scenario: A misspelled selector would choose the entire role

- **WHEN** a process uses `pluginIdentites` instead of `pluginIdentities`
- **THEN** the catalogue and direct derivation reject the unknown process field
- **AND** no plugin starts

#### Scenario: No plugin roots were requested

- **WHEN** a process declares an empty list and a process resource
- **THEN** the topology has no plugin roots and retains the process resource
- **AND** selecting an MCP harness still requires exactly one MCP catalogue

#### Scenario: A selected server calls an unselected workflow

- **WHEN** a selected server declares a dispatcher to an exact async app member
- **THEN** derivation validates that target without selecting its execution closure
- **AND** replacing the target with a different definition for the same identity fails

### Requirement: Select a synchronous local server trigger

A `server/local` occurrence MUST declare one synchronous local handler with `defineServerLocalPlugin` on `@habitat-ai/sdk/plugins/server/local`. It MUST use ordinary service uses, resource requirements and server-role occurrence selection. Declaration, plan construction, adapter lowering and public imports MUST NOT subscribe or invoke a handler. The selected handler MUST have one execution identity bound to its owner, and its executable and subscription MUST stay out of portable plans. Malformed ownership, incompatible execution references and duplicate local drivers MUST fail before resource acquisition.

#### Scenario: A writer is selected without a network surface

- **WHEN** a process selects the local occurrence and its local harness alone
- **THEN** the process can reconcile with its selected service without any route, MCP catalogue, desktop role or workflow
- **AND** a sibling process excluding that occurrence never subscribes or invokes it

#### Scenario: An interactive caller has the same binding

- **WHEN** the local pass and interactive handler select the same construction identity under the server role
- **THEN** they share one service construction and its resource bindings
- **AND** each pass enters normal execution afresh with only its declared capabilities
- **AND** the service decides whether to authorize the invocation supplied by the handler

#### Scenario: A local handler would run twice

- **WHEN** two local integrations would mount the same occurrence or the execution reference belongs to another surface
- **THEN** startup refuses the selection before any provider acquisition or native mount

### Requirement: A process selects native telemetry pipelines by destination

The OpenTelemetry Node provider MUST accept disabled mode without signal
destinations. An enabled configuration MUST supply at least one trace, log
or metric destination. An export interval MUST appear exactly when metrics
are selected and MUST be at least the metric export timeout. The provider MUST
use a single process lease for the selected set. It MUST NOT register,
export, start a periodic reader or release a global owner for an omitted
signal. Only traces select the context manager, propagation and native oRPC
instrumentation. Independent native instrumentation remains the host's choice.

#### Scenario: Tracing is the only selected pipeline

- **WHEN** a process with only a trace destination invokes a service through oRPC
  and emits a technical log under ambient OTLP settings
- **THEN** the configured trace receiver gets the native and authored spans
  with their parent relationship
- **AND** the provider starts no application logger, meter or metric reader
- **AND** the technical log triggers no foreign logger emission, callback or failure

#### Scenario: Logs are selected without tracing

- **WHEN** a technical log or native logger record is emitted under an existing
  external span and only the log destination is selected
- **THEN** exported records MUST omit ambient trace and span identifiers
- **AND** the external tracing, propagation and oRPC owners remain usable
- **AND** selecting both logs and traces retains their trace correlation

#### Scenario: Selection or acquisition fails

- **WHEN** an enabled selection is empty, contains an interval without metrics,
  omits a required interval or supplies an interval shorter than the timeout
- **THEN** the provider rejects the configuration before acquisition
- **WHEN** a selected global owner is unavailable during otherwise valid acquisition
- **THEN** the provider degrades and rolls back only its own work
- **AND** repeated release shares one result within the first caller's deadline

### Requirement: The entrypoint owner can cancel pending startup

`startApp` MUST accept an optional `AbortSignal` for one startup. Cancellation before activation MUST settle the work and cleanup owned by that startup before rejecting. The owner MUST be able to identify Habitat cancellation using `isStartAppAbort`. Cancellation MUST NOT expose the signal reason or other raw failures. The result MUST indicate whether a separate failure was observed. An earlier startup failure MUST remain primary by identity even if the owner cancels during rollback.

`tryPromise` callbacks MUST receive the native Effect interruption signal while retaining synchronous success and typed error mapping. The caller’s startup signal MUST NOT bypass the acquisition mask, reach unrelated owners or become the provider’s I/O signal.

#### Scenario: An owner has already cancelled

- **WHEN** an owner starts a valid entrypoint with an already aborted signal
- **THEN** startup rejects as cancelled without acquisition or mounting

#### Scenario: An explicitly interruptible read is pending

- **WHEN** an owner cancels while an interruptible provider awaits I/O using the supplied signal
- **THEN** the read sees interruption and the provider's interruption finalizer can finish using its dependencies
- **AND** the runtime then releases the acquired prefix exactly once in reverse order
- **AND** the owner receives cancellation only after those actions settle

#### Scenario: A masked acquisition requests cancellation

- **WHEN** the provider requests cancellation while acquiring a value under the default mask
- **THEN** dependencies remain available until successful registration and reverse release
- **AND** no later provider begins and no native host mounts

#### Scenario: A separate failure follows cancellation

- **WHEN** a provider reports a failure after cancellation or an interruption finalizer or release fails during cancellation
- **THEN** cancellation reports `additionalFailure` without disclosing private values
- **AND** remaining releases still run even when observation fails

#### Scenario: A failure started rollback first

- **WHEN** startup has failed and the owner aborts while a registered release is pending
- **THEN** rejection preserves that original failure after cleanup even if it is named AbortError

#### Scenario: The cancelled read has an acquisition timeout

- **WHEN** the owner cancels before the timeout and the read's interruption finalizer dies
- **THEN** cancellation reports an additional failure after that finalizer settles
- **AND** an earlier provider's explicitly interruptible release still executes before its dependencies are released

### Requirement: A web handler can request a finite idle allowance

The web Effect context MUST provide a synchronous
`context.trySetIdleTimeoutSeconds(seconds: number): boolean` beside
`context.resources`. The application owns admission, the duration and the
fallback response. The operation MUST accept only integer seconds from 1
through 255 and return true only after a live host successfully sets the
original request's idle allowance. It MUST return false on invalid input,
host failure, unavailable isolation, abort or handler completion. It MUST NOT
change listener defaults, application deadlines or the response body lease.

#### Scenario: An admitted HTTP/1.1 request stays quiet

- **WHEN** a handler grants its admitted request 70 seconds and sends nothing for 16 seconds
- **THEN** the stock Bun listener permits the response to complete
- **AND** concurrent routes, denied requests and the next request on the same connection retain ordinary idle limits

#### Scenario: A host cannot isolate an allowance

- **WHEN** the host omits the binding or serves a shared or unknown transport
- **THEN** the setter returns false without changing the connection timer
- **AND** handlers can choose different immediate fallback responses without starting quiet work

#### Scenario: A retained setter outlives the handler

- **WHEN** the request aborts or its handler succeeds, fails or is interrupted
- **THEN** subsequent calls through a retained setter return false without touching the host
- **AND** any response body retains its applied allowance and scoped resources through native settlement and cancellation cleanup

### Requirement: One selected trace owner per HTTP exchange

HTTP tracing MUST use only the selected process resource's active tracing lease. Choosing a sender or listener MUST NOT acquire a provider, change global instrumentation or grant telemetry to an application handler. The provider MUST revoke transport use when release begins. The application MUST retain its choice of stable service identity and its existing export policy.

#### Scenario: Only one process acquired tracing

- **WHEN** a process that acquired tracing shares a host with a disabled, logs-only or degraded selection
- **THEN** the latter selection creates no Habitat HTTP spans, injects no remote parent and accepts no remote trace context through the selected adapter
- **AND** the original owner remains usable, including on an independent native route

#### Scenario: A retained link outlives its owner

- **WHEN** a caller uses a retained link after the owning process releases its trace selection and a new one starts
- **THEN** the retained Fetch adapter cannot emit a Habitat CLIENT span through the new owner or propagate its context
- **AND** host-wide native oRPC instrumentation may still observe the caller's operation
- **AND** the telemetry lifecycle does not replace the result of the HTTP operation

### Requirement: Select one stock desktop menu for an installed web process

The SDK SHALL compose the stock `desktop/menubar` Open model with a selected
web process without modifying the original entry. It MUST admit exactly one
menu driver and one compatible web owner before provider acquisition. The
compiled model MUST carry no business execution references.

#### Scenario: A desktop sibling remains excluded

- **GIVEN** a web-only process in an app that also declares a desktop background task
- **WHEN** the installed entry selects the stock menu
- **THEN** the selected web plugin and menu are mounted without selecting the background task
- **AND** starting the original entry still selects only the original web surface

#### Scenario: The existing web listener also serves internal RPC

- **WHEN** a single listener descriptor handles web and internal RPC on the installed process
- **THEN** the process uses that listener once and retains both original selections

#### Scenario: Admission cannot repair invalid choices

- **WHEN** the author supplies an invalid original selection, an empty plugin list, a duplicate menu or an ambiguous web owner
- **THEN** startup fails before acquiring providers or mounting any native driver
