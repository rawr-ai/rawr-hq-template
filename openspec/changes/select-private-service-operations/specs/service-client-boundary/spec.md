## ADDED Requirements

### Requirement: A service can seal distinct operation sets

The service blueprint SHALL admit multiple complete managed services in one
package. Each distinct service MUST have its own ID and declare its own
dependencies. A restricted service MUST use one private explicit selection
of implemented procedures as both its callable contract and the input to its
native router client. Each selected module and procedure MUST retain its
original path. Each seal MUST satisfy this rule independently. A service MAY
continue to expose its full direct client or a full managed service through
the same client entrypoint.

#### Scenario: Either client runs independently
- **WHEN** a process selects only the wake service and supplies its lease provider
- **THEN** it can call the wake procedure without provisioning publication resources
- **AND** the publication operations are absent from its typed and actual client
- **AND** selecting only the publication service works with the lease provider absent

#### Scenario: A later seal selects a different operation
- **WHEN** a valid service is followed by one whose `inspect` key selects `reconcile` with the same signature
- **THEN** the service client rule rejects the mismatched source path

#### Scenario: A native factory widens the selection
- **WHEN** a service declares a restricted selection and constructs its client from the full router
- **THEN** the service client rule rejects that factory even if the declared return type is narrow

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
