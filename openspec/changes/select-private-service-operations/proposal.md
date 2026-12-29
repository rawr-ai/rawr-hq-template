## Why

A worker that only wakes a job should need a lease and one call. Today the
service blueprint expects a managed client to construct the entire router.
That makes a service with two independent callers hard to express even
though Habitat can already bind each caller separately.

## What Changes

- Let a service package offer several complete managed services through
  `./client`. Each can expose a different set of operations and require a
  different set of resources.
- Check every selection against the private implementation. Preserve the
  ordinary direct client and the full managed client.
- Ship `service@9` with generated services, migration guidance and a packed
  example that exercises the clients independently.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `service-client-boundary` gains rules for service-owned operation sets,
  the callable surface they expose and the resources a caller needs.

## Impact

The SDK carries the versioned policy. The CLI generator selects it.
Services opt in through their manifests. Existing runtime plans, application
selection, invocation binding and transport contracts keep their current
meaning. The service still authorizes each operation.
