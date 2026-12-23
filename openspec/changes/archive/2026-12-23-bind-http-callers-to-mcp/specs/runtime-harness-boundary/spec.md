## MODIFIED Requirements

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

## ADDED Requirements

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
