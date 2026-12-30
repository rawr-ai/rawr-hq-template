## Context

A service already implements its operations on a private router. The final
router includes the middleware that governs execution. A procedure taken
from an earlier module can have the same type and omit that middleware.
A restricted service can also accidentally construct a wider client than
its advertised selection.

## Goals / Non-Goals

Give authors one place to choose each operation set. Preserve the native
client, the five context lanes, live authorization and the opaque handle.
This change leaves process selection, resource ownership, transport policy
and cross-process communication with their existing owners.

## Decisions

### Use the completed implementation once

```ts
export const reader = sealService(readerDefinition, {
  view: { work: { inspect: router.work.inspect } },
})
export const operator = sealService(operatorDefinition, { view: router })
```

The SDK retains the same view as the private callable contract and the input
to native construction. It supplies the synchronous constructor to the
existing private join and forwards options through the existing bridge.
The caller receives the inferred client. A second authored factory would
require proving the equivalence of two independent selections again.

The full router deliberately tracks additions. An inline selection lists
individual leaves so a new sibling stays private. A separate selection
variable used to connect two authoring sites. Removing it lets the rule
check the actual path within each seal, including a second handle.
A named factory can still receive a service-owned port and return a seal.
The standalone native factory continues to use the full router independently.

### Separate binding time from invocation time

The SDK supplies ready dependencies and defaults absent context lanes to
empty records. An optional synchronous `project` adapts ready values once
per binding. Retain its explicit values, including `undefined`. Check the
result against the selected procedures' initial context. Keep invocation
and execution-derived values outside that projection.

Read the invocation once. Validate it and pass that same value to optional
synchronous `captureInvocation` before deferring execution. Without capture,
retain the value by identity. Authors can copy a mutable envelope while
retaining a live peer or function. A blanket clone would break those cases.
A fresh execution gets its own provided context. Permission remains a
decision for the final procedure on each request.

## Risks / Trade-offs

- Equal signatures hide a swapped operation. Test the exact diagnostic span
  beside an identical unused literal. Check the installed client separately.
- Adding a valid leaf changes a grant. Only the application knows which
  grants it intended. Test exact keys and attempted calls to omitted paths.
- Inference can change emitted modifiers or leak private types. Compile a
  separate reader against emitted declarations and exercise native options,
  declared errors and cancellation.

## Migration Plan

The installed checker must recognize the new packet before production
owners select it. Habitat first ships the service@10 packet in 0.42.1 and
pins that checker for its own source. The managed API changes in 0.43.0.

Release review found that a private dependency could hide an operation
swap behind a variable. The published service@10 checker caught the same
swap inline. Keep that packet immutable. The 0.43.0 SDK ships service@11
and the CLI generates and migrates to it. Check each seal directly,
including private dependencies and factory returns. Habitat's three
internal services select the complete router. They move to service@11
when the repository pins the published 0.43.0 checker.

Release the CLI and SDK together. Update known generated examples through
the Nx migration after checking their source and selections. Stop before
writes on drift and explain the manual conversion. For custom clients,
select completed procedures, move stable adaptation to `project` and keep
only necessary per-invocation capture. Remove unused private aliases and
constructor imports. Retain direct client imports where still used.
For rollback restore the previous package pair, lockfile, owner selections
and matching source together. Existing packets remain available.
