# runtime-harness-boundary Specification

## Purpose
Define the boundary between compiled surface adapters, process-owned runtime
mounting and native host realizations, including import-safe companion
interfaces, native completion and shutdown, process-local health and isolation.
## Requirements
### Requirement: Harness is one native mounting kind

A runtime harness MUST be a native host mounting boundary. Each realization
MUST expose one import-safe `HarnessDescriptor<TMountPayload>` whose
`mount(input: HarnessMountInput<TMountPayload>)` returns
`Promise<NativeHarnessHandle>`, never `StartedHarness`. `HarnessMountInput` MUST
carry one immutable `RuntimeLaunchIdentity` with exactly
`{ app, process, entrypoint, deployment, source }`, readonly roles and
adapter-lowered mount-ready payloads, bounded process access, read-only required
resource readiness, and an owner-local `HarnessReportSink`.

`NativeHarnessHandle` MUST expose explicit idempotent `stop(): Promise<void>`;
repeated or concurrent calls MUST share one owner-local stop operation. It MAY
expose distinct optional `readiness()` and `liveness()` probes. Each probe and
the report sink MUST use `HarnessHealthReport`, carrying the exact mount launch
identity, descriptor id, `readiness` or `liveness` kind, truthful
`passing`/`failing`/`not-applicable`/`unknown` status, and bounded owner-local
findings. Missing, negative, rejected, timed-out, mismatched, or unknown
evidence MUST NOT become passing readiness.

Successful acquisition proves resource availability only. A selected provider
with explicit `health.required: true` MUST contribute failing required-resource
readiness with `provider.health.unknown` until an admitted probe/evidence
contract exists, including when it covers only optional requirements. Harness
reports MUST NOT promote that missing evidence to readiness.

A failed native mount MUST settle cleanup of its partial native state before
rejecting. A rejected native stop MUST likewise mean that native work and
cleanup have settled, not merely that a first error occurred while cleanup
continues. These guarantees remain owned by each native realization.

`runtime-mounting` MUST invoke the harness and, only after mount succeeds,
create the private `StartedHarness` wrapper from descriptor identity, native
handle, accepted findings, launch identity, and mount metadata. A harness MUST
NOT create `StartedHarness`; consume raw authoring declarations, normalized
authoring graphs, or compiler plans; acquire providers; bind services; lower or
run `HabitatEffect`; create a managed runtime; or own app, plugin, or service
meaning.

The public `@habitat-ai/sdk/runtime/harnesses` face MUST expose the import-safe
`HarnessDescriptor`, `HarnessMountInput`, `NativeHarnessHandle` interface,
`HarnessHealthReport`, `HarnessReportSink`, and supporting structural types
needed by an independently packaged external server companion. Exporting the
native handle interface type is required. The subpath MUST NOT expose a live
handle value, live-handle accessor or registry, private `StartedHarness`, a
sibling-process controller, or a supervisor.

#### Scenario: New native harness is added

- **WHEN** a vendor-specific harness realization is introduced
- **THEN** it conforms to the generic descriptor, mount, native-handle, and
  idempotent stop contract
- **AND** vendor-specific configuration and native handles remain inside that
  realization
- **AND** runtime mounting creates the `StartedHarness` record after mount

#### Scenario: External companion descriptor is imported cold

- **WHEN** an app or independently packaged companion imports
  `@habitat-ai/sdk/runtime/harnesses`
- **THEN** it receives only the descriptor, bounded mount input, native-handle
  interface, and process-local report contract without starting or controlling
  a process
- **AND** no native host package, live handle value/accessor/registry, private
  `StartedHarness`, MCP implementation, or sibling
  process is loaded

### Requirement: Surface adapters are the sole lowering boundary

A surface adapter MUST translate one `CompiledSurfacePlan` into a
harness-facing native payload using scoped access, bound services, the
execution registry, and `ProcessExecutionRuntime` for non-oRPC descriptor
lanes. It MAY create native Promise callbacks that delegate non-oRPC invocation
to `ProcessExecutionRuntime`, but MUST NOT execute business logic during
lowering, independently pair plans and descriptors, mount a host, acquire a
provider, or consume raw declarations. An Effect-backed oRPC operation MUST
retain the native oRPC builder and use the official Effect bridge described
below; an adapter MUST NOT replace that bridge with `ProcessExecutionRuntime`.

#### Scenario: CLI surface is lowered

- **WHEN** process runtime lowers a compiled CLI surface
- **THEN** the CLI adapter produces the native command payload and callback
  expected by the Oclif harness
- **AND** the callback resolves and executes the already-matched boundary only
  when Oclif invokes it

### Requirement: Generic coordination preserves native lifecycle semantics

Runtime mounting MUST coordinate selected harnesses through the generic
mount/stop contract without interpreting vendor outcomes or replacing native
lifecycle semantics. An app profile MUST select harness mode and process policy;
the harness realization MUST own native registration, intake, drain, and stop
mechanics. Runtime MUST stop harnesses in reverse mount order before releasing
their resource dependencies and the root runtime.

`runtime-mounting` MUST be the sole owner of live `startApp(...)`, harness
invocation, `StartedHarness`, reverse native stop, process-stop coordination,
and process-local cross-owner single-flight finalization. One `startApp(...)`
invocation MUST own only its launch identity, lease, ManagedRuntime, resources,
native handles, readiness/liveness, and stop. `runtime-harnesses` MUST NOT create
`StartedHarness`, coordinate another owner's lifecycle, or observe, restart,
stop, or release a sibling process.

On entering finalization, mounting MUST synchronously close new executable
admission through the private process handoff before awaiting native stops.
This operation MUST NOT return a drain promise, release resources or construct
another lifecycle controller. Process/role ready-resource access remains
available to native cleanup until ordinary process stop begins; admitted
invocations retain their existing continuation leases. Mounting invokes process
stop only after native stops settle, and process stop awaits its own drain
before disposal.

Finalization MUST be single-flight with the closed states `running`,
`draining(deadline, pendingNativeStop)`, and `settled`. The currently admitted
native-stop policy is `waitForNativeStop`: a deadline emits a bounded
observation but does not complete finalization, release providers, dispose the
root runtime, or create a force-stop path. A future forced-termination policy
requires its own authority amendment and child-process contract.

#### Scenario: Multiple harnesses share one process

- **WHEN** a compiled process mounts cohosted native harnesses
- **THEN** each harness receives the same process-scoped access and only its
  adapter-lowered payloads
- **AND** shutdown invokes harness stop in reverse mount order before releasing
  shared resources; any drain remains part of the native stop implementation

#### Scenario: Separate process records share one app

- **WHEN** two entrypoints invoke `startApp(...)` for distinct records in the
  same app process catalog
- **THEN** each mounting owner finalizes only its own launch identity and native
  handles
- **AND** no shared coordinator infers app-wide readiness or controls either
  sibling

#### Scenario: An admitted native iterator closes during a pending pull

- **WHEN** the caller returns an iterator while its native pull is in flight
- **THEN** the selected native iterator reports the closed result (`done: true`);
  Habitat MUST NOT manufacture a trailing item
- **AND** the process MUST wait for the actual in-flight work to settle, run
  cleanup exactly once and reject reuse of the expired continuation

#### Scenario: Adapter lowering fails before mount

- **WHEN** adapter lowering fails before mount
- **THEN** no native harness mounts
- **AND** runtime mounting requests the ordinary process stop path

#### Scenario: Later harness mount fails

- **WHEN** harness B fails after harness A mounted
- **THEN** no later harness starts, A stops exactly once, and providers release
  only after A stops
- **AND** the B mount failure remains primary even when stop, observation, or
  release also fails

### Requirement: Oclif harness preserves native command completion

The Oclif harness MUST be implemented and distributed by `@habitat-ai/cli` and
MUST mount SDK adapter-lowered command payloads through Oclif's native command
and hook surfaces. It MUST use the low-level Oclif run path so
the root `finally` hook and output flush settle before process-runtime release,
and it MUST invoke Oclif error handling only after asynchronous cleanup because
that handler may terminate the process. Individual command classes and
entrypoints MUST NOT acquire runtime resources or create process-global
lifecycle state.

The package MUST expose one import-safe `@habitat-ai/cli/host` entrypoint for
private downstream Oclif applications. The host MUST accept an app-owned
definition and native process inputs, supply the shared loader and harness, and
select no first-party topic. A downstream app MUST NOT copy the loader, create
a second harness, or acquire runtime resources in its bin entrypoint.

#### Scenario: Downstream application uses the shared host

