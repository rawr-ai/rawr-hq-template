## Context

The selected process acquires one telemetry resource. The Node provider currently interprets enabled as permission to construct and register every signal. The SDK already distinguishes the provider from native framework instrumentation and product observations. Keep that distinction.

## Goals / Non-Goals

- Preserve the app-selected lifecycle, closed decoding, export allowlists and correlation for selected traces.
- Let an author select any nonempty set of destinations with no new flags or registration calls.
- Exclude backend acceptance, delivery receipts, runtime-wide suppression of independent instrumentation, new service dependencies and per-signal package splitting.

## Decisions

### Use the existing fields as the selection

`enabled: false` remains inert. In enabled mode a destination selects its pipeline. Metrics also require a periodic interval at least as long as their timeout. Keep both fields together in the metrics branch. Forbid both elsewhere. A trace branch and a log-only branch cover the remaining cases.

A second signal list could disagree with the supplied destinations. Moving the interval inside metrics forced complete callers to change and allowed a stale top-level interval through structural assignment in the type experiment. Keep the flat shape and test variables as well as object literals.

### Give each acquired signal one release path

Build only the selected native exporters, processors and providers. Enroll only owned work in the existing flush and shutdown order. Roll back to the last acquired component on failure. Keep the existing process claim and shared deadline. An unavailable selected owner degrades the lease. A foreign owner of an omitted signal stays independent.

Traces need context, propagation and oRPC. The native instrument base can consult a meter or logger while initializing. A lookup does not authorize a write, registration or periodic reader. Do not construct a dummy native provider to intercept it.

### Keep foreign context out of provider-owned output

Bind the resource logger directly to the selected provider. When logs are omitted, return without reading the message. With logs alone pass empty context and omit trace correlation from the outgoing record, including records an application creates with the native logger API. With both signals preserve correlation. The application may still operate its own native instrumentation. Omission does not reconfigure that instrumentation.

## Risks / trade-offs

- An invalid configuration can prevent startup while a native conflict can degrade an otherwise valid lease. Assert both outcomes. A successful command alone is insufficient evidence.
- A disabled receiver can hide missing instrumentation. Run an active service and positive controls for each receiver and each foreign owner. Compare bytes, callbacks and registration before and after release.
- Callback acceptance and a successful backend write answer different questions. Verify the local wire and keep downstream delivery work separate.
