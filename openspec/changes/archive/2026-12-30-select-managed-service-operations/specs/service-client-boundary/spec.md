## MODIFIED Requirements

### Requirement: A service can seal distinct operation sets

The service blueprint SHALL admit multiple complete managed services in one
package. Each distinct service MUST have its own ID and declare its own
dependencies. Each managed seal MUST supply one private `view`, either
the completed service router or an inline selection of its implemented
procedures. Each selected module and procedure MUST retain its original
path. Each seal MUST satisfy this rule independently. The SDK MUST use
that exact view as the callable contract and input to native client
construction. The author MAY supply only `project` and `captureInvocation`
alongside the view. A service MAY continue to expose its full direct
client or a full managed service through the same client entrypoint.

#### Scenario: Either client runs independently
- **WHEN** a process selects only the wake service and supplies its lease provider
- **THEN** it can call the wake procedure without provisioning publication resources
- **AND** the publication operations are absent from its typed and actual client
- **AND** selecting only the publication service works with the lease provider absent

#### Scenario: A later seal selects a different operation
- **WHEN** a valid service is followed by one whose `inspect` key selects `reconcile` with the same signature
- **THEN** the service client rule rejects the actual mismatched pair at its source location
- **AND** an identical unused literal elsewhere receives no diagnostic

#### Scenario: A service supplies independent construction
- **WHEN** a managed seal omits its view or supplies a separate contract or constructor
- **THEN** the successor service rule rejects that seal even if its declared client type is narrow

#### Scenario: A selection bypasses the completed router
- **WHEN** a restricted seal selects an earlier module procedure, an entire module or an alias of the selection
- **THEN** the successor service rule rejects that selection

#### Scenario: A service needs a host port
- **WHEN** a named factory requires a service-owned port or a callback returning it and returns a complete seal
- **THEN** the service can project that capability into its ready dependencies
- **AND** the factory can coexist with a direct native client

#### Scenario: A new procedure joins a private module
- **WHEN** the service adds a procedure without adding it to an existing restricted selection
- **THEN** the restricted client gains no operation
- **AND** the full direct client can still call the complete router

#### Scenario: Both clients run together
- **WHEN** a process selects both services in either order
- **THEN** each client receives only its declared dependencies and a fresh invocation per call
- **AND** typed errors and cancellation reach the caller through the existing service bridge
- **AND** shutdown releases the acquired resources

#### Scenario: Distinct services claim one ID
- **WHEN** a process selects two distinct complete services with the same ID
- **THEN** Habitat refuses the selection before acquiring resources

## ADDED Requirements

### Requirement: The SDK binds the selected procedures to ready and invocation context

The SDK MUST check that the assembled initial context satisfies the selected
procedures. Only ready dependencies, scope and config MAY enter synchronous
`project`. The SDK MUST preserve the projection's values and keep invocation
and provided context separate. The process MUST validate the supplied
invocation once and bind that same input by identity unless the author
supplies synchronous `captureInvocation`. Both hooks MUST reject asynchronous
results. Execution MUST use the existing bridge and preserve native client
options, declared errors and cancellation.

#### Scenario: A service uses the default binding
- **WHEN** a service has no scope, config or invocation schema and supplies no hooks
- **THEN** it receives its ready dependencies and empty records for those absent lanes
- **AND** each execution starts with a fresh provided record

#### Scenario: A projection supplies explicit values
- **WHEN** a binding projects a dependency and explicitly returns undefined scope or config
- **THEN** projection runs once per ready binding and each projected lane is read once
- **AND** repeated calls retain the projected dependency and the explicit undefined values
- **AND** a fresh process assembly runs its own projection with its own ready dependencies

#### Scenario: An invocation can change between reads
- **WHEN** the caller supplies invocation through a getter and the service specifies capture
- **THEN** the process reads the getter once and validates that value without decoding it again
- **AND** capture receives the same value once before binding returns
- **AND** deferred execution uses that capture independently of overlapping calls

#### Scenario: Permission changes after binding
- **WHEN** capture retains a live peer and the service revokes its permission after a successful call
- **THEN** a fresh request through the bound client runs the final guard and fails without performing the operation
