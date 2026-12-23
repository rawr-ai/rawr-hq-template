## Why

A process that wants traces must supply log and metric URLs and start a periodic reader. Instance Manager reproduced the restriction in TypeScript, the provider decoder and a bundled application. Dummy destinations still acquire global owners and attempt work.

## What Changes

- Select each pipeline by supplying its existing OTLP destination. Keep the disabled and complete configurations. Require the interval exactly when metrics are selected.
- Limit acquisition, registration, accounting, flush and release to the selected pipelines. Let tracing own the context manager, propagation and oRPC instrumentation.
- Make technical log emission inert without logs. Omit trace IDs from log export without traces. Prove the behavior with native clients, foreign providers and synthetic loopback traffic.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-runtime-realization` defines the selected provider's signal lifetime.
- `runtime-harness-boundary` qualifies oRPC instrumentation and command correlation by trace selection.

## Impact

The OpenTelemetry Node provider, the SDK declarations and its examples change. The neutral resource, the process roles, service declarations and the app's choice of event and collector stay intact. Native instrumentation installed separately by an app remains under that app's control. No collector is deployed.
