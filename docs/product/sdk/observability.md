# Trace a service call

## Pass a trace parent to a native invocation

Omit `parentSpan` to continue the active OpenTelemetry span, or to start a
new trace when none is active. An explicit parent takes precedence for
CLI commands and agent tools (`invoke`) and desktop background tasks (`run`).

Supply only `traceId`, `spanId` and an optional Boolean `sampled`. The IDs
must be nonzero strings of 32 and 16 lowercase hexadecimal digits, respectively.
If you omit `sampled`, it defaults to `true`. For an invalid parent, including
one with extra fields, the runtime raises a `TypeError` before the command,
tool or task body runs. It never falls back to the active span in this case.

If you previously passed an OpenTelemetry `SpanContext` directly, project
its IDs and sampling bit so an unsampled parent stays unsampled.

```ts
import { TraceFlags } from "@opentelemetry/api";

await command.invoke(input, {
  parentSpan: {
    traceId: spanContext.traceId,
    spanId: spanContext.spanId,
    sampled: (spanContext.traceFlags & TraceFlags.SAMPLED) !== 0,
  },
});
```

## Choose what the Node provider can export

Telemetry starts disabled. Choose each signal by supplying its OTLP HTTP
destination. One process lease owns the selected pipelines.

- `traces` starts the tracer, context manager, propagation and native oRPC
  instrumentation.
- `logs` starts the application logger and log processor.
- `metrics` starts the meter and periodic reader. Supply
  `metricExportIntervalMilliseconds` with this destination.

Each destination needs a URL, headers and a timeout in milliseconds.
Set the metric interval at least as high as the metric timeout. Omit the
interval when omitting metrics. An enabled provider needs at least one
destination. To disable all three, supply only `enabled: false` and
`processIdentity`.

### Trace one local process

