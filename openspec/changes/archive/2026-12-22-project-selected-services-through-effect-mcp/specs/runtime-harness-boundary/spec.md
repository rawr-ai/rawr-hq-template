## REMOVED Requirements

### Requirement: MCP remains an external server-process projection

**Reason**: The server role now supports native Effect MCP registration and
hosting. The external companion remains independently testable.
**Migration**: Existing companions keep the generic harness contract. An app
can explicitly select the new server plugin and its native harness. Neither
deployment inherits the other's acceptance.

## ADDED Requirements

### Requirement: The server role can present one selected native MCP catalogue

Habitat MUST let an application declare a `server/mcp` plugin and select a
native MCP harness at its entrypoint. MCP remains a server projection. A new role,
app kind, supervisor, service registry or provider graph MUST NOT be required.
The SDK MUST expose the cold plugin factory on `@habitat-ai/sdk/plugins/server`
and the host factory on `@habitat-ai/sdk/runtime/harnesses/mcp`. The generic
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
