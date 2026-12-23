## MODIFIED Requirements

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

- **WHEN** a procedure fails with a declared native `CONFLICT`, or with a
  custom declared code without a native status mapping
- **THEN** the stock host preserves native code, message and status: 409 for
  `CONFLICT` and 400 for the unmapped custom code in the selected cohort
- **AND** it MUST NOT simulate the previous wire representation or expose a
  Habitat-specific status mapping

#### Scenario: An existing service adopts the new SDK

- **WHEN** a service owner aligns the SDK and existing native dependencies with the new host
- **THEN** the service implementation and host share the same native implementer and the official extension is callable
- **AND** the upgrade requires no regeneration of the service source or change to an existing service@5 or service@6 selection
