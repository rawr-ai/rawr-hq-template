# service-client-boundary Specification

## Purpose
Define how consumers call a service through a typed client while the service
keeps its contract, router and validation rules private. Each transport owns
the operations and policies it exposes.

## Requirements

### Requirement: Service clients expose calls and preserve private composition

The successor service blueprint and generated services SHALL expose only
the client package subpath. They MUST keep the aggregate oRPC contract, its
type, router, module schemas and private DTO exports inside the service.
A client MAY expose native client construction, its caller types, a sealed
service reference or factory, and bounded value helpers that expose no
schema or procedure handle. Consumers MUST use typed calls for execution.
A projection MUST own the operations, inputs, outputs and policy it exposes.

#### Scenario: Private service with a managed consumer
- **WHEN** a generated topic selects a service and a sibling declares it as a dependency
- **THEN** both consumers can call the selected client with inferred inputs and results
- **AND** neither imports a service contract or module schema

#### Scenario: A separate package consumes a compiled topic
- **WHEN** a topic exports its service selection and a reader imports the built topic
- **THEN** the reader retains precise call inputs, results and invocation requirements
- **AND** topic declarations use public entrypoints of declared dependencies and local files
- **AND** the reader needs no private service import or ambient transitive dependency

#### Scenario: An alternative export reveals the implementation
- **WHEN** a service re-exports its contract or a private module schema through a named alias, barrel or second package subpath
- **THEN** the successor service law rejects the offending source or export map

#### Scenario: A host implements a service requirement
- **WHEN** a sealed factory requires a named service-owned port as a parameter or the result of a supplied callback
- **THEN** the client MAY explicitly export that type by its original name
- **AND** the host can implement it without importing the private operation DTOs
- **AND** an independent protocol MUST remain with its owner

#### Scenario: A port export widens the public client
- **WHEN** an author exposes an unrelated type, a ports barrel, a procedure DTO or a nested return-type projection in place of the named port
- **THEN** the successor client rule rejects the source

#### Scenario: A transport uses the same field names
- **WHEN** a transport declares its own schema and maps values to a bound service call
- **THEN** coincident field names alone do not violate the service boundary

#### Scenario: Native invocation returns unknown data
- **WHEN** the CLI receives an invalid Catalog result through the native command host
- **THEN** it refuses that result without importing the aggregate contract or exposing a schema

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
