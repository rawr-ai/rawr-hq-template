## Why

A service that loads an older oRPC server beside an upgraded SDK can lose its native `.effect()` method. The server, SDK facade and runtime dependencies must work together in an installed application.

## What Changes

- Align the SDK, CLI, service generator, runtime adapters and native dependencies on one tested set.
- Upgrade the Elysia peer and preserve ownership of native routes whose multi-segment parameter precedes a literal suffix.
- Adopt the native telemetry exporter and processor APIs while retaining the caller's flush deadline, failure accounting and closed configuration.
- Document an explicit upgrade for existing service owners and verify both the generated project and a clean install.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` — qualify the optional Elysia peer, native path matching and the shared oRPC Effect extension on the new versions.

## Impact

Applications using the optional server peer must align it with the SDK. Generated projects keep their source files and policy selections. This change does not update a downstream checkout, install a global executable or change a deployment.
