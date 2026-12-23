## Why

An app can serve a writer interactively and still need to reconcile work before the first client connects. A second process talking to the same store lacks the writer's in-memory locks. A provider starts too early to use bound services. A detached loop can outlive the resources it borrows.

## What Changes

- Admit `server/local` as a synchronous trigger surface. An app selects an ordinary plugin occurrence. Its entrypoint selects a local harness. A local caller awaits each reconciliation on the same bound services as interactive callers.
- Start the listener only after every selected host has mounted. Acquire a scoped Effect dequeue of wake signals before the first pass. Open one fresh invocation per pass. Keep the choice of trigger, buffer, retry, caller and reconciliation policy in the app.
- Report subscription liveness separately from first-success readiness. Make source loss and defects visible while sibling listeners continue. Close admission, signal local cancellation immediately, then join native stops in the existing reverse order before releasing providers.
- Qualify type inference, standalone and cohosted selections, explicit exclusion, real lock contention, cancellation, packaging and a runnable installed example.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-runtime-realization` — derive, compile, bind and execute one cold local handler per selected occurrence.
- `runtime-harness-boundary` — own local listening, health evidence, activation, interruption and settlement.

## Impact

The runtime definition, derivation, compiler, process runtime, harnesses, mounting and terminal SDK share this handoff. Use existing Effect and oRPC dependencies. Add no role, scheduler, listener port, persistent queue, cross-process singleton or external deployment. Applications retain authority over work, retries and deployments.