- **WHEN** a private downstream executable starts its selected app through
  `@habitat-ai/cli/host`
- **THEN** it uses the same Oclif loader and harness implementation as the
  Habitat executable
- **AND** its app definition selects only product-owned topics while the host
  adds no Habitat topic membership

#### Scenario: Command fails after starting

- **WHEN** an Oclif command returns a declared failure or throws
- **THEN** its native `finally` observation settles, output is flushed, and the
  Oclif harness stops before runtime releases and Oclif handles the error
- **AND** telemetry or cleanup failure does not replace the command's exit
  classification

#### Scenario: Command receives a process signal

- **WHEN** the first supported signal arrives during an admitted command
- **THEN** the process marks intake draining, propagates cancellation to the
  active execution, awaits native command finalization within policy, and then
  releases runtime resources once

#### Scenario: Oclif native terminal paths are accepted

- **WHEN** built child processes exercise success, command failure,
  command-plus-cleanup failure, SIGINT, and SIGTERM
- **THEN** each case preserves the following exact terminal oracle and complete
  output with no surviving process handle:

| Case | Exit | Handle calls | Required order |
| --- | --- | --- | --- |
| success | numeric `0` | `0` | `finally -> flush -> runtime release` |
| declared command failure | fixture-declared numeric `2` | `1` | `finally -> flush -> runtime release -> handle` |
| command failure plus cleanup failure | command-primary numeric `2` | `1` | `finally -> flush -> runtime release -> handle` |
| `SIGINT` | Oclif-native numeric `1` | `1` | `cancel -> finally -> flush -> runtime release -> handle` |
| `SIGTERM` | Oclif-native numeric `1` | `1` | `cancel -> finally -> flush -> runtime release -> handle` |

### Requirement: Oclif telemetry is app-selected and process-scoped

An application profile MUST select the telemetry resource and concrete provider
for each Oclif process. Runtime provisioning MUST acquire that provider once for
the process, and process runtime, the Oclif adapter, harness, command boundary,
bound services, and invoked providers MUST project observations through the one
resulting process context. A command, topic, service, adapter, harness, or public
CLI package MUST NOT construct an exporter, select a backend, create a second
trace root, or retain telemetry beyond process settlement.

#### Scenario: Installed command emits one correlated observation chain

- **WHEN** an installed `habitat agent plugins` command with tracing selected
  crosses Oclif dispatch,
  its topic-owned projection, the bound lifecycle service, and a selected native
  provider
- **THEN** the app-selected telemetry provider observes one correlated trace
  identity across those owners with command result, output, and native outcome
  preserved
- **AND** the Oclif harness flushes observation before process-runtime release
  and no exporter or process handle survives

#### Scenario: Terminal paths preserve telemetry and native outcomes

- **WHEN** installed Oclif acceptance with tracing selected exercises success, declared failure,
  cancellation, and command-primary cleanup failure
- **THEN** each path emits its final correlated observations exactly once and
  retains the native exit classification and complete output
- **AND** telemetry failure cannot replace the command outcome, trigger another
  provider acquisition, or delay release beyond the selected process policy

### Requirement: Elysia harness owns HTTP intake and drain

The cold `@habitat-ai/sdk/runtime/harnesses/elysia` companion MUST expose
`createElysiaHarness` with explicit id, hostname and port. Elysia 1.4.34 MUST
remain an optional peer, loaded by conditional import inside the native owner
only during mount. The type-only generic companion face MUST remain inert.
Explicit integrations MUST register the same descriptor representation as
other native companions. One descriptor registered for public and internal
surfaces cohosts them; distinct descriptors intentionally replicate their
selected matching surfaces rather than silently partitioning capabilities.

The public lane MUST retain native OpenAPI handlers and the internal lane MUST
retain native RPC handlers over the exact selected server factories. Those
factory references and route bases travel in the existing private derivation
and compiler handoff keyed by surfacePlanId, never in portable topology or a
second app-tree traversal. Service clients, ready resources, original Request,
native Effect context and wrap are request context; Habitat MUST NOT fabricate
request execution ids or replace native request terminals.

A host selecting `server/api` MUST require an explicit `publicDocument`
choice before binding. A path and document info select publication.
With `false` the host MUST omit the generated document and its endpoint
while preserving all route and upgrade conflict checks. An internal-only
host MUST NOT require public publication configuration. Published public
schemas, paths and errors MUST be generated by the native OpenAPI generator
from the selected public routers with native path metadata and route bases
preserved. Lazy contracts MAY be resolved without invoking procedure bodies.
Internal procedures MUST NOT appear in the public document. The host MUST
refuse conflicting cross-surface route ownership before listening without
rejecting equal route bases that own disjoint paths. Native precedence within
one router remains vendor-owned. The publication endpoint MUST NOT hide a
native procedure, including a dynamic route. Internal classification alone
MUST NOT be represented as authentication or network isolation.

The Elysia harness MUST mount adapter-lowered route payloads and own the native
server handle. Each mount MUST own exactly one native Bun listener serving
Elysia's compiled Fetch handler. Another mount at the same bound address and
port MUST fail without replacing the incumbent handler or taking its requests,
including during Bun hot reload. A failed mount MUST release any listener it
acquired and preserve the original failure. Rollback and graceful stop MUST preserve
unrelated process callbacks and leave no callbacks from the stopped mount.

Graceful stop MUST use the admitted Elysia/Bun stop operation to
reject new intake and await in-flight HTTP work plus WebSocket work when a
WebSocket surface is selected; runtime mounting MUST invoke exactly one native
`stop(false)` and order its settlement before
provider release. A deadline MAY bound mounting and observation work, but it
MUST NOT claim that uncooperative admitted native work drained, release shared
providers before native stop settles, or escalate by calling `stop(true)` after
`stop(false)`. Deadline expiry records the deadline and leaves the single-flight
operation in `draining` under `waitForNativeStop`. Elysia lifecycle hooks MUST NOT be
treated as an awaited provider-release boundary when the vendor does not await
them.

Native owner-local tests MUST qualify listener and route behavior. The composed
Bun server fixture MUST live under the terminal SDK test owner so its assembly
does not create a private-runtime-to-SDK source dependency. Both
`runtime-harnesses:acceptance:server` and
`runtime-harnesses:acceptance:server-native-telemetry` MUST invoke that complete
fixture after the SDK build, with no nested scheduler or second owner.

#### Scenario: HTTP process shuts down

- **WHEN** runtime asks the Elysia harness to stop gracefully
- **THEN** new connections are rejected and admitted native work is drained
  before shared provider release
- **AND** the harness returns the settled native stop outcome to runtime mounting

#### Scenario: Native Elysia stop exceeds policy deadline

- **WHEN** `stop(false)` remains pending after the mounting deadline
- **THEN** the process remains `draining`, reports the deadline outcome, and
  retains shared providers until native stop settles
- **AND** runtime neither reports a completed drain nor calls `stop(true)` as a
  second stop path

#### Scenario: Elysia stop closes intake before release

- **WHEN** one admitted HTTP request remains gated and graceful stop begins
- **THEN** a second connection attempt is rejected while the first request is
  still pending
- **AND** provider release waits for the first request and native stop to settle

#### Scenario: A multi-segment parameter precedes a literal suffix

- **WHEN** two public surfaces own `/files/{+path}/download` and `/files/list` for the same method
- **THEN** the native matcher serves the list on its own surface and captures `a/b` for `/files/a/b/download`
- **AND** `/files/a/b` does not match either surface
- **AND** a competing literal owner for `/files/a/b/download` is refused before listening

#### Scenario: Another process tries to claim an active HTTP endpoint

- **WHEN** a second process starts the harness on the first process's address and port
- **THEN** it fails to bind and releases its own resources
- **AND** a request to the address still reaches the first process
- **AND** a new process can bind after the first owner has stopped

#### Scenario: Repeated mounts in a long-running process

- **WHEN** a process starts and stops the same descriptor several times
- **THEN** each start serves the selected routes and each stop releases the address
- **AND** the set of process callbacks after each stop matches the original set

#### Scenario: Hot reload attempts to replace a running listener

- **WHEN** a second mount requests an occupied endpoint in a process using Bun hot reload
- **THEN** it fails and requests still reach the original handler
- **AND** only the first owner can close that listener

#### Scenario: A public API explicitly disables discovery

- **WHEN** a public host selects `publicDocument: false`
- **THEN** an admitted GET for an otherwise unclaimed document path misses and selected procedures still run
- **AND** overlapping native routes or a route claiming an upgrade path still prevent binding

