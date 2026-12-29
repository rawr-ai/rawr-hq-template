## Context

The [proposal](proposal.md) separates callers of one implementation. The
runtime already binds a complete service by its exact reference. The
`service@8` client rule also expects the native factory to use the full
root router. A wake worker and a publication worker have different resource
requirements even though they share that router.

## Goals / Non-Goals

Make the actual calls and dependencies of each client inspectable. Keep
the single-client path short. Keep service contracts and schemas private.
Leave caller identity, domain authorization and transport exposure with
their existing owners.

## Decisions

**Choose the operations in the service.** One package can seal distinct
services with different IDs and dependency plans. Each private selection
names the implemented procedures it needs.

```ts
const wakeView = { work: { wake: router.work.wake } }
```

Use the same value as `contract` and as the first argument to
`createRouterClient` in the invocation binding. [oRPC accepts an eager
router as a contract](https://orpc.dev/docs/contract/router#router-to-contract)
and [creates a local client from it](https://orpc.dev/docs/client/server-side#router-clients).
This avoids parallel lists for the contract and the router. A type-only
restriction would leave the entire router callable. Selecting a module
wholesale would silently publish future operations.

**Select the whole service in the caller.** A plugin uses `useService`.
A sibling uses `serviceDep`. Each binding supplies its own ready dependencies
and each call supplies its invocation. Moving selection into the consumer
would require distributing private procedures and determining their resource
needs from outside the service.

**Check the promises separately.** The blueprint checks source paths and
the native call against each seal. The packed caller checks the emitted
types, the actual handlers reached and the resources acquired. The product
checks its intended operation set independently. This keeps policy out of
the SDK and avoids a second registry of services.

## Risks / Trade-offs

- Two procedures can have identical signatures. Require the module and leaf
  keys to agree with their private router paths and test the wrong-handler case.
- A valid path can still be an unintended grant. A consumer should check
  its exact expected keys and denied calls. The service checks current
  authority on each permitted call.
- A workspace can hide a missing type dependency. Compile a clean consumer
  against the packed producer and check where the declarations resolve.
- Explicit selections add a few lines. Use the ordinary aggregate for
  callers that actually need every operation.

## Migration Plan

Publish the SDK policy and CLI generator together. Update both pins, select
`service@9` and run the ordinary project check. Keep the existing direct
factory when needed. Replace each pair of separately maintained restricted
contracts and routers with one private selection. Exercise the real callers
with the other provider absent. If a rollout fails, restore the prior
verified application artifact, manifests and lockfile together.
