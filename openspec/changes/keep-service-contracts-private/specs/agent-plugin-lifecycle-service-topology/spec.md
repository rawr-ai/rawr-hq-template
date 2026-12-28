## MODIFIED Requirements

### Requirement: Service topology follows the canonical shell

The lifecycle service MUST expose one root base, composed contract, implementer,
router, typed local client, and only genuinely cross-cutting middleware. Every
module MUST own its contract, module construction, router composition, and
owner-local `model/{dto,policy,ports,...}`, with TypeBox schemas
colocated with their DTO authorities. Root `service/model` MUST contain only
ready host dependency contracts, dependency-owned observation types, and the
minimum service-owned domain model consumed by multiple modules. Current-main
selection belongs to that shared service model because governance and providers
consume the same service-owned policy; governance-only operation requests and
results remain in the governance module. The shared release-derivation
capability MAY expose the minimum closed release observation needed by releases,
packaging, and providers, while operator requests, results, and issues remain
under the releases module. The package source root MUST contain exactly
`client.ts` and the private `service/` spine, and the package MUST expose only
the `/client` specifier. That client face MAY expose client construction, its
single construction-options type, the sealed service reference, caller types and bounded input
admission required by callers. The contract, router, host context lanes, schemas, model,
modules, module-local handlers, ports, database stores, concrete providers, and
broad DTO barrels MUST remain private.

#### Scenario: Structural inventory is exact
- **WHEN** Habitat and package export inventories run
- **THEN** the root and each module match their closed positive topology
- **AND** a root facade, second package specifier, owner-local
  release/governance request under root model, sixth module, or public concrete
  provider fails the ratchet

Each module MUST expose a closed `contract/` directory through
`contract/index.ts`, a closed `router/` authorship directory, and one
module-root `router.ts` composition face. Operation handlers MUST be authored
directly in named `router/<operation>.ts` leaves or deliberate semantic
groups and composed as a plain router object by module-root `router.ts`. A
handler MAY call module-owned pure policy or
ready resource capabilities, but MUST NOT delegate its operation to a parallel
business entrypoint or acquire an ornamental `*Procedure` export name merely
for composition. Router files MUST consume the inferred module capability
surface and MUST NOT redeclare a local dependency bag or reconstruct root
context. The completed service MUST remove operation dependencies on broad
`deps`, `scope`, `config`, `invocation`, or `provided` lanes through
owner-qualified resource and middleware boundaries rather than claim those
additive native fields were subtracted.
Module `contract.ts` and `router/index.ts` alternatives MUST NOT exist. Optional
module middleware MUST use the equivalent closed `middleware/` catalog with one
`index.ts` and direct semantic leaves.

#### Scenario: Operation composition is direct
- **WHEN** module router exports and operation handler call sites are inspected
- **THEN** module-root `router.ts` composes the directly authored named router values
- **AND** no parallel operation function or individually named procedure wrapper
  or router-local dependency bag impersonates the oRPC composition boundary