#### Scenario: Publication is omitted

- **WHEN** a host omits the publication choice
- **THEN** selecting a public API fails before listening and an internal-only host can still mount

### Requirement: oRPC request abort uses the official native Effect bridge

An adapter-lowered oRPC procedure MUST retain native oRPC validation,
middleware, context, declared errors, transport, and abort outcomes. A
synchronous or Promise-returning operation MAY use an inline native
`.handler(...)`. An Effect-backed Habitat service operation MUST use exact
`@orpc/effect@2.0.0-beta.54` implementation-owned `.effect(...)` extension,
installed once in `src/service/impl.ts` through the SDK facade. Only that
extension runs the request Effect. It provides the request's native Effect
context, applies its native wrap, passes the request signal to the vendor-owned
execution terminal, and returns the vendor-mapped result to oRPC. This version
uses `Effect.runPromiseExitWith(context)(effect, options)`. `ProcessExecutionRuntime`, a manual
`Effect.run*` call, a custom runner, and a Habitat imitation MUST NOT execute or
wrap that oRPC Effect. The extension's underlying `handlerGen` is internal
vendor machinery. Habitat-authored authoring, adapter, and operation code MUST
NOT directly import, call, wrap, or reimplement it; the selected official
extension MUST remain free to call it internally.

The application/process MUST own construction and release of Effect Context and
scoped resources, policy and telemetry composition through `effect/wrap`, and
shutdown. Runtime mounting alone coordinates cross-owner finalization. The
official extension and native oRPC builder and implementer prototypes it
patches MUST resolve in one physical module realm; equal version strings or
compatible types do not satisfy that proof.

A provider with traces selected MUST own one native oRPC instrumentation binding
alongside the process provider, not one per cohosted harness. Foreign global
instrumentation MUST remain untouched and degraded acquisition MUST NOT
replace it. Without traces, the provider MUST leave native oRPC instrumentation
alone. With traces, native oRPC request propagation and the Effect OpenTelemetry
tracer MUST connect authored Effect spans to the active request without another
provider, runtime or terminal. Bounded procedure return/rejection diagnostics
MAY project selected identity, native path, outcome, declared error code,
Cause-category flags and trace id, but MUST NOT append input, output or raw
error values. Procedure return MUST NOT claim streamed response completion or
ExecutionRegistry execution history. Vendor exception message policy remains
distinct from Habitat's data-only diagnostic projection.

Ordinary acceptance MUST exercise actual native OTLP export into a local
container-free receiver and verify correlated spans and release. That proves
the selected export contract, not ClickHouse storage, collector processing,
HyperDX queryability or EVLog product-event cardinality; those full-path
qualification obligations remain separately owned and unretired.

#### Scenario: HTTP caller aborts an oRPC request

- **WHEN** a real Elysia/oRPC request is aborted while the selected official
  bridge is running a gated Effect body
- **THEN** the bridge observes the same request signal, interrupts the request
  fiber, runs the body's finalizer exactly once, and the caller observes oRPC's
  native abort result
- **AND** one application/process-owned service supplied through
  `effect/context` is observable in the body and `effect/wrap` observes the same
  path, procedure, and signal exactly once
- **AND** the application/process-owned scoped resource releases exactly once,
  after the request finalizer and native Elysia stop settle
- **AND** neither `ProcessExecutionRuntime`, a manual `Effect.run*`, a custom
  runner, nor another Effect terminal executes the body

#### Scenario: Official extension shares the native oRPC realm

- **WHEN** acceptance selects the service's official `.effect(...)` operation
- **THEN** the loaded extension patches the exact native implementer prototype
  used by the mounted procedure and owns the request terminal
- **AND** runtime resolution reports one physical `@orpc/server` and one
  physical `@orpc/effect` copy for that process boundary
- **AND** Habitat-authored authoring, adapter, and operation code directly
  imports, calls, wraps, or reimplements no internal `handlerGen`; the official
  extension's internal call remains admitted

#### Scenario: Synchronous or Promise operation is mounted

- **WHEN** a non-Effect oRPC operation is synchronous or Promise-returning
- **THEN** the native builder invokes its implementation-owned `.handler(...)`
- **AND** neither `.effect`, `handlerGen`, nor `ProcessExecutionRuntime` is
  introduced as a second terminal

#### Scenario: The bridge also wraps native middleware

- **WHEN** the vendor invokes the process wrap for a kind other than `handler`
- **THEN** Habitat MUST return the original program without adding an operation
  observation or classifying the handler's failure a second time
- **AND** this defensive behavior does not admit authored Effect middleware as
  a supported Habitat API

#### Scenario: A declared error crosses the stock HTTP host

- **WHEN** a procedure fails with a declared native `CONFLICT` without an override, or with a
  custom declared code without a native status mapping
- **THEN** the stock host preserves native code, message and status: 409 for
  `CONFLICT` and 400 for the unmapped custom code in the selected cohort
- **AND** it MUST NOT simulate the previous wire representation or expose a
  Habitat-specific status mapping

#### Scenario: An internal RPC plugin configures a native error status

- **WHEN** a `server/internal` declaration supplies `errorStatuses`
- **THEN** the definition MUST capture an immutable copy of the map's own
  enumerable string entries without constructing the router
- **AND** the definition MUST reject status values outside the integer
  range 400 through 599 before mounting
- **AND** only the selected internal RPC handler MUST receive the authored
  entries overlaid on oRPC's `COMMON_ERROR_STATUSES`
- **AND** the handler MUST retain the native error representation, request
  context, admission, cancellation and finalization behavior

#### Scenario: Independent handlers see the same error code

- **WHEN** two internal plugins on one listener map the same code to 502 and
  422 and a third omits the map
- **THEN** those handlers MUST return 502, 422 and the native fallback 400
  respectively for that custom code
- **AND** a common code MUST keep its native status unless explicitly
  overridden on that handler
- **AND** public OpenAPI and in-process invocations MUST remain independent
  of those choices

#### Scenario: An existing service adopts the new SDK

- **WHEN** a service owner aligns the SDK and existing native dependencies with the new host
- **THEN** the service implementation and host share the same native implementer and the official extension is callable
- **AND** the upgrade requires no regeneration of the service source or change to an existing service@5 or service@6 selection

### Requirement: Inngest harness preserves durable execution ownership

The Inngest harness MUST use native `inngest@4.28.0` and MUST NOT use
`effect-inngest`. It MUST keep Serve and Connect as explicit native modes.
The local acceptance cohort MUST use Bun 1.5.0 and disposable Dev Server
1.59.0, with separate native Inngest app IDs for Serve and Connect. One native
app MUST NOT be registered concurrently through both transports. Local
evidence MUST NOT claim Cloud or production-deployment qualification.
Private `FunctionBundle` registration factories MUST receive the same native
client as the selected harness; no public `dispatcherDescriptor` is admitted
without a named consumer. Adapter-lowered functions MUST execute plugin-owned
Effects at exactly `step.run(id, () => ProcessExecutionRuntime...)`. Native
Inngest MUST retain retry, memoization, history, replay, cancellation, and
transport authority. Replay MUST re-enter the native function and
`step.run(...)` registration and MUST NOT resume an Effect fiber. A completed
memoized step MUST return native memoized state without invoking the callback
or `ProcessExecutionRuntime`; a failed or otherwise un-memoized attempt MUST
invoke the callback anew. Cancellation MUST NOT be represented as interruption
of an already active step, and Habitat MUST NOT inject a synthetic signal.

One exact cohost materialization scope MUST prepend a native client
`Middleware` class matching only its exact native function objects. Native
`wrapRequest` MUST track each finite request attempt through the native
middleware chain; its per-request instance MUST carry the private continuation
through `transformFunctionInput`. The tracker MUST NOT await the outer authored
`run` Promise, which may suspend indefinitely for native replay. Actual managed
step executions MUST retain descendant leases. `onFailure` MUST validate the
same native request witness and remain awaited by the native engine, without
Habitat capabilities in its native context.

In Serve mode the owning harness MUST track every admitted native handler
Promise, and native request scopes MUST inherit the original request admission.
In Connect mode native Connect MUST use `handleShutdownSignals: []` and
retain native default-worker behavior. Native lease bookkeeping MUST NOT
replace owner-local request/step lifetime accounting when a callback outlives
denied renewal. Runtime mounting MUST own one outer process-local single-flight
stop, close new root admission synchronously, invoke and await native `close()`
exactly once, then drain finite native requests and active managed steps before
provider release. Valid descendants of already-admitted work remain admitted.
Cleanup MUST remove only the exact middleware class installed by the settled
materialization scope, preserving unrelated native middleware. Native close/flush
settlement MUST NOT prove callback completion or confirmed delivery;
observation MUST use only evidenced `presented`, `confirmed`, `dropped`, or
`unknown` outcomes.

