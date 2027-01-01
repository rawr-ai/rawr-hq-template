## Why

Two Habitat processes can share a trace while their HTTP dependency is invisible. Even a correct client-to-server pair can leave the operation outside its server span if oRPC accepts the remote parent again.

## What Changes

- Let an app select HTTP tracing on a native oRPC Fetch link and an Elysia listener. Set the destination allowed to receive a trace parent separately from the listener's trust decision.
- Use the existing process telemetry provider to measure one request at each end. Keep the original request, typed results, aborts and service calls intact.
- Check the trace exported by two installed processes against the actual transport. Qualify the stored map independently of routine repository checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` covers parent choice, HTTP dispatch and the results an author can observe.
- `app-runtime-realization` covers the lifetime and authority of the selected transport instrumentation.

## Impact

The SDK, OpenTelemetry Node provider, Elysia companion and HTTP adapter change. Existing native links and listeners with no selection retain their behavior. No new runtime dependency, service registry, deployment step or collector setting is required.