Copy the [local calendar example](local-triggers.md#run-a-service-when-local-state-changes).
Replace its `const { server } = defineProcessCatalog(...)` declaration with
the following block. This profile keeps the calendar providers and adds
one trace destination. Declaring the requirement on the process gives
Habitat access to telemetry without granting it to a service or plugin.

```ts
import { requireResource } from "@habitat-ai/sdk/runtime/resources";
import {
  defineOpenTelemetryNodeRuntimeProvider,
  type OpenTelemetryNodeConfig,
  TelemetryRuntimeResource,
} from "@habitat-ai/sdk/telemetry";

const traceUrl = process.argv[2];
if (!traceUrl) throw new Error("Pass the approved OTLP HTTP trace URL");
const telemetry = {
  enabled: true,
  processIdentity: {
    serviceName: "calendar", processRole: "server", processInstanceId: "local-1",
  },
  traces: { url: traceUrl, headers: {}, timeoutMilliseconds: 1_000 },
  defaultAttributes: {},
  exportedAttributePaths: [],
  exportedNames: ["calendar.read"],
  constructionCleanupTimeoutMilliseconds: 1_000,
} satisfies OpenTelemetryNodeConfig;

const tracedProfile = defineRuntimeProfile({
  id: "traced",
  configSources: [{ kind: "memory" }],
  providers: [
    ...profile.providers,
    providerSelection({
      provider: defineOpenTelemetryNodeRuntimeProvider({
        releaseDeadline: () => ({ deadlineMonotonicMilliseconds: performance.now() + 2_000 }),
      }),
      config: { kind: "runtime.config", key: "telemetry" },
    }),
  ],
});
const { server } = defineProcessCatalog({
  server: {
    id: "server", roles: ["server"], harness: "local",
    resourceRequirements: [
      requireResource({ resource: TelemetryRuntimeResource, reason: "Trace calendar refreshes" }),
    ],
  },
});
```

Use `profile: tracedProfile` in `defineEntrypoint` and
`sources: { appRoot: import.meta.dirname, memory: { telemetry } }` in
`startApp`. To see an authored child of the native oRPC operation, replace
the return statement in `impl.read.effect` with this expression.

```ts
return yield* Effect.sync(() => deps.dates.format(deps.clock.now())).pipe(
  Effect.withSpan("calendar.read")
);
```

Run `bun calendar-local.ts "$TRACE_URL"` with the full HTTP trace URL of
an approved receiver. Both refreshes should produce a `calendar.read`
span under native oRPC spans. Stopping the process samples the release
deadline once for the whole lease. The construction timeout bounds cleanup
if acquisition fails.

A technical log does nothing when logs are omitted. When logs are selected
without traces, the provider omits span and trace IDs even inside an
external span.

Without a Habitat trace destination, a host tracer can still receive runtime
and authored Effect spans. A host that enables native oRPC instrumentation
can also see procedure spans. This applies even with the Habitat provider
disabled. Configure those independent instruments at the host.

### Trace an HTTP call between two processes

For a daemon calling the [internal greeting API](http-services.md#call-a-managed-service-over-internal-http),
keep the router, authorization and `preview` call. Enable [process tracing](#trace-one-local-process)
on both sides. Give them distinct, stable `serviceName` values such as
`studio` and `local-api`, and each running instance its own `processInstanceId`.
The OTLP URL selects the collector. The link selects the API.

**Receiver.** The linked example runs one request, revokes access and
stops. For this integration, keep the receiver running until shutdown.
Export `type Greeting = RouterClient<ReturnType<typeof api.internal>>`
beside `api`, with `RouterClient` from `@orpc/server`. Make that type
available to the daemon through the API's public client module.

**Sender.** This fragment assumes a type-only import of `Greeting` from
that module, an approved receiver URL and a credential valid there.
Declare the telemetry dependency on the client provider and pass the
acquired resource to the native oRPC Fetch link.

```ts
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";
import { createRpcFetch, TelemetryRuntimeResource } from "@habitat-ai/sdk/telemetry";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";

const greeting = defineRuntimeResource<"greeting", Greeting>({
  id: "greeting", title: "Greeting", purpose: "Preview a greeting",
});
const traces = requireResource({ resource: TelemetryRuntimeResource, reason: "Trace previews" });

function greetingProvider(peer: URL, authorization: string) {
  const origin = peer.origin;
  return defineRuntimeProvider({
    id: "greeting.http", title: "Greeting over HTTP", provides: greeting, requires: [traces],
    build({ resources }) {
      const link = new RPCLink({
        origin, url: "/internal", headers: { authorization },
        fetch: createRpcFetch(resources.get(traces), { propagateTo: origin }),
      });
      return providerFx.acquireRelease({
        acquire: providerFx.succeed(createORPCClient<Greeting>(link)),
        release: () => providerFx.succeed(undefined),
      });
    },
  });
}
```

Add `providerSelection({ provider: greetingProvider(approvedApi, authorization) })`
to the daemon’s profile. The calling service uses `resourceDep(greeting)`.
For a changing endpoint, replace the link’s `origin` shorthand with
`origin: () => currentApi().origin`. Keep `propagateTo` fixed. It requires an
exact HTTP(S) origin such as `https://api.example`. A path, wildcard or
explicit `undefined` fails at construction. The adapter checks each resolved
URL before sending and refuses mismatches and redirects.

**Receiver.** Require `TelemetryRuntimeResource` on the API process. Set
`httpTracing: { trustRemoteParent: true }` on `createElysiaHarness` only
for controlled ingress. It applies after admission to all RPC routes on
the listener. The same option on `createWebRpcHarness` covers its RPC traffic.
For a named resource, include its `instance` in `httpTracing`. The listener
cannot mount without the selected resource. A parent can affect sampling
and grants no access.

**Keep traces local.** Use `createRpcFetch(resources.get(traces))` to strip
trace headers and baggage without sending a parent or pinning an origin. Set
`httpTracing: { trustRemoteParent: false }` to start a fresh server trace
on a browser-facing listener. Removing the adapter or `httpTracing` restores
native behavior on that side, which can still propagate. A disabled,
logs-only, degraded or released resource produces no Habitat HTTP spans.
The host's native oRPC instrumentation can still observe the operation.

The daemon traces its own HTTP request. A browser-to-daemon edge
needs separate browser instrumentation and a trusted propagation destination.
Use an approved browser intake. Keep collector credentials on the server.
Trace correlation requires no session replay.

**Verify one unary call.** Include `rpc.client` and `rpc.server` in
`exportedNames` to keep the span names. Add `http.response.status_code` to
`exportedAttributePaths` to see the status code. The adapter replaces earlier trace
headers and baggage with only the CLIENT’s `traceparent` for the approved
peer. Check that the SERVER’s parent ID matches the CLIENT’s span ID.
Follow the SERVER’s descendants to the service.
A declared 403 marks only the client HTTP span as an error. A 500 marks
both. Intentional caller cancellation preserves the abort signal and
native result without a client transport fault. If oRPC constructs a 500
after the caller disconnects, the server span records that response.

At full sampling, a [ClickStack service map](https://clickhouse.com/docs/clickstack/service-maps)
counts one request on the edge
from the sender to the receiver. It counts server errors on that edge,
including a 500 after disconnection. The map uses service names, span kinds
and parent IDs, so the edge works even with the default name filter. Local
service calls stay inside the trace. Keep one HTTP instrument per transport.
Another global Fetch instrument could add a second parent or inject baggage.
These spans stop at the HTTP response. They do not measure stream
consumption, WebSocket messages or work inside an uninstrumented dependency.

### Choose public names and attributes

Starting with 0.16.0, a path alone selects a finite number or a boolean.
A string at that path must also match the configured default for the same
key or an entry in `exportedAttributeValues` for that key. For example, merge
these fields into an enabled Node provider configuration.

```json
{
  "defaultAttributes": { "component": "inventory" },
  "exportedAttributePaths": ["component", "rpc.method", "result", "items.count"],
  "exportedAttributeValues": {
    "rpc.method": ["inventory.lookup"],
    "result": ["found", "missing"]
  },
  "exportedNames": ["inventory", "inventory.lookups", "inventory.checked", "{item}"]
}
```

The list for `result` filters strings only. This configuration drops
`result: "unreviewed"` but still exports `result: false` and
`items.count: -1`. Validate types and ranges in the service before recording
an attribute. For example, record `items.count` only for nonnegative integers,
including zero.

Use literal declarations from reviewed code. Keep request data, exception
text and credentials out of the lists, defaults and process identity.
A selected default is a resource attribute. The provider sends process
identity, including the instance ID, independently of the selected paths.
Choose safe values before starting the process.

- A failed span keeps its numeric status and gets the [OpenTelemetry fallback](https://opentelemetry.io/docs/specs/semconv/registry/attributes/error/)
  `error.type=_OTHER`.
  An exception event keeps its timestamp and `exception.type=unknown`.
  Recording an exception on a recovered span leaves its final status alone.
  The caller still receives its original error.
- Traces keep their IDs, parent links, timing and selected attributes.
  Status messages, exception details, trace state and unapproved text are
  omitted. Generic names such as `runtime.execution`, `call_procedure` and
  `service.operation` survive. Other spans and events use `operation` and
  `event` unless their names are admitted.
- Logs keep severity number and selected fields. With traces they also
  keep active span and trace IDs. Bodies and
  severity text are omitted. A log event name needs admission. Use a small
  set of names and typed attributes for searchable operational signals.
- Include the meter and instrument names in `exportedNames` to retain a
  metric. Include its unit to retain the unit. Unapproved descriptors and
  scope metadata are removed. The provider filters dimensions before
  aggregation, so measurements that differ only by a removed dimension
  contribute to the same series.

The policy covers provider-owned OTLP output. Application output and other
diagnostic subscribers need their own review. A successful export callback
counts items presented to the exporter. A collector can still report partial
rejection. Verify storage and query results separately.

Before upgrading the CLI and SDK together, inventory the names, dimensions
and literal values each consumer needs. Verify a synthetic success and
failure at a private receiver. To roll back, disable export first, restore
the previous matched pair and configuration, and keep export disabled.
Earlier versions can transmit raw errors even with an empty path list.