#### Scenario: Durable step is retried

- **WHEN** an adapter-lowered Inngest function executes a step and a transient
  Effect failure occurs
- **THEN** the failure remains visible to Inngest's native retry authority
- **AND** a permanent classified failure is mapped only through the admitted
  native non-retryable error boundary
- **AND** acceptance executes native `inngest@4.28.0` at exactly
  `step.run(id, () => ProcessExecutionRuntime...)` rather than a protocol,
  worker test double, or `effect-inngest`

#### Scenario: Durable step is replayed or cancelled

- **WHEN** native history replays a completed or failed boundary, or
  cancellation arrives while its step is active
- **THEN** replay re-enters the native function and `step.run` registration and
  never resumes a suspended Effect fiber
- **AND** completed memoized state returns without invoking the callback or
  `ProcessExecutionRuntime`, while a failed or otherwise un-memoized attempt
  invokes the callback anew
- **AND** cancellation does not interrupt the active step and Habitat injects
  no synthetic signal

#### Scenario: Serve checkpoint modes retain the native result contract

- **WHEN** acceptance executes the same authored workflow with native default/enabled checkpointing and with `checkpointing: false`
- **THEN** native retry and memoization preserve the standard-JSON step result contract
- **AND** acceptance does not invent one uniform native history-query result shape across checkpoint modes

#### Scenario: Serve process drains admitted native requests

- **WHEN** Serve has admitted one or more handler Promises and stop begins
- **THEN** the Serve owner rejects later intake and waits for every admitted
  handler, finite native request attempt, and active managed step before process release
- **AND** registration factories and the selected harness use the same native
  client

#### Scenario: An outer callback suspends at a fresh native step

- **WHEN** native execution leaves the outer authored Promise pending for replay after settling its finite request attempt
- **THEN** that outer Promise does not keep process drain pending or authorize a new native request
- **AND** actually active managed steps and native awaited `onFailure` work remain protected until settlement

#### Scenario: Connect process shuts down

- **WHEN** runtime stops an Inngest Connect harness
- **THEN** runtime mounting invokes and awaits the native client's `close()`
  once, then the owner waits for finite native request and managed-step drain
- **AND** no second signal owner or provider-release path runs, and flush
  settlement is not claimed as confirmed delivery

#### Scenario: Runtime owns Connect process signals

- **WHEN** the selected Connect harness starts and repeated or concurrent
  runtime stop requests arrive
- **THEN** `handleShutdownSignals: []` leaves zero Inngest SIGINT or SIGTERM
  listeners and native `close()` runs exactly once through the outer
  process-local single-flight stop
- **AND** provider release begins only after `close()` settles and the owner
  scope and its managed-step descendants settle

#### Scenario: Connect reports a flush outcome

- **WHEN** native close or flush settles with incomplete delivery evidence
- **THEN** observation records only the evidenced `presented`, `confirmed`,
  `dropped`, or `unknown` status
- **AND** settlement alone is never promoted to confirmed delivery

### Requirement: Same-app native processes remain isolated

The same-app native process boundary MUST run a server process and async process
selected from one app's cold process catalog as distinct built child processes.
Each child MUST own a distinct
immutable launch identity, lease, ManagedRuntime, resource set, native handles,
readiness/liveness, and idempotent stop. Each child MUST NOT supervise,
restart, stop, release, or project app-wide health for its sibling. Native stop
MUST settle before that child's process resources release.

#### Scenario: Built server and async children run together

- **WHEN** acceptance starts a real built Elysia child and a native Inngest
  Serve child from two records in the same app process catalog
- **THEN** both report distinct launch identities, leases, readiness/liveness,
  native handles, and process-local stops
- **AND** stopping and restarting either child leaves its sibling live and does
  not release the sibling's resources

#### Scenario: Async required resource is unavailable

- **WHEN** the async child lacks one required resource before native mount
- **THEN** that child fails before Inngest Serve mounts and releases only its
  own acquired prefix
- **AND** the already-running Elysia child remains live and ready

### Requirement: Harness law is generic before vendor instances

Habitat MUST positively and closedly assert the generic harness structure,
descriptor, adapter input, native-handle output, native containment, and
dependency direction. That law MUST activate with the first conforming generic
harness owner. Each bounded vendor law MUST activate only with its first
selected conforming application vertical and MUST add only the shape and source
law required by that host. Vendor laws MUST NOT fork the generic harness
contract or make one host's vocabulary part of every harness.

#### Scenario: Harness blueprints are evaluated

- **WHEN** Habitat checks generic and vendor-specific harness owners
- **THEN** every owner satisfies the common lifecycle and import direction
- **AND** only its selected vendor overlay admits native APIs and files

### Requirement: The server role can present one selected native MCP catalogue

Habitat MUST let an application declare a `server/mcp` plugin and select a
native MCP harness at its entrypoint. MCP remains a server projection. A new role,
app kind, supervisor, service registry or provider graph MUST NOT be required.
The SDK MUST expose a direct cold declaration on
`@habitat-ai/sdk/plugins/server/mcp` and the host factory on
`@habitat-ai/sdk/runtime/harnesses/mcp`. An API-only consumer MUST NOT
need the MCP builder or its native runtime imports. The generic
harness face MUST remain type-only.

Derivation MUST associate registration with the exact selected plugin
occurrence. Executable registrations MUST stay out of portable plans.
Compilation MUST reject missing, substituted or mismatched sources. Selection
MUST reject multiple MCP catalogues for the same process before provisioning.
A single catalogue MAY compose multiple native Effect registration layers.
The host MUST accept only its own lowered records and ready resources.

#### Scenario: A registration is replaced with another occurrence

- **WHEN** a private registration has the right surface name but a different occurrence or selected graph
- **THEN** compilation refuses it before any provider or registration runs

#### Scenario: A process selects two catalogues

- **WHEN** two MCP plugin occurrences would contribute to the same process
- **THEN** integration resolution fails before resource acquisition
- **AND** the two audiences are never merged implicitly

### Requirement: Native MCP calls preserve the selected service boundary

The runtime MUST bind the declared service clients and resources using its
existing process. Each admitted native handler MUST have an independent
invocation lifetime. Descendant service calls MUST use the existing service
bridge, retain the admitted continuation and settle before provider release.
The host MUST NOT export a raw router, a global service map or the process's
provider context. Application code owns grants and the explicit mapping of
a verified caller to a service invocation. The native protocol owns discovery,
validation, cancellation and result envelopes.

#### Scenario: Registration tries to bind an invocation

- **WHEN** a catalogue binds a service invocation outside an active handler of that catalogue
- **THEN** Habitat rejects the binding before entering the service
- **AND** a binding inside a handler retains that caller's continuation through drain

#### Scenario: Discovery and a declared failure take different paths

- **WHEN** an admitted client lists tools and calls one that returns a declared error
- **THEN** listing does not call the service and the execution result preserves the native error shape
- **AND** Habitat does not parse arbitrary text as structured output or manufacture a successful result

#### Scenario: A registered layer releases its resources

- **WHEN** shutdown closes new admission while registration cleanup is pending
- **THEN** cleanup can still read its own declared resources
- **AND** access expires after the native lifetime and the provider releases once

### Requirement: The selected transport owns its native intake and drain

The HTTP host MUST check the selected route, authority and Origin before
application admission. It MUST require positive admission before forwarding
any request to Effect, including static discovery and session management.
The HTTP host MUST apply any configured native body limit. A verifier
MUST receive the original request and a signal observing disconnection and
process shutdown. The host MUST NOT dispatch a late verification success.
The stdio host MUST use native Effect Stdio and reserve stdout for the
protocol. The default Effect logger for this projection and its provider
lifecycle MUST use stderr. A normal EOF MUST notify the entrypoint after
native settlement. Unexpected failures MUST remain observable.

The native host MUST acquire registrations before readiness, clean partial
state before rejecting a failed mount and expose process-local health.
Stop MUST share one operation, block new work and await native settlement.
A tunnel MAY attach to a qualified target outside the process. The tunnel
MUST NOT own application authorization or become a runtime role.

#### Scenario: A disallowed client tries discovery

