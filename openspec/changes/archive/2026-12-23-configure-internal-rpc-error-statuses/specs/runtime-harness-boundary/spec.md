## MODIFIED Requirements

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
