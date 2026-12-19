## Context

The SDK imports the official Effect extension for its side effect on the oRPC implementer prototype. An older generated service can resolve a different prototype. A packed application combining beta.51 with an SDK on beta.54 produced TS2339 and a missing method on first use. Both aligned installations passed the same client call.

## Goals / Non-Goals

- Keep native cancellation, errors, correlation, routing and shutdown observable through the published interfaces.
- Keep the existing SDK facade and separate provider ownership. Avoid a second matcher, bridge or telemetry runner.
- Leave service policy and consumer dependency choices with the application owner.

## Decisions

Use Effect and its adapters at 4.1.7, oRPC beta.54 and OpenTelemetry SDK 2.12.1 with instrumentation and exporters 0.223.2. Inngest 4.28 requires instrumentation below 0.300 and trace-base below 3. The next oRPC bridge requires instrumentation 0.302 or newer, and the next Effect telemetry adapter requires the 3.x SDK. Retest together when those ranges overlap.

Select Elysia 1.4.32 and the same rou3 1.0.0 as the native matcher. A route containing a multi-segment parameter followed by a literal must still match that literal. Exercise the actual handler, a disjoint owner and a conflicting owner.

Preserve native TypeBox conversion on detached input and assert the closed provider schema before any unknown key can be dropped. TypeBox 1.4.9 escapes slashes, but a numeric key and array index can still produce the same issue path. Keep message-only issues. Delegate export and flush to the native providers while retaining diagnostics for callbacks that the batch processor absorbs.

## Risks / Trade-offs

Fresh installs alone can hide multiple server instances. Test real module paths from the host and implementation owner, then execute a typed operation. The installed preset does not own an existing service manifest, so an automatic workspace rewrite would risk changing custom dependencies.

## Migration Plan

For an existing application, upgrade the CLI and SDK together, align participating service manifests and any existing direct native pins, then install using Bun. Verify the lockfile, host resolution, generated source integrity and service checks. Retain the previous complete set for rollback. New service manifests should already be aligned.