- **WHEN** the path, Host or Origin is refused
- **THEN** the request never reaches application admission or discovery
- **AND** a client denied by application admission cannot list or call tools

#### Scenario: Native startup fails after binding

- **WHEN** startup fails after acquiring registrations and opening a listener
- **THEN** the host releases both before returning the startup failure

#### Scenario: An HTTP request is already executing

- **WHEN** repeated stop requests arrive during an admitted finite operation
- **THEN** one native drain awaits the operation before registration release
- **AND** the listener no longer accepts calls after settlement

#### Scenario: Process stop reaches a pending verifier

- **WHEN** a cooperative verifier is waiting during stop
- **THEN** its signal aborts and shutdown can settle without starting the tool

### Requirement: An independent MCP companion retains its own qualification

An external `mcp-openapi@1.0.0` companion MUST attach through the public generic
harness contract using its public lifecycle if selected. Any compatibility claim MUST use
the independent artifact and its own tools and OpenAPI resource evidence.
Habitat MUST NOT copy a downstream server or infer prompt support. Absence
of that artifact MUST NOT block an independently qualified native release.

#### Scenario: Only one host has been qualified

- **WHEN** only a native host or only an independent companion has passed acceptance
- **THEN** the release advertises only that verified path
- **AND** the other host and any external connector require their own receipts

### Requirement: An admitted HTTP caller belongs only to its request

For a protected endpoint the selected HTTP policy MUST run once per request
that passes intake, including initialization, listing and session operations.
The key-bound adapter MUST reject an absent, null or unrelated caller before
dispatch and preserve an application refusal response. Only the explicit
binding for that request may satisfy the associated MCP middleware.
A session ID, registration, argument, earlier request or ambient service MUST
NOT supply a missing caller. Plain admission MUST convey no caller.
The application MUST retain control of its resource, claims, visibility,
subject resolution, invocation data and domain authorization.

#### Scenario: A caller changes on a reused session

- **WHEN** a writer becomes a reader on the same session during another request
- **THEN** the next list and direct operation use only the current request's authority
- **AND** acquisition of a service invocation still requires an active handler

#### Scenario: Admission precedes static discovery

- **WHEN** an admitted client reads a static skill without requesting a subject
- **THEN** HTTP policy has run but a deferred subject lookup may remain unused
- **AND** invalid credentials cannot bypass a protected endpoint on that path

### Requirement: Own a process-local change subscription and serial requests

The selected local harness MUST defer work until all native mounts succeed. It MUST open the application's scoped Effect subscription with only declared resource access and wait for its active read end before invoking the handler. It MUST request one immediate pass and await settlement before each later request. Only a wake on the returned dequeue may request another pass. The application owns buffering, retry, identity and work selection. The harness MUST distinguish mounting, liveness and first-success readiness and MUST expose unexpected terminal failure without disclosing the source or invocation error.

#### Scenario: A change arrives during the first pass

- **WHEN** the app retains one pending wake and publishes during a held initial pass
- **THEN** a single follow-up runs after that pass settles and the handlers never overlap
- **AND** no new work occurs while the source is idle

#### Scenario: A recoverable pass fails

- **WHEN** the initial pass fails with a typed error
- **THEN** the subscription remains live and readiness waits for a later successful pass
- **AND** the host does not invent a retry trigger

#### Scenario: A listener cannot continue

- **WHEN** subscription fails, its queue closes unexpectedly, or the local driver terminates with a defect
- **THEN** liveness and readiness fail for that owner even if a sibling answers requests
- **AND** terminal state cannot be mistaken for another wake

#### Scenario: A buffered queue stops accepting changes

- **WHEN** the source begins closing with an item still buffered and an active pass
- **THEN** liveness and readiness fail before the buffer drains and no new pass starts
- **AND** immediate shutdown interrupts the current pass while graceful failure permits it to settle

#### Scenario: Multiple occurrences join the same local owner

- **WHEN** the process selects two local occurrences with different identities
- **THEN** each subscribes and executes independently and readiness waits for both first successes
- **AND** a later typed failure reports a warning until recovery without losing that first success

#### Scenario: Startup rolls back or a subscription is pending

- **WHEN** a later mount fails
- **THEN** no local work has started and the mounted prefix rolls back
- **AND** after successful mounting the process can stop even while subscription acquisition is pending

#### Scenario: Shutdown contends with an interactive request

- **WHEN** the process stops with a pass running and an interactive request waiting on the same lock
- **THEN** closing admission prevents another pass and signals the local owner before waiting on native stops in either order
- **AND** the owner joins the active call and all its admitted service descendants before releasing the subscription
- **AND** a shared provider can keep a separate admitted borrower alive after local unsubscribe
- **AND** an admitted interactive request can finish before ordinary provider release
- **AND** concurrent stops share settlement and a missed deadline never permits early release

### Requirement: Cancellation during mount preserves native cleanup

The mounting owner MUST close invocation admission when pending startup is cancelled and MUST prevent activation. It MUST retain custody of each native handle returned before or during cancellation and use the existing reverse native stop and process stop sequence. Cancellation after activation MUST leave the running process and its stop handle unchanged.

#### Scenario: A native mount returns after cancellation

- **WHEN** cancellation arrives while a native mount is pending and that mount later returns a handle
- **THEN** mounting starts no further harness and never activates the process
- **AND** an invocation attempted after cancellation is refused while the mount is still pending
- **AND** it stops the late handle before the mounted prefix, keeping dependencies alive until native stops settle
- **AND** a stop failure is reported on the cancellation outcome while remaining cleanup continues

#### Scenario: Activation won the race

- **WHEN** the process has activated and its startup signal is aborted
- **THEN** invocation admission remains open until normal stop
- **AND** sibling startups and processes keep their own independent lifetimes

### Requirement: A selected public API can admit browser WebSocket calls

A `server/api` plugin that selects WebSocket calls MUST declare a separate
native oRPC router with a literal upgrade path and a verifier. The Elysia owner MUST require an
explicit host opt-in for that selection. It MUST refuse ambiguous paths
before listening. An upgrade MUST match the selected path and trusted
browser origin and authority before verification. Missing or invalid
credentials MUST NOT produce a peer. Each successful connection has
exactly one app-verified caller. Reconnection MUST require admission
again. Frames MUST NOT set or replace the caller. The caller snapshot
MUST remain independent of the verifier's source object and immutable
across calls. A denied upgrade MUST retain its response through body
consumption or cancellation. Other protocols on unrelated HTTP routes
MUST retain their ordinary dispatch.

Habitat MUST keep router construction on the private selected-source path
and preserve the exact occurrence and its declared service, resource and
workflow capabilities. Socket calls MUST use their native oRPC signal
and the ordinary process invocation and Effect bridge. They MUST NOT
receive a synthetic HTTP request. The socket selection MUST NOT publish
HTTP operations, mirror HTTP routes or grant access to internal RPC.

#### Scenario: Two callers on the same listener

- **WHEN** two browsers establish separate verified connections and issue
  a call with the same request ID and conflicting identity hints
- **THEN** each service client sees the caller selected for its own peer
- **AND** cancelling one call leaves its sibling and the other peer usable

#### Scenario: Reserved route conflict

- **WHEN** a selected upgrade path overlaps publication, another selected
  upgrade path or a matching native HTTP route
- **THEN** the host refuses the mount before binding its address

#### Scenario: Untrusted request

- **WHEN** a browser omits its origin, uses a different authority, selects
  an undeclared path or fails the plugin verifier
- **THEN** no connection or procedure is admitted
- **AND** host and path rejection precede the plugin verifier

#### Scenario: A refused browser goes away

- **WHEN** a client aborts a streamed refusal and the response body is
  still handling cancellation at shutdown
- **THEN** storage remains available until that cancellation finishes
- **AND** no peer or procedure is created

### Requirement: The listener bounds and drains unary socket work

The listener MUST support overlapping unary calls on one peer without
serializing cancellation behind them. A finite per-peer admission limit
MUST retain capacity through descendant cleanup and refuse excess calls
without a waiting queue. Unsupported streams MUST NOT start unbounded
transmission. The host MUST bound incoming frame size and native buffered
output. A queued send MUST NOT be replayed. Delivery failure MUST close
the affected peer without declaring a domain result or retrying the call.

Stop MUST close intake, interrupt pending verification, terminate peer
admission and join dispatch, peer cleanup and the existing single graceful
native stop before provider release. A late verification result MUST NOT
open a peer. Native failure MUST NOT skip sibling cleanup. A deadline
MUST preserve the ongoing drain.

