## Why

A browser can pass verification and still fail to upgrade. Acquiring a
lease in the verifier would consume capacity for a connection that never
opened. Waiting until the next procedure runs leaves an idle peer active.
Even a check at procedure return misses withdrawal during reply encoding.

## What Changes

- Allow a public API plugin to declare `webSocket.open`. The process runs
  its scoped Effect once on native open. Calls on that peer share its
  result as `context.connection`.
- Give the application a synchronous way to withdraw that peer. From
  that point the host rejects new calls and suppresses unsent replies.
  Withdrawal cannot recall bytes the native queue has accepted.
- Count early calls against the existing limit and keep cancellation
  available. Join connection cleanup during the existing host drain.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` gains a lifetime per opened WebSocket.

## Impact

HAB-217 extends the public socket declaration, its selected runtime
payload, the Elysia host and the SDK example. Applications that omit
`open` keep their existing socket behavior. Services retain ownership of
authorization and recovery. The browser protocol stays unchanged.
