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