#### Scenario: A write completes while a read waits

- **WHEN** a browser issues a held read and a write on the same socket
- **THEN** the write can respond independently and the read can be cancelled
- **AND** a slot held by a cancelled invocation becomes available only after
  its last descendant releases it

#### Scenario: A slow reader loses a reply

- **WHEN** native sends queue and a later reply cannot be sent
- **THEN** the host closes that peer and keeps a second peer usable
- **AND** the service can answer a new authorized lookup for an accepted
  command without a transport replay

#### Scenario: A service outlives a shutdown deadline

- **WHEN** shutdown interrupts verification and closes a peer during an
  accepted write whose finalizer remains held
- **THEN** repeated stops share the native stop and report the ongoing drain
- **AND** the provider releases once after cleanup and a subsequent start
  can serve the same address

### Requirement: Elysia may report the native bound URL

The Elysia harness MUST accept an optional `onListening` callback. It MUST
validate and capture the callback during cold configuration. After a successful
native bind it MUST call the supplied observer once per listener with a fresh
URL containing the actual bound port. Mount MUST await a returned promise
before handing ownership to the process. It MUST NOT expose the native server or
change the configured origin, process readiness or health contract. A failed
bind MUST NOT deliver an address.

#### Scenario: Independent ephemeral listeners

- **WHEN** two loopback listeners bind port zero concurrently
- **THEN** each observation identifies its own reachable listener
- **AND** stopping one leaves the other operational

#### Scenario: An incumbent keeps its port

- **WHEN** a second listener fails to bind an occupied address
- **THEN** the contender delivers no observation and the incumbent still serves requests

#### Scenario: Address notification fails

- **WHEN** the observer throws or its returned promise rejects
- **THEN** the harness MUST await its existing graceful shutdown before rejecting the mount with the original failure
- **AND** the released address can be bound again

### Requirement: A public WebSocket can own a resource per opened peer

The process MUST run the selected public API plugin’s optional
`webSocket.open` Effect once per admitted native open with the verified
caller, declared capabilities, connection signal and a synchronous
`withdraw` function for that peer. Procedures MUST wait for successful
acquisition and receive its inferred result as `context.connection`.
Each call MUST retain its own invocation clients and cancellation.

#### Scenario: Admission without open

- **WHEN** verification refuses a request, upgrade fails or shutdown wins before open
- **THEN** no connection resource is acquired

#### Scenario: A plugin omits open

- **WHEN** an existing socket accepts a call without declaring `open`
- **THEN** the procedure runs without a connection binding or any additional handshake

#### Scenario: Early calls fill the available slots

- **WHEN** acquisition is pending and calls reach the existing per-peer limit
- **THEN** excess calls are refused and cancellation can still free a waiting slot
- **AND** after acquisition only the remaining live calls can enter procedures

#### Scenario: Acquisition fails

- **WHEN** the open Effect fails with calls waiting
- **THEN** the host closes that peer without dispatching those calls
- **AND** cleanup runs for resources already acquired while other peers stay usable

### Requirement: Withdrawal ends delivery to exactly one peer

The host MUST act synchronously when the application first calls
`withdraw({ code, reason })` on a live peer. It MUST remove that
peer's right to dispatch new calls and send replies before invoking any
reentrant cleanup. It MUST signal cancellation and request native close
with the application's valid code and reason. Repeated or stale withdrawal
MUST have no effect. The host MUST check the exact peer after encoding,
immediately before native send. Withdrawal MUST NOT undo a service decision
or replay a reply that native send already accepted.

#### Scenario: Two connections share the same caller

- **WHEN** the application withdraws an idle connection and opens a replacement for the same caller
- **THEN** the old peer closes once with the selected code and reason
- **AND** a late close and repeated withdrawal for the old peer leave both the replacement and its sibling usable

#### Scenario: Withdrawal occurs during encoding

- **WHEN** a service accepts an operation and the application withdraws the peer while its computed reply is still encoding
- **THEN** resuming encoding makes zero native send attempts for that reply
- **AND** an authorized sibling can look up the accepted result by ID without repeating the operation

#### Scenario: Enqueue occurs first

- **WHEN** native send accepts a reply under backpressure and withdrawal follows
- **THEN** the host makes exactly one send attempt even if drain fires later

### Requirement: One drain owns the opened connection through cleanup

Disconnect, withdrawal, transport failure and host shutdown MUST converge
on one cleanup per peer. The process MUST retain the binding through
admitted calls and their descendant finalizers. It MUST close the
connection scope to interrupt scoped watchers, release acquired resources
once and join remaining native work before disposing providers.

#### Scenario: Acquisition succeeds after close

- **WHEN** a peer closes during acquisition and shutdown starts before acquisition succeeds
- **THEN** the late binding is released once without admitting a call or reviving the peer
- **AND** shutdown waits for that release

#### Scenario: An idle watcher needs scope closure to exit

- **WHEN** an idle peer disconnects while a scoped watcher waits for a notification
- **THEN** closing the scope interrupts the watcher without requiring a notification
- **AND** provider disposal waits for the watcher's underlying service cleanup even if the watcher has already exited

#### Scenario: A descendant outlives a shutdown deadline

- **WHEN** a call or watcher is still cleaning up after the shutdown deadline
- **THEN** repeated stop joins the original drain and the provider stays available
- **AND** completion after cleanup preserves the fact that the deadline was exceeded

### Requirement: One admission decision precedes ordinary HTTP dispatch

The host MUST call a configured `admitHttp(request, signal)` once per
ordinary request before compiled Elysia dispatch, including discovery,
wildcard routes and misses. Only literal `true` permits
dispatch. The host MUST return a terminal refusal Response with its status,
body bytes and application headers intact. Exceptions and invalid decisions
MUST fail closed. The final cancellation check and handoff of the original
Request to compiled fetch MUST occur in one synchronous turn.

Client disconnect or stop MUST signal pending verification. Stop MUST
close intake and join verification and late response cancellation alongside
the existing single native stop before releasing providers, even after
native failure. A late approval MUST NOT dispatch.

#### Scenario: Existing public host

- **WHEN** a public host supplies document metadata and omits HTTP admission
- **THEN** discovery and procedures retain their native responses with no new credential requirement

#### Scenario: A private HTTP-only host

- **WHEN** the app refuses discovery, a file GET, a wrong method, an unwanted query or a miss on a host without sockets
- **THEN** each request returns the app's refusal after one check with zero handler calls, reads or service invocations
- **AND** an allowed navigation without Origin retains its exact response bytes and application headers

#### Scenario: The verifier fails

- **WHEN** the HTTP verifier throws, rejects or returns a value other than true or a Response
- **THEN** the request fails without dispatching a handler or opening a peer

#### Scenario: A client disappears during verification

- **WHEN** the client disconnects and native stop settles while the verifier still holds cleanup
- **THEN** provider release waits for that cleanup and cancellation of any late refusal body
- **AND** a late approval starts no HTTP handler

### Requirement: Upgrade admission stays separate from ordinary HTTP

On a socket-enabled listener the host MUST check upgrades against the selected
path, authority, Origin and handshake before invoking only the selected
socket verifier. Failure MUST be terminal. Ordinary HTTP MUST NOT run
socket verification.

The host MUST require the exact Origin and Host from a single URL.
An explicit HTTP(S) origin supplies both values. With
`webSocket.origin: "listener"` the host MUST use this mount's native
server URL at upgrade time and require a literal `127.0.0.1` or `::1`
bind. The host MUST NOT derive expected values from the request, resolve
aliases or trust forwarding fields. Other protocols off the reserved path
MUST retain ordinary HTTP dispatch.

#### Scenario: Direct listeners receive different ephemeral ports

- **WHEN** two loopback mounts select `"listener"` and bind port zero
- **THEN** each accepts only its own bound Origin and Host for verification
- **AND** changing the URL copy passed to `onListening` cannot change either comparison

#### Scenario: Direct selection requires literal loopback

- **WHEN** a host selects `"listener"` with a wildcard, a hostname or a non-loopback address
- **THEN** the host rejects the configuration before binding

#### Scenario: A proxy preserves public authority

- **WHEN** a valid handshake preserves Origin `https://files.example:8443` and Host `files.example:8443` and the socket verifier refuses access
- **THEN** the verifier runs once and the browser receives its refusal
- **AND** HTTP admission, peer acquisition and procedures never run

#### Scenario: Forwarding fields cannot repair an authority mismatch

