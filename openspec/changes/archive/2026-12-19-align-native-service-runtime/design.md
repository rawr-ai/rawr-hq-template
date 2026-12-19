## Context

The SDK imports the official Effect extension for its side effect on the oRPC implementer prototype. An older generated service can resolve a different prototype. A packed application combining beta.51 with an SDK on beta.54 produced TS2339 and a missing method on first use. Both aligned installations passed the same client call.

## Goals / Non-Goals

- Keep native cancellation, errors, correlation, routing and shutdown observable through the published interfaces.
- Keep the existing SDK facade and separate provider ownership. Avoid a second matcher, bridge or telemetry runner.
- Leave service policy and consumer dependency choices with the application owner.

## Decisions

Use Effect and its adapters at 4.1.7, oRPC beta.54 and OpenTelemetry SDK 2.12.1 with instrumentation and exporters 0.223.2. Inngest 4.28 requires instrumentation below 0.300 and trace-base below 3. The next oRPC bridge requires instrumentation 0.302 or newer, and the next Effect telemetry adapter requires the 3.x SDK. Retest together when those ranges overlap.

Select Elysia 1.4.32. oRPC beta.54 uses `@openapi-spec/router` for native matching. Remove the independent rou3 dependency because it interprets hyphens and literal suffixes differently. Derive a possible shared request path from each pair of cross-surface templates and require both native matchers to claim it before refusing ownership. Never call a procedure during this check. Verify disjoint and conflicting owners, raw mount prefixes, encoded segments, literal RPC names, and a multi-segment parameter with a required suffix. Check that dispatch and the OpenAPI document preserve the original parameter names.

Preserve native TypeBox conversion on detached input and assert the closed provider schema before any unknown key can be dropped. TypeBox 1.4.9 escapes slashes, but a numeric key and array index can still produce the same issue path. Keep message-only issues. Delegate export and flush to the native providers while retaining diagnostics for callbacks that the batch processor absorbs.

## Risks / Trade-offs

Fresh installs alone can hide multiple server instances. Test real module paths from the host and implementation owner, then execute a typed operation. The installed preset does not own an existing service manifest, so an automatic workspace rewrite would risk changing custom dependencies.

## Migration Plan

For an existing application, upgrade the CLI and SDK together, align participating service manifests and any existing direct native pins, then install using Bun. Verify the lockfile, host resolution, generated source integrity and service checks. Retain the previous complete set for rollback. New service manifests should already be aligned.
