## MODIFIED Requirements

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