- **WHEN** the configured public origin is `https://files.example:8443` and a proxy substitutes `localhost`, an IP address or a different port for the expected Host
- **THEN** the host refuses the upgrade before verification even if forwarding fields claim the expected authority
- **AND** an absent or mismatched Origin also fails before verification

#### Scenario: A failed upgrade cannot read a file

- **WHEN** an upgrade uses a wrong path, method or query, fails verification or fails native upgrade
- **THEN** no HTTP fallback or peer acquisition occurs
- **AND** unrelated non-WebSocket protocols on ordinary routes still pass through the HTTP path

### Requirement: Admission evidence stays private to connection setup

The process MUST capture an optional immutable `handoff` string once
from successful socket admission, separately from the caller. It MUST
reject supplied non-string evidence or evidence without an `open` hook.
On native open it MUST remove the string from the connector and pass it
only to the selected plugin's `open` once. Frames MUST NOT set or replace
it. The host MUST NOT expose it through procedure context, published
documents or portable topology.

#### Scenario: The verifier reuses a mutable source

- **WHEN** the source changes after verification and two peers share a caller
- **THEN** each open sees only its own immutable evidence and calls see the plugin's connection result
- **AND** failed upgrades acquire nothing and existing callers without evidence keep working

#### Scenario: Invalid handoff

- **WHEN** an untyped verifier supplies a non-string handoff or supplies one without setup
- **THEN** the host refuses admission before upgrade and no resource is acquired

### Requirement: The exact peer must still be eligible at enqueue

When the plugin supplies synchronous `canSend(connection)`, the host MUST
require literal `true` for every encoded reply, including errors, immediately
before native enqueue. It MUST check the exact live peer again after the
decision without yielding. A false, thrown or invalid result or the absence of a
usable binding MUST suppress the reply and close only that peer. The first
close decision MUST survive reentrant withdrawal. The existing withdrawal
and drain guarantees MUST apply with or without the predicate.

#### Scenario: Expiry during encoding

- **WHEN** the app permits delivery only before expiry and the timer has yet to run
- **THEN** an encoded reply one tick before expiry can send, while equality and later times produce zero sends
- **AND** a same-caller sibling can retrieve the committed receipt without repeating the write

#### Scenario: An early error has no usable binding

- **WHEN** a guarded peer reaches an error reply before acquisition completes
- **THEN** the host sends no error bytes and a late resource releases once

#### Scenario: A decision races with withdrawal

- **WHEN** the predicate withdraws the peer and then returns true
- **THEN** no reply reaches native send and concurrent close causes only one cleanup
- **AND** a reply already queued while permitted stays queued once without replay on drain

#### Scenario: The decision fails

- **WHEN** the predicate throws or returns a non-boolean
- **THEN** only that peer closes and no reply bytes reach native send

### Requirement: Request and reply limits apply to separate messages

The host MUST apply `maxPayloadLength` to input and `maxReplyBytes` to
each encoded reply, counting the oRPC envelope and UTF-8 bytes. Omitted
`maxReplyBytes` MUST use the resolved input limit. Both limits MUST remain
independent of `maxInFlight` and native `backpressureLimit`.

#### Scenario: A small request returns a larger reply

- **WHEN** a host admits up to 2,048 input bytes and allows larger bounded replies
- **THEN** messages just below and at each limit fit, including multibyte payloads
- **AND** one excess input byte prevents service invocation while one excess reply byte closes only the affected peer without sending that reply
- **AND** seven concurrent calls and a 512 KiB backpressure threshold remain independently selectable

#### Scenario: An existing host changes only its input limit

- **WHEN** the host sets a custom input limit and omits the reply limit
- **THEN** the same byte count bounds each incoming message and each encoded reply

### Requirement: A selected root module can share one listener with internal RPC

The cold `@habitat-ai/sdk/runtime/harnesses/elysia` companion MUST expose
`createWebRpcHarness` for one `web/app` root module and optional
`server/internal` records. It MUST use the existing adapters and mount the
same descriptor once for its registered surfaces. It MUST NOT enable public
API publication or WebSockets, widen `createElysiaHarness` to accept web
registrations or change the standalone Bun web host's module contract.

Cold configuration MUST capture the intended projection and deployment
without reading files, invoking a module loader or starting a listener.
Before binding, the host MUST check the web role and surface, capability and
instance, sole module route ID and root path, preserved loader identity and
route reference owner against the corresponding lowered record. It MUST
reject missing, ambiguous, mismatched or unsupported selections and an
unreadable entry. It MUST NOT invoke the browser loader or use the deployment
directory as evidence of selection.

#### Scenario: Two independent clients reach one process

- **WHEN** the application registers the same descriptor for the selected web and internal surfaces
- **THEN** a browser can load the build and a separate client can invoke the selected procedure at the same bound address
- **AND** mount reports one listener and the browser loader remains uncalled on the server

#### Scenario: A directory exists without the intended selection

- **WHEN** the web record is absent, has a different instance, reuses the loader under another owner, substitutes a loader at the same path or includes another route
- **THEN** the host refuses before binding or notifying the address observer
- **AND** a web Effect in place of the module also fails before bind

### Requirement: The internal namespace remains exclusive across profile changes

The host MUST determine ownership from `new URL(request.url).pathname` on
the native Request. It MUST reserve `rpcBase` and its slash descendants for
every method. The native server can normalize dot segments before admission.
It MUST check every selected internal base against that reservation and
retain native route conflict checks. It MUST refuse conflicting ownership
among the RPC namespace, entry aliases, asset namespace and additional
navigation paths before binding. Removing the internal registration MUST
leave the reservation intact without selecting or constructing procedures.

Configured HTTP admission MUST precede dispatch once per ordinary request,
including web requests and misses. Refusals MUST remain terminal. Within
the reserved namespace the host MUST preserve standalone internal dispatch
with the original Request, native context, response and cancellation.
An unmatched procedure MUST terminate as a miss. Method and content
negotiation MUST NOT turn an RPC result into a web response.

#### Scenario: The native server normalizes the request path

- **WHEN** the configured base is `/rpc` and the native Request presents `/maps/../rpc/read` as `/rpc/read`
- **THEN** the reservation applies to `/rpc/read`
- **AND** a request already normalized to `/index.html` follows entry rules
- **AND** encoded paths still visible as `/%72pc` or `/rpc%2fread` receive no document

#### Scenario: A route changes while the profile is edited

- **WHEN** the reserved base is `/rpc` and an application declares navigation to `/rpc/help`
- **THEN** the host refuses before bind with RPC selected or deselected
- **AND** a selected internal base changed to `/commands` without updating the reservation also fails
- **AND** disjoint native procedures at the same reserved base may coexist

#### Scenario: RPC is deselected

- **WHEN** the host retains `/rpc` and receives admitted HTML requests for `/rpc`, `/rpc/` and `/rpc/unknown` without internal records
- **THEN** each returns 404 without serving the document or invoking a service
- **AND** a separately declared navigation to `/rpcx` still works

#### Scenario: Native outcomes survive web selection

- **WHEN** identical clients exercise success, wrong method, malformed input, unknown procedure, refusal and typed failure against standalone and shared hosts
- **THEN** the status, application headers, response bytes, verification counts and service calls agree for each case
- **AND** accepting HTML cannot recover a miss or refusal as a successful document
- **AND** refusing a document or asset request also ends dispatch after one admission decision

### Requirement: Built web publication is bounded by the entry and public assets

The host MUST support GET and HEAD for the entry at `/` and `/index.html`
and for published assets. HEAD MUST omit the body. The host MUST apply a
supplied `web.transformIndex` to the deployed `index.html` once during
preparation and serve the document with private, no-store caching without
changing the deployed files. Additional document navigation MUST require
an exact `web.navigation` grant and a GET or HEAD explicitly accepting HTML. Other
methods MUST NOT serve files or fall back to a document.

The host MUST treat the build directory as read-only and serve public assets
under `/assets/` with their bytes and usable media types. It MUST exclude
source maps, dot paths, symbolic links and incidental deployment files.
A missing asset MUST return 404 even if the client accepts HTML.

#### Scenario: A portable build is relocated

- **WHEN** an installed application serves a relocated build with a document transform and `/maps/draft` as an additional navigation
- **THEN** the entry, alias and refreshed navigation return the same marked document with private, no-store caching
- **AND** a browser loads its imports, lazy chunk, style and font and receives a module worker reply
- **AND** the build on disk remains unchanged and independently usable

#### Scenario: A client inspects an entry or asset

- **WHEN** an admitted client sends HEAD to the entry alias, a declared navigation accepting HTML or a published script
- **THEN** it receives the corresponding GET status, media type and caching policy without a body

#### Scenario: Navigation cannot claim an asset

- **WHEN** an admitted client requests a worker removed after mount, a source map, a dot path, a symbolic link or an incidental deployment file with HTML accepted
- **THEN** the response is 404 with no document or private bytes
- **AND** a JSON-only request or POST to an additional navigation gets no document
- **AND** declaring a navigation under `/assets/` fails before bind

### Requirement: The shared listener has one rollback and drain

Both surfaces MUST share Elysia's existing exclusive bind, address observer,
health reporting and single graceful stop. A failed mount MUST finish its
native cleanup before rejection. Stop MUST close intake and join pending
admission, admitted work and native cleanup. Process resources MUST remain
available through invocation and response cleanup, including cancellation.
A deadline MUST NOT authorize early release or a second stop operation.

#### Scenario: Preparation fails

- **WHEN** the entry is missing or its transformation fails
- **THEN** the host fails before binding or announcing an address

#### Scenario: Startup fails after bind

- **WHEN** the observer rejects after bind
- **THEN** rollback drains the listener before reporting the original failure and the port can be reused

#### Scenario: Another mount fails after handoff

- **WHEN** a later harness fails after the shared listener returned its handle
- **THEN** runtime mounting stops that handle once in reverse mount order before releasing providers

#### Scenario: A blocked stream and web request share the lifetime

- **WHEN** a client cancels an RPC stream after one event with the next read pending and concurrent stops begin with web work outstanding
- **THEN** the stream receives cancellation, new intake closes and health cannot return to passing
- **AND** the stops share one native drain and provider release waits for both surfaces' cleanup
- **AND** after settlement the address can be bound again

### Requirement: A selected unary HTTP link and listener correlate the actual exchange

An app MUST be able to select tracing once on a native oRPC Fetch link and independently on an Elysia listener. A selected sender MUST clear inherited W3C trace context and baggage. With live tracing and an explicit peer it MUST send only the CLIENT span's trace parent to that exact HTTP(S) origin. It MUST check the resolved origin on each call, refuse a mismatched peer before transmission and refuse redirects. A selected listener MUST decide parentage once after admission, before RPC dispatch. A remote parent MUST require explicit trust. No trace field confers an application grant.

#### Scenario: Two concurrent calls share a selected peer

- **WHEN** overlapping unary calls complete with success and a declared 403 across two traced processes with distinct service names and trusted propagation
- **THEN** each request has a separate CLIENT and exactly one SERVER with the wire trace ID and the CLIENT's span ID as direct parent
- **AND** its operation and local service work descend from that SERVER without additional HTTP edges
- **AND** the 403 marks the client as an error while the server reports no transport error

#### Scenario: A fault or cancellation occurs

- **WHEN** an operation produces HTTP 500 or a caller cancels an admitted request
- **THEN** a 500 marks both HTTP spans as errors
- **AND** cancellation preserves the original request signal, teardown and native caller outcome without turning an intentional client abort into a transport fault

#### Scenario: Local policy or a missing parent

- **WHEN** the sender selects no propagation destination or the listener declines the inbound parent
- **THEN** the receiving operation cannot reconnect to the caller through oRPC extraction
- **AND** the application still receives the original Fetch request with its own headers and signal
- **AND** restoring both selections restores the direct pair without changing unrelated native routes

### Requirement: A Mac menu grants verified access to one live installed application

An installed AppKit host SHALL retain recovery controls independently of its
child. The native mount MUST bind only the selected menu. A browser handoff
MUST require successful startup and a current, compatible instance serving
the verified web root. Failures MUST be bounded and omit private settings,
paths and raw process output.

#### Scenario: A bound listener still awaits product checks

- **WHEN** the listener binds before the application finishes its readiness and product checks
- **THEN** Open and any verified address remain unavailable until the checks pass
- **AND** rejection rolls back the owned start and preserves recovery

#### Scenario: A second instance selects a different application

- **WHEN** two launches share the same app ID and release but select different providers or incompatible native bindings
- **THEN** the second launch refuses the original address before checking the destination
- **AND** the second launch neither provisions its own process nor stops the owner

#### Scenario: A second instance loses its original owner

- **WHEN** a borrower requests an address after ownership changes or the mount is withdrawn
- **THEN** it refuses the stale destination even if the same port serves the same contents
- **AND** the check neither launches a replacement nor stops an existing process

#### Scenario: Quit overlaps native work

- **WHEN** Quit occurs during startup or an asynchronous address check
- **THEN** any delayed result loses authority and no browser opens
- **AND** the shell settles its own child handles without waiting for or stopping a borrowed owner

#### Scenario: Shutdown overlaps accepted application work

- **WHEN** the installed owner stops with accepted requests pending
- **THEN** publication ends before drain and that instance cannot publish again
- **AND** concurrent stop requests share native teardown and accepted work settles before provider disposal

#### Scenario: A helper never reports readiness

- **WHEN** the helper exits early, sends a malformed frame or never answers
- **THEN** the shell fails closed and keeps Quit available
- **AND** Retry cannot start another owner over a retained child

#### Scenario: A product handles a reopen

- **WHEN** native controls consume the reopen event
- **THEN** the stock menu neither resolves nor opens a page

#### Scenario: A user confirms a change that needs the app stopped

- **WHEN** the selected owner confirms a change for the same generation or recovers a failed reserved start
- **THEN** the host waits for clean owner exit and holds an exclusive reservation while the change runs
- **AND** a borrowed start, stale confirmation or competing owner cannot apply the change
- **AND** any later restart is explicit and cannot repeat the change

#### Scenario: Quit overlaps a confirmed change

- **WHEN** Quit overlaps a change waiting for the helper to exit
- **THEN** the pending change does not run
- **AND** if a change already began the host waits for it and suppresses restart

### Requirement: Attach a selected MCP catalogue to an existing HTTP listener

A server entrypoint MUST be able to attach its selected native MCP catalogue to
one exact path on a listener the application already owns. The host owns
authority and Origin checks, body limits, routing, response framing and
capacity. Habitat MUST enforce the selected path and require explicit admission
on each eligible request. The host MAY map evidence it verified for this
request to the same caller binding used by the native HTTP listener. A stale
callback MUST fail before admission. Mounting MUST finish attaching before
readiness and unwind a failed attachment. Stop MUST detach the route once
without closing the listener or changing another registration.

#### Scenario: One listener serves health and MCP

- **WHEN** an entrypoint attaches a catalogue beside a health route
- **THEN** the host can forward a request using its already verified caller
- **AND** listing and direct invocation use the current caller and selection
- **AND** changing the entrypoint to trusted stdio requires no HTTP identity

#### Scenario: A route is replaced

- **WHEN** the stopped catalogue's callback receives another request after a new mount
- **THEN** it refuses the request without consulting either admission policy
- **AND** the new registration and the health route remain available

#### Scenario: A route conflicts with an existing registration

- **WHEN** the host refuses attachment because the path is occupied
- **THEN** startup fails and releases the attempted mount
- **AND** no existing handler is replaced or stopped

### Requirement: An attached MCP exchange settles its own work

The attached transport MUST preserve progress and demand-driven delivery.
Cancellation of the request, host work, response reader or mount MUST reach
cooperating work. Habitat MUST join each admitted handler and its tracked
service descendants before rejecting dispatch, returning a bodyless response,
closing or erroring its response stream, or settling the cancellation that
started source cleanup. A verifier's refusal belongs to the host once returned.
A canceled verification MUST settle and discard any late response.

The host MUST drain the original response or await the first cancellation it
initiates before releasing its permit. On stop, Habitat MUST terminate live
exchanges, including unread responses, and join them before registration
and provider release. Siblings MUST be able to finish independently.

#### Scenario: The client leaves before headers

- **WHEN** an admitted service is still finalizing after a disconnect
- **THEN** the exchange cannot release its single work slot until that service settles
- **AND** another exchange with independent capacity can finish

#### Scenario: A progress response loses its consumer

- **WHEN** a progress event reaches the client before the service finishes
- **AND** the host cancels the reader or the body fails
- **THEN** cancellation reaches the service and terminal settlement waits for its cleanup
- **AND** a subsequent request can reuse the released capacity

#### Scenario: Stop encounters an abandoned response

- **WHEN** the host has locked a response and will never pull again
- **THEN** stop can cancel the underlying response without the host releasing its reader
- **AND** handler and service cleanup finish before registration and provider release
