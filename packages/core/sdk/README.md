# `@habitat-ai/sdk`

`@habitat-ai/sdk` is Habitat's public local runtime. It composes the private
Habitat service, provider-neutral resources, concrete Node providers, and the
TypeBox Standard Schema bridge into one conventional npm product.
Use Node.js `^26.15.1` with this SDK.

Check `blueprintVersion` in your service’s `habitat.toml`. For `service@8` through `service@11`,
[choose how callers reach the service](#choose-who-calls-the-service).
The `README.md` and `skill.md` directly in `dist/blueprints/service/` describe
`service@1`. [Migrate older services with their callers](#migrate-a-service-and-its-consumers-to-version-11).

For a comparison of the plugin kinds, see
[where a plugin gets its caller](https://github.com/rawr-ai/rawr-hq-template/blob/main/docs/system/plugin-invocation.md).

## Public interface

The package root is intentionally empty. Import the subpath that owns the
operation: `@habitat-ai/sdk/service` for service declarations, and
`@habitat-ai/sdk/app` for app definitions and the live `startApp` entrypoint.

The isolated `@habitat-ai/sdk/service/schema` entry exposes:

- `standard(schema)` adapts a TypeBox 1.4.9 schema to Standard Schema and
  Standard JSON Schema.
- `TypeBoxStandardSchema` is the inferred adapter result type.

The isolated `@habitat-ai/sdk/service` entry exposes the host-neutral service
authoring substrate: procedure metadata, analytics and observability middleware,
service definitions and dependency declarations, and the `AnalyticsClient` and
`Logger` capability contracts they require. Its type-only
`ServiceBoundaryContext` carries exactly the readonly `deps`, `scope`, `config`,
`invocation`, and `provided` lanes. `ServiceModuleContextProjection<T>`
preserves an exact service-internal projection only when none of those five
reserved lane names is present. For a generated service, use the
[context declaration for its selected policy](#customize-a-generated-service).
Neither type constructs a context, binds a service, or defines an execution
contract. This entry exposes no workflow, database, feedback, or concrete
adapter mechanics.

For a CLI topic, pass the service uses and command list directly to
`defineCliTopicPlugin` from `@habitat-ai/sdk/plugins/cli`. Select the
result in `defineApp`. Keep a fixed topic when only deployment values change.
[Let the app choose a service key](#choose-a-service-configuration-key-in-the-app)
when it needs to change which configuration the service reads.

Use `createOclifCommand` and `OclifCommandContext` from
`@habitat-ai/sdk/plugins/cli/oclif` to type each command against its own
arguments and flags. `ServiceClients<typeof services>` from
`@habitat-ai/sdk/service` maps each declared alias to its client. Keep
the keys inferred. If you use a dynamic key, check the client exists first.
Install the same SDK release in the topic and the app that consumes it.

When output depends on a flag, use the third argument of
`present(value, cli, { args, flags })`. The host passes the same parsed input
to the command and its presenter, so the command can return the same value
for every output format.

Choose how each command handles `--json`.

- Leave it undeclared to let the standard parser reject it before startup.
- Set [`enableJsonFlag: true`](https://oclif.io/docs/json/) for native Oclif output.
  Return an object such as `{ date }` from the effect. Oclif parses returned
  strings as JSON. Use `cli.log` for human output.
  Oclif silences it in JSON mode and renders the result or error itself.
  Before writing directly to stdout, check `cli.jsonEnabled()` so the CLI's
  scoped `CONTENT_TYPE=json` setting works too.
- For a custom format, declare `flags: { json: Flags.boolean() }` from
  `@oclif/core` and branch on `flags.json` in `present`. Leave native JSON
  output off so only your presenter writes the result.

Programmatic callers using `host.run` receive the value or the original
error without terminal presentation.

The isolated `@habitat-ai/sdk/plugins/server` entry exposes the public and
trusted-internal server plugin builders, their native oRPC implementers
and `useService(...)`. An internal plugin can
[share a listener with a built web app](#serve-a-built-web-app-and-internal-rpc-on-one-port).
A public API can also
[accept browser WebSocket calls](#call-a-service-over-a-browser-websocket).
Import `defineServerMcpPlugin`, `useService` and
`mcpHttpCaller` from `@habitat-ai/sdk/plugins/server/mcp`. Pair that
entry with `@habitat-ai/sdk/runtime/harnesses/mcp` to
[serve a service over MCP](#serve-a-service-over-mcp).
Native `.handler(...)` remains the
synchronous and Promise terminal, while Effect-backed operations use the
official implementation-owned Effect-oRPC `.effect(...)` extension.
`@habitat-ai/sdk/plugins/server/effect` installs that official extension once
for the service implementation owner; it exports no Habitat runner or helper.

Use `defineServerLocalPlugin` from `@habitat-ai/sdk/plugins/server/local`
with `createLocalHarness` from `@habitat-ai/sdk/runtime/harnesses/local` to
[run a service when local state changes](#run-a-service-when-local-state-changes).
A local-only app can build and run without Inngest. Install the matching
`inngest` peer if you use the native Inngest harness or its client types.

The isolated `@habitat-ai/sdk/plugins/async` entry exposes cold workflow,
schedule, and consumer plugin builders and declarations plus `useService(...)`.
`@habitat-ai/sdk/plugins/async/effect` exposes the cold async-step Effect
descriptor and the invocation-owned `stepEffect` bridge. These entries do not load Inngest or
construct native functions, clients, registration bundles, loaders, adapters,
harnesses, or dispatchers; those mechanics remain with later runtime owners.

The isolated `@habitat-ai/sdk/plugins/web` entry exposes the cold web app
projection builder and route projection contracts. Route-module loaders remain
lazy definition data and do not enter serializable projection facts. This entry
does not select a browser runtime or expose a router vendor, DOM mount protocol,
adapter, build executor, app composition, or native harness lifecycle. The
separate `@habitat-ai/sdk/plugins/web/effect` subpath declares request-time Effect bodies.

The app declarations, Effect, execution, and definition-owned `runtime/*` entries expose the
cold runtime-definition authoring contract. They declare app composition,
finite process catalogs, immutable launch identity, profiles, lazy Effects,
executable descriptors, resources, providers, observation records, and
runtime-carried schemas without starting a process or acquiring a resource.
`@habitat-ai/sdk/runtime/profiles` alone exposes cold provider selection.
`@habitat-ai/sdk/runtime/providers` exposes only `defineRuntimeProvider` plus
`ProviderBuildContext`, `RuntimeProvider`, `RuntimeProviderHealthDescriptor`,
and `RuntimeResourceMap`. `@habitat-ai/sdk/runtime/providers/effect` exposes
only `providerFx` plus `ProviderAcquire`, `ProviderEffectPlan`, `ProviderFx`,
`ProviderFxFacade`, and `ProviderRelease`. Both faces are cold and expose no
private witness/accessor, raw Effect/runtime primitive, runner, or alternate
plan constructor.

The isolated `@habitat-ai/sdk/runtime/derivation` entry is the sole public
derivation face. Its runtime surface is exactly `deriveRuntimeArtifacts`,
`PortableRuntimePlanArtifactSchema`, and
`decodePortableRuntimePlanArtifact`. Its twenty-six type-only exports describe
the input, normalized facts, derived plans and tables, portable artifact, and
findings. The facade directly projects the private owner and exposes no second
implementation or public derivation error API.

Compiler and bootgraph blueprints are inert policy assets, not public
JavaScript entries. The app terminal bundles the private runtime it needs
to start the selected process; neither compiler nor bootgraph is a public API.

The `@habitat-ai/sdk/telemetry` entry exposes the provider-neutral telemetry
contract, OpenTelemetry Node configuration and [`createRpcFetch` for native
oRPC links](#trace-an-http-call-between-two-processes). Habitat provisions
the selected provider once per process. It keeps acquisition, the lease,
exporter construction and instrumentation setup private.

The package also exports `habitat-pack.json`, files below `blueprints/*`, and
ordinary `package.json` metadata. The blueprint files are copied during the
build directly from the repository's canonical `.habitat/blueprints` tree;
there is no second tracked authority tree in this package.

## Share a calculation across hosts

A map preview and an offline game can import the same terrain recipe.
The package owns the rules and defaults. Each host supplies its inputs,
builds the entry it uses and checks the result. Keep an algorithm private
to a service when it only implements that service's operation. A preview
cannot authorize a write. The service checks current permissions.

Use [`package@3`](dist/blueprints/package/versions/3/skill.md) for both
helpers and calculations under `packages/*`. In `habitat.toml`, set
`blueprint = "package"` and `blueprintVersion = 3`. Keep the same exports
and proof selections when upgrading. You may place a regular `README.md`
beside `package.json`. From that directory, run
`bun pm pack --destination "$(mktemp -d)"` and inspect the README in the
printed archive. Keeping the archive outside the package leaves its root clean.

If the workspace tracks reviewed policy, preview the selection with
`bunx nx generate @habitat-ai/cli:review-policy --dry-run`. Review the
changes, repeat without `--dry-run` and run `bun run check`.

Declare public entries in `package.json` through `exports`. For an
instance named `terrain`, run
`bunx habitat check --instance terrain` to check the shell. Verify the
actual import in each target host.

## Allow quiet work on one web request

A handler can ask the Bun web host for more idle time after checking the caller
and method. Set the duration in application policy. Never take it from a request
header or query string.

```ts
import { defineWebEffect } from "@habitat-ai/sdk/plugins/web/effect";
import { Effect } from "effect";

export function detailRoute(
  admit: (request: Request) => Promise<boolean>,
  readDetail: (signal: AbortSignal) => Promise<string>
) {
  return defineWebEffect({
    *effect({ input, context }) {
      if (!(yield* Effect.promise(() => admit(input)))) {
        return new Response(null, { status: 403 });
      }
      if (input.method !== "GET" && input.method !== "HEAD") {
        return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
      }
      if (!context.trySetIdleTimeoutSeconds(70)) {
        return new Response(null, { status: 503 });
      }
      const detail = yield* Effect.promise((signal) => readDetail(signal));
      return new Response(input.method === "HEAD" ? null : detail);
    },
  });
}
```

The setter accepts whole seconds from 1 through 255. It replaces the idle
allowance for this request. A true result confirms that the host applied the
setting. Pass the signal from `Effect.promise` to the read so that both
client cancellation and an earlier application deadline can stop the work.
Invalid values, unsupported hosts, native failures and expired calls return
false. The example returns 503 before starting the read. A handler with a
cached result could serve that immediately instead.

The setter expires on abort or when the handler settles. A streaming body
keeps the applied allowance, but cannot use a saved setter to change it.
When constructing a test context by hand, supply
`trySetIdleTimeoutSeconds: () => false` to model a declining host.

A custom web host can call `route.handle(request)` to decline. Only a host
that can isolate HTTP/1.1 requests should supply the second argument. For
example, inside an HTTP/1.1-only Bun route, use the original native request.

```ts
return route.handle(request, (seconds) => {
  server.timeout(request, seconds);
  return true;
});
```

Direct mounting of `route.handle` also declines. On mixed or multiplexed
listeners omit the binding. [Bun shares HTTP/2 idle settings across streams](https://bun.com/docs/runtime/http/server#servertimeoutrequest-seconds).

## Check a plugin package

If your plugin has its own Bun package and no more specific blueprint,
select version 2 of `plugin` in the project's `habitat.toml`. For example,
the `board` plugin can use the following manifest.

```toml
schemaVersion = 1
id = "board"
ownerProject = "@example/board"
blueprint = "plugin"
blueprintVersion = 2

[roots]
project = "plugins/web/app/board"

[selections]
```

Use the Nx project name for `ownerProject`. Keep `package.json`,
`project.json`, `src/` and `tsconfig.json` beside the manifest. Only
`AGENTS.md` is optional. Run `bunx habitat check --instance board` to
verify the layout. Bun resolves the package through the repository's
workspaces. The app still selects which plugins run.

Version 1 still excludes `package.json`.

For a CLI topic, select
[`plugin-cli-topic@3`](dist/blueprints/plugin-cli-topic/versions/3/skill.md).
You can move a command under `src/commands/calendar/events/` without
changing its ID. Update the imports and keep the descriptor in the topic's
`commands` array. If the workspace records reviewed rules, preview the
change with `bunx nx generate @habitat-ai/cli:review-policy --dry-run`.
Inspect the selection, repeat without `--dry-run` and run `bun run check`.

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

Copy the [local calendar example](#run-a-service-when-local-state-changes).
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

For a daemon calling the [internal greeting API](#call-a-managed-service-over-internal-http),
keep the router, authorization and `preview` call. Enable [process tracing](#trace-one-local-process)
on both sides. Give them distinct, stable `serviceName` values such as
`studio` and `local-api`, and each running instance its own `processInstanceId`.
The OTLP URL selects the collector. The link selects the API.

**Sender.** Import the greeting example’s `api` as a type in the daemon.
Declare the telemetry dependency on the client provider and pass the
acquired resource to the native oRPC Fetch link.

```ts
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource, requireResource } from "@habitat-ai/sdk/runtime/resources";
import { createRpcFetch, TelemetryRuntimeResource } from "@habitat-ai/sdk/telemetry";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";

type Greeting = RouterClient<ReturnType<typeof api.internal>>;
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

## Customize a generated service

Start in an initialized Habitat workspace whose root `package.json` includes
`services/*` in `workspaces`. Generate a service with a `greeting` module.

```sh
bunx nx generate @habitat-ai/cli:service --name=@fixture/greeting-service \
  --directory=services/greeting --module=greeting --operation=greet
```

Replace `services/greeting/src/service/base.ts` with this file. It gives
the greeting module a single capability and leaves the other four fields empty.

```ts
type Empty = Readonly<Record<PropertyKey, never>>;
type Deps = { readonly greeting: { readonly record: () => void } };

export type Context = {
  readonly deps: Deps;
  readonly scope: Empty;
  readonly config: Empty;
  readonly invocation: Empty;
  readonly provided: Empty;
};
```

Supply `deps.greeting.record` when you call `createClient`. The generated
`module.ts` exposes `context.deps.greeting` to handlers as `context.greeting`.
In `services/greeting/src/service/modules/greeting/router/greet.ts`, replace
`void context.greeting;` with `context.greeting.record();`. Keep `return {};`
to satisfy the contract.

The generator selects `service@11` in `services/greeting/habitat.toml`.
Keep the five fields in the exported type literal in the order shown. You can
omit `readonly` on all five. Add `base` when you introduce root middleware.

In `module.ts`, project only what the operation needs, for example
`next({ context: { greeting: context.deps.greeting } })`. Spreading the whole
`context` into that object fails the check. In a router leaf, use
`context.greeting` in both `.handler` and `.effect`. Versions 8–11 flag direct reads
like `context["deps"]` and destructuring like `({ context: { deps } })` for
all five raw fields. Native oRPC still merges context at runtime. The rule
checks syntax and cannot trace aliases, dynamic keys or helper calls.

Versions 7–11 also allow stores without SQL migrations.
Add a named store such as `src/service/db/stores/ledger.ts`.
The following paths are relative to `src/service/`.

1. In `base.ts`, import `{ os }` from `@orpc/server` and add
   `export const base = os.$context<Context>();` after the type. Declare
   `ledger` as optional in `Context.provided`. The caller supplies the initial context.
2. In `middleware/stores.ts`, export `const middleware = base.middleware(…)`.
   Pass `{ ...context.provided, ledger }` as `provided` to the next step.
3. In `impl.ts`, import `middleware` as `stores` and change the service export
   to `export const service = impl.use(stores);`.
4. In the module's existing `.use(…)` callback, project
   `ledger: context.provided.ledger`. Handlers can now use `context.ledger`.

For persistent storage, declare the required capability with `resourceDep` and
select its provider in the app profile. The provider manages the connection.
The service authorizes the operation, includes changing preconditions in the
native write and checks its outcome before retrying.

Add `db/schema/` for a storage mapping when needed. In version 11, the service
owner supplies SQL migrations when the service changes its database schema.
Put only `.sql` files in `db/migrations/`. Omit that directory for stores
that need no SQL migrations.

```sh
bunx nx run @fixture/greeting-service:typecheck
./node_modules/.bin/habitat check --owner @fixture/greeting-service --json
bunx nx run @fixture/greeting-service:build
```

Check that the selected structure and context rules were evaluated and passed.
For version 11, look for `service_v11_structure` and `service_v11_context_funnel`.
TypeScript checks the field types. The context rule requires the literal above
even when a `ServiceBoundaryContext<…>` alias has the same field types.

Build after editing the service. A standalone caller that declares
`"@fixture/greeting-service": "workspace:*"` imports `createClient` from
`@fixture/greeting-service/client`. That export reads the compiled code and
declarations in `dist/`.

### Choose who calls the service

From `service@8`, each transport declares its own contract and calls the
service through its only package entry, `./client`. In `src/client.ts`, use
the private router from `./service/router.js`. Import `Contract` as a type
when deriving `Client`. The aggregate, its procedures, schemas and module
DTOs stay private.

- For direct Promise callers, keep the generated `createClient`. The caller
  supplies ready dependencies, scope and configuration.
- For managed callers, select the completed router after its last guard.
  Export `const greetingService = sealService(definition, { view: router })`
  when the grant includes every operation, including future additions.
  A CLI topic selects `useService(greetingService)` and calls the injected
  client through `withInvocation`. For HTTP, [bind the verified caller in
  middleware](#call-a-managed-service-over-internal-http). A managed-only
  service can omit `createClient`.
- If composition supplies a dependency, a named function such as
  `makeReader(source)` can declare a local `const definition = defineService(…)`
  and return `sealService(definition, { view: router, project: … })` directly.
  Expose the handle type as `type Reader = ReturnType<typeof makeReader>`.
  Consumers pass the returned handle to `useService` or `serviceDep`.
- For both audiences, keep both exports. Direct callers own their client
  lifetimes. Habitat builds the managed client from the selected view and
  forwards native options, including shutdown interceptors.

For a complete client with both exports, run
`bunx nx generate @habitat-ai/cli:example --no-interactive` in a fresh
Habitat workspace and open `services/greeting/src/client.ts`. The example
selects version 11 and exercises both paths. Use the full router when all
callers need every operation. For a narrower client, [select its operations
in the service](#give-managed-callers-different-operations).

Keep the five fields in `base.ts`. In a generated service with managed
callers, use this shape in `src/service/impl.ts`. Include the first import
when using `.effect`.

```ts
import "@habitat-ai/sdk/plugins/server/effect";
import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import { implement } from "@orpc/server";
import type { Context as Base } from "./base.js";
import { contract } from "./contract.js";

type Context = Base & { readonly "effect/context": EffectContext<never> };
export const impl = implement(contract).$context<Context>();
export const service = impl;
```

The runtime supplies `"effect/context"` on managed calls. Direct callers of
this implementation supply their own native Effect context alongside the
five fields.

The default mapping uses ready dependencies. For scope, config and
invocation, Habitat supplies an empty record when the schema is absent.
When you declare a schema, the router receives the validated value,
including `undefined` if the schema accepts it. Each call gets fresh `provided`.
Use these optional fields on the seal only when you need them.

- `project` runs synchronously once per ready binding. Return the fields
  the router requires. For [a host-supplied port](#name-a-capability-the-host-supplies),
  a router that needs only `deps` can use
  `project: () => ({ deps: { controller: projectController(), records } })`.
  Pass through `scope` and `config` when needed. An explicit `undefined`
  stays `undefined` when the router accepts it. Providers own acquisition
  and cleanup.
- `captureInvocation: value => ({ ...value })` runs synchronously once per
  `withInvocation`, after validation. Copy only caller data that must stay
  fixed. Preserve live peers and callbacks by identity. A shallow copy still
  shares nested objects. Without this hook the service receives the validated
  value itself.

Keep `project` free of side effects. Another binding can still fail.
When several clients share a writer, each binding runs its own projection.
Use the writer's ready resource identity to reuse a service-owned scope
and check that its other dependencies match. Start subscriptions or attach
callbacks only after assembly succeeds. Let the responsible provider or
plugin release them on shutdown.

### Preview a new operation and its callers

Open `services/greeting/src/client.ts` in [generated Greeting](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/apps/habitat/README.md#run-a-first-command).
Both `greetingService` and `createClient` use the full router. **Both gain
the next operation without an edit to `client.ts`.** Follow the handle to
`plugins/cli/topics/greeting/src/services.ts`. The topic gains the method
through `clients.greetings.withInvocation({})`. Its `hello` command still
calls only `greet`.

#### Predict the files

Suppose a `service@11` document service has `docs.read` and `docs.save`.
Compare their contracts and handlers with the context projected by
`module.ts`.

* Another caller needs to save. Reuse `save` and change only the
  [caller selection](#give-managed-callers-different-operations) if needed.
  A sibling service can use `serviceDep` without copying the module.
* Archiving a draft is a distinct action on the same documents. Reuse the
  actor and store. Keep confirmation and revision checks specific to
  `archiveDraft`. [Share a check after validation](#share-a-check-after-input-validation)
  only where it applies.
* Consider a separate module when the responsibility, context, authority
  or lifetime differs. Instance identity can stand alone even with one
  procedure.

For `archiveDraft`, plan four files under `src/service/modules/docs/`.

| Add | Import and include `archiveDraft` in |
| --- | --- |
| `contract/archive-draft.ts` declares input, result and failures | `contract/index.ts` |
| `router/archive-draft.ts` implements `module.archiveDraft` | `router.ts` |

Use lowercase words separated by hyphens for the router filename. Give the
contract file the same name and use `.js` in both imports. Reuse `module.ts`
when it already supplies everything the handler needs.

#### Predict who gains a call

Read each `sealService` in `src/client.ts`, including private ones. Trace
handles and factory results through `useService` and `serviceDep`. Suppose only the editor should gain
`archiveDraft`. Write down what the four files alone would change.

| Current client | Gains `archiveDraft`? | Decision |
| --- | --- | --- |
| Reader selects `read` | No | Leave it alone |
| Editor selects `read` and `save` | No | Add `archiveDraft: router.docs.archiveDraft` under `view.docs` in `src/client.ts` |
| Another handle uses `view: router` | Yes | List its previous leaves explicitly to preserve its access |

Keep a full view when all its callers should gain every new operation.
If only one caller of a shared handle should gain this one, give it a
separate handle with its prior calls and the new one. Preserve every
existing path for the others.

For a full handle with unknown consumers, record “gains `archiveDraft`,
callers unknown.” Resolve that exposure before shipping. Check direct
clients and transport routes separately. A TypeScript `Pick` can hide
a method that still runs.

#### Check the prediction

Compare `git status --short -uall` and `git diff HEAD` with your list.
Rebuild the service before checking callers against its public `./client`
export. Substitute your project names for Greeting’s.

```sh
bunx nx run @example/greeting-service:build
bunx --no-install habitat check --owner @example/greeting-service --json
bunx nx run @example/greeting-topic:typecheck
```

In `applications`, find `ruleId` equal to `service_v11_client_lineage`.
Check for `disposition.kind` of `evaluated` and `status` of `pass`.
That rule checks which procedure a path selects. You decide who gets it.

Use the [bound client test](#give-managed-callers-different-operations).
The reader can still read. An archive call with valid input must fail
typechecking on the reader and never enter the handler at runtime. When
the editor calls, the service checks permission and confirmation, then
compares the revision at the write. An approved call on a current revision
writes once. A stale one writes nothing.

### Give managed callers different operations

Use this `service@11` pattern when callers need different operations or
resources from one service. If both need every operation and the same
resources, keep the [single managed service](#choose-who-calls-the-service).

Suppose `greeting` implements `greet`, `preview` and `inspect`. The greeter
needs a dictionary. The previewer needs templates. Only the direct client
can inspect. Keep one private contract and implementation. In
`src/client.ts`, select each procedure by its original module and name.
An eager oRPC router can serve as the contract, so each selection also
constructs its native client.

The example imports the same resource descriptors as the providers.
Its `Context` accepts the dependencies for either managed caller and an
invocation with a string `actor`. The direct caller supplies the resources
for its full client.

```ts
import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";
import { defineService, resourceDep, sealService } from "@habitat-ai/sdk/service";
import { dictionary, templates } from "@fixture/greeting-resources/contract";
import type { RouterContractClient } from "@orpc/contract";
import { createRouterClient } from "@orpc/server";
import { Context as NativeContext } from "effect";
import { Type } from "typebox";
import type { Context } from "./service/base.js";
import type { Contract } from "./service/contract.js";
import { router } from "./service/router.js";

export type Client = RouterContractClient<Contract>;
export type CreateClientOptions = Pick<Context, "deps" | "scope" | "config">;

export function createClient({ deps, scope, config }: CreateClientOptions): Client {
  return createRouterClient(router, {
    context: {
      deps,
      scope,
      config,
      invocation: { actor: "direct" },
      provided: {},
      "effect/context": NativeContext.empty(),
    },
  });
}

const invocation = RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() }));
const greetDef = defineService({
  id: "greeting.greet",
  deps: { dictionary: resourceDep(dictionary) },
  invocation,
});
const previewDef = defineService({
  id: "greeting.preview",
  deps: { templates: resourceDep(templates) },
  invocation,
});

export const greeter = sealService(greetDef, {
  view: { greeting: { greet: router.greeting.greet } },
});

export const previewer = sealService(previewDef, {
  view: { greeting: { preview: router.greeting.preview } },
});
```

A plugin selects `useService(previewer)`. A sibling service declares
`serviceDep(previewer)`. With the binding named `preview`, call
`clients.preview.withInvocation({ invocation: { actor } })` and use
`.greeting.preview` on the result. Bind fresh invocation data for each
call. Derive the actor from the authenticated caller. An actor string
alone proves no identity. The service must authorize each operation
against current state. [Run the internal HTTP example](#call-a-managed-service-over-internal-http)
to see what happens when the caller loses access.

Pass the router or write the selection inline on every `sealService` call.
This includes a private dependency passed to `serviceDep` and a service
returned by a factory. Keep the original module and operation names,
even when two procedures have identical signatures. Select individual
leaves so adding a sibling cannot expand the grant. A lineage finding on
`preview: router.greeting.inspect` points to a mismatched path. For a
file-level finding, check for aliases, spreads, a whole module, a second
constructor or an extra public export.

Test the injected client inside a [local trigger](#run-a-service-when-local-state-changes)
with `Effect.gen`. Import `Effect` and `Exit` from `effect` and `assert` from
`node:assert/strict`. Record every entry to the private `inspect` handler in
`inspectCalls`, even when it denies access. Use valid inputs for both methods.

```ts
const greeting = clients.preview.withInvocation({ invocation: { actor } }).greeting;
yield* greeting.preview("before");
const before = inspectCalls.length;
const omitted = yield* Effect.exit(Effect.suspend((): Effect.Effect<unknown, unknown> => {
  // @ts-expect-error The managed view must exclude inspect.
  return greeting.inspect("private");
}));
assert(Exit.isFailure(omitted));
assert.equal(inspectCalls.length, before);
yield* greeting.preview("after");
```

`Effect.suspend` captures a synchronous throw and runs any returned Effect.
The callback annotation keeps the required environment empty. If `inspect`
becomes callable, TypeScript flags the unused directive. An HTTP 404 alone
cannot prove the in-process omission. Separately, revoke access and try a
fresh request ID to check that the service still enforces current permission.

For a direct client with no caller context, export
`RouterContractClient<Contract>` as above. If callers must supply context,
keep the two-argument type alias private. Callers can derive
`ReturnType<typeof createClient>` from the factory without losing that
requirement.

For a service that exports managed handles, declare `@orpc/client` alongside
`@orpc/contract` and `@orpc/server` at the same exact version. Even the
single-handle greeting example can emit a reference to
`@orpc/client` without importing it in source. The generated direct-only
client needs no additional dependency. In a clean consumer
of the packed service, verify that declaration imports resolve and that
an invalid error payload still fails typechecking. A hoisted workspace
can hide a missing dependency.

If Knip reports this pin as unused, keep the declaration check. Add
`"ignoreDependencies": ["@orpc/client"]` to just that service's existing
[Knip workspace entry](https://knip.dev/features/monorepos-and-workspaces#additional-options),
for example `workspaces["services/greeting"]`. Merge with any existing list.
Remove the exception when the service stops exporting managed handles.

### Handle errors from selected calls

For one call, use `Effect.Error<typeof result>` on the Effect returned by
the operation. If a handler accepts any call on a two-level client, derive
its error channel from the binding it actually receives. A direct client
can include errors from operations that this caller cannot reach.

```ts
import type { AnyORPCError } from "@orpc/client";
import type { Effect } from "effect";

// For a plugin that selects greeter as clients.greeter
type View = ReturnType<typeof clients.greeter.withInvocation>;
type Calls = { [K in keyof View]: View[K][keyof View[K]] }[keyof View];
type ServiceError = Effect.Error<ReturnType<Calls>>;
type DeclaredError = Extract<ServiceError, AnyORPCError>;
```

Accept `ServiceError` in the handler. It includes ordinary `Error`.
Use `isDefinedError` from `@orpc/client` before handling a declared error
by code. Keep unexpected failures private.

### Type the options for a direct caller

Service versions 8–11 accept an exported `Pick` directly from `Context` or
`RouterInitialContext`. The generated greeting service uses this declaration.

```ts
export type CreateClientOptions = Pick<Context, "deps" | "scope" | "config">;
```

For custom options, keep the type private in `src/client.ts`. For example,
a service that supplies its own scope, configuration and default invocation
can make the invocation optional.

```ts
type CreateClientOptions = Pick<Context, "deps"> & {
  invocation?: Context["invocation"];
};
```

Use `CreateClientOptions` as the parameter type of `createClient`. Rebuild
the service, then derive the options in the calling package.

```ts
import { createClient } from "@example/greeting-service/client";

type Options = Parameters<typeof createClient>[0];
```

If `service_v11_client_lineage` flags the whole file, check two places in
`src/client.ts`.

- **Factory body.** Give `createClient` a single return statement, such as
  `return createRouterClient(router, { context: contextFor(input) })`.
  The same rule applies to a locally bound factory. Put construction checks
  and derived values in a private helper that runs synchronously when you
  build the context. Recheck live permissions in service middleware or the
  procedure so revocation takes effect on the next call.
- **Options type.** Remove `export` from a custom options interface, object
  type or intersection. Keep `createClient` public.

### Name a capability the host supplies

If a resource or protocol already defines the capability, import its type
from that owner. When the service specifies what the host must implement,
declare the smallest interface in `src/service/model/ports/`. Use values
owned by that interface or by a shared protocol. Map operation inputs to
those values inside the service. Adding a field to a private request should
leave the host implementation unchanged.

For example, a play service can require a controller from a callback and a
record store from a direct parameter. The controller reads a string by ID and
the store saves that ID. In `src/client.ts`, import and export each required
type by its original name.

```ts
import type { Controller, Records } from "./service/model/ports/index.js";

export type { Controller };
export type { Records };
```

Use those names in the factory signature, for example
`makePlay(projectController: () => Controller, records: Records)`. Export
`type Play = ReturnType<typeof makePlay>` alongside the factory. The host
can implement `Records` in a separate module and let TypeScript check the
callback result at the call site.

```ts
import { makePlay, type Records } from "@fixture/play/client";

const saved = new Set<string>();
const records: Records = {
  save(id) {
    saved.add(id);
  },
};
const play = makePlay(() => ({ read: (id) => id }), records);
```

A sibling that declares `deps: { play: serviceDep(play) }` can use
`ServiceConstructorInput<typeof definition>["deps"]` where its definition
is in scope. If the definition lives inside a factory, name the same
dependencies in the sibling's `src/service/base.ts` through public types.

```ts
import type { Play } from "@fixture/play/client";
import type { ServiceClients, ServiceUse } from "@habitat-ai/sdk/service";

type Deps = ServiceClients<{ play: ServiceUse<Play> }>;
type BoundPlay = Deps["play"];
```

Use `Deps` for `Context["deps"]` and `BoundPlay` for a test double that
implements `withInvocation`. Replace `ReturnType<Play["construct"]>` with
that bound type. The runtime constructs the service. To test construction
itself, start the selected app with test providers and stop it in `finally`.

### Export a topic another package can typecheck

Let TypeScript infer the service map when you use a plugin locally. If
another package imports the plugin, inspect the emitted `.d.ts` file.
TypeScript can copy the service client's types into a CLI topic or a
server plugin. A reference to `@orpc/client` then resolves from the plugin,
where it may be missing. TypeScript can still accept invalid call options
such as `{ signal: 42 }` without reporting the missing dependency.

When that happens, annotate the map itself so the declaration refers to
the service's public handle. For a server/local plugin, use this map with
`defineServerLocalPlugin`. For a CLI topic, import `useService` from
`@habitat-ai/sdk/plugins/cli`.

```ts
import { greetingService } from "@example/greeting-service/client";
import { useService } from "@habitat-ai/sdk/plugins/server/local";
import type { ServiceUse } from "@habitat-ai/sdk/service";

export const services: { readonly greetings: ServiceUse<typeof greetingService> } = {
  greetings: useService(greetingService),
};
```

Build the plugin and typecheck a separate caller against its package
export. Check that `greet({})` and `greet({}, { signal: controller.signal })`
compile. Both `greet({}, 42)` and `greet({}, { signal: 42 })` should fail.
For a topic, inspect each command declaration as well as the index. If a
command's own error type names `ORPCError` from `@orpc/client`, declare that
dependency in the topic package so callers can distinguish domain failures.

### Share a check after input validation

Keep a check used by one operation inline. For two operations that need the
same validated input, group them in one router file such as
`src/service/modules/docs/router/owned.ts`. In this example the module projects
`actor`, `ownerOf`, `read` and `saveIfOwner`. Both contracts declare
`FORBIDDEN` with data `{ id: string }`. The conditional write rechecks
ownership while saving. If a read can wait while ownership changes, check
ownership again at the read too.

Habitat’s TypeBox bridge checks the input and returns the original value on
success, while another Standard Schema implementation can return a transformed
value.

```text
Root and module setup → validate input
├─ Invalid → BAD_REQUEST
├─ public → sibling handler (no .use(requireOwner))
└─ read or save → requireOwner
   ├─ Denied → FORBIDDEN
   ├─ read → handler → read the document
   └─ save → handler → saveIfOwner checks ownership at the write
      ├─ Still the owner → write
      └─ Ownership changed → FORBIDDEN (no write)
```

Versions 8–11 check every router leaf export. Export only operations, keep
helpers and types private, and compose the operations in the module's
`router.ts`.

```ts
import { ORPCError, os } from "@orpc/server";
import { Effect } from "effect";
import { module } from "../module.js";

const requireOwner = os
  .$context<{ actor: string; ownerOf: (id: string) => string | undefined }>()
  .middleware(({ context, next }, input: { id: string }) => {
    if (context.ownerOf(input.id) !== context.actor) {
      throw new ORPCError("FORBIDDEN", { data: { id: input.id } });
    }
    return next();
  });

export const read = module.read.use(requireOwner).handler(({ context, input }) =>
  context.read(input.id)
);
export const save = module.save.use(requireOwner).effect(function* ({ context, input, errors }) {
  const saved = yield* context.saveIfOwner(input.id, context.actor);
  if (!saved) return yield* Effect.fail(errors.FORBIDDEN({ data: { id: input.id } }));
  return input.id;
});
```

Use a fresh `os.$context` here. Calling `module.middleware` can replay root and
module setup. Keep input-independent checks at their existing root or module
boundary. Leave unguarded operations off this policy.

Versions 8–11 check the selected declaration in the same file. An imported policy
can have the right types while reading raw context or skipping the check.
If the operations stay in separate files, keep their validation-dependent
checks inline. Test denial on each operation and confirm the client receives
a defined error. TypeScript can accept a missing declaration.

## Select providers for a service

Use `providerSelection({ provider })` when the provider alone expresses your
choice. The helper fills in `resource` with the provider's exact `provides`
descriptor. If the app requires a particular contract, use
`providerSelection({ resource, provider })`. TypeScript can check the pair
while both inputs retain their specific descriptor types. Both forms accept
the same `config`, `instance`, `role` and `lifetime` options.

Export each resource descriptor once and import it from the same contract
module in consumers and providers. Within a process, startup checks every
bound requirement against the provider's `provides` by reference. Even a
second copy of the same contract with the same ID fails before acquisition.
If a dependency or bundle loads two copies, deduplicate the contract package
or share its export. A separately supervised worker can load its own copy
as long as its consumers and providers share that copy.

### Start with one resource

The following snippets work together. In a package, keep the descriptor in
the resource contract, the factory in its provider and the selection in the
app profile. The clock value type belongs to the contract.

```ts
import { defineRuntimeProfile, providerSelection } from "@habitat-ai/sdk/runtime/profiles";
import { defineRuntimeProvider } from "@habitat-ai/sdk/runtime/providers";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";
import { defineRuntimeResource } from "@habitat-ai/sdk/runtime/resources";

const clock = defineRuntimeResource<"clock", { now(): Date }>({
  id: "clock",
  title: "Clock",
  purpose: "Read the current time",
});

function clockProvider(id: string, now: () => Date) {
  return defineRuntimeProvider({
    id,
    title: id,
    provides: clock,
    requires: [],
    build: () =>
      providerFx.acquireRelease({
        acquire: providerFx.succeed({ now }),
        release: () => providerFx.succeed(undefined),
      }),
  });
}

const systemClock = clockProvider("system", () => new Date());
const selectedClock = providerSelection({ provider: systemClock });
```

### Add a second provider and service dependency

The date formatter constructs its native value only during acquisition.
The `catch` callback supplies its acquisition error type. The service declares
each dependency once, using the two contracts. The app selects implementations.

```ts
import { defineService, resourceDep, type ServiceConstructorInput } from "@habitat-ai/sdk/service";

const dates = defineRuntimeResource<"dates", { format(date: Date): string }>({
  id: "dates",
  title: "Dates",
  purpose: "Format a date for display",
});
const englishDates = defineRuntimeProvider({
  id: "dates.en",
  title: "English dates",
  provides: dates,
  requires: [],
  build: () =>
    providerFx.acquireRelease({
      acquire: providerFx.tryPromise({
        try: () => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC" }),
        catch: (cause) => new Error("Cannot create the date formatter", { cause }),
      }),
      release: () => providerFx.succeed(undefined),
    }),
});

const definition = defineService({
  id: "today",
  deps: { clock: resourceDep(clock), dates: resourceDep(dates) },
});
type Deps = ServiceConstructorInput<typeof definition>["deps"];
const profile = defineRuntimeProfile({
  id: "local",
  providers: [selectedClock, providerSelection({ provider: englishDates })],
});
```

### Connect the service to the app

This example builds a standalone router. Its local `Context` uses
`ServiceBoundaryContext` directly. In a generated service, [declare the
five fields in `base.ts`](#customize-a-generated-service) and let the module
pass only the capabilities its handler needs.

The service uses the two values through `deps`. Its implementation adds the
Effect context to the five service fields. Habitat forwards native options
so the runtime's interceptors can keep admitted work alive during shutdown.

```ts
import type { EffectContext } from "@habitat-ai/sdk/effect/context";
import "@habitat-ai/sdk/plugins/server/effect";
import { sealService, type ServiceBoundaryContext } from "@habitat-ai/sdk/service";
import { type as schemaType } from "@orpc/contract";
import { implement } from "@orpc/server";

type Empty = Readonly<Record<string, never>>;
type Context = ServiceBoundaryContext<Deps, Empty, Empty, Empty, Empty>;
type ImplContext = Context & { readonly "effect/context": EffectContext<never> };
const contract = {
  read: definition.oc.input(schemaType<void>()).output(schemaType<string>()),
};
const impl = implement(contract).$context<ImplContext>();
const router = impl.router({
  read: impl.read.effect(function* ({ context: { deps } }) {
    return deps.dates.format(deps.clock.now());
  }),
});
const today = sealService(definition, { view: router });
```

The CLI topic uses the sealed service. Selecting the topic in the CLI process
makes both dependencies required. The profile supplies their providers.

```ts
import { defineApp, defineEntrypoint, defineProcessCatalog } from "@habitat-ai/sdk/app";
import { defineCliTopicPlugin, useService } from "@habitat-ai/sdk/plugins/cli";
import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";

const services = { today: useService(today) };
const command = createOclifCommand({
  id: "today",
  enableJsonFlag: true,
  args: {},
  flags: {},
  effect: function* ({ clients }: OclifCommandContext<{}, {}, typeof services>) {
    const date = yield* clients.today.withInvocation({}).read();
    return { date };
  },
  present: (value, cli) => cli.log(value.date),
});
const topic = defineCliTopicPlugin({
  capability: "calendar",
  services,
  commands: [command],
});
const app = defineApp({ id: "calendar", plugins: [topic] });
const { cli } = defineProcessCatalog({ cli: { id: "cli", roles: ["cli"], harness: "argv" } });
const entrypoint = defineEntrypoint({
  id: "today",
  app,
  profile,
  process: cli,
  identity: { app: app.id, process: cli.id, entrypoint: "today", deployment: "local", source: "cli" },
});
```

These definitions are cold. To run the command, start from the
[generated Greeting host](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/apps/habitat/README.md#run-a-first-command).
Keep three files in `apps/greeting` together when adapting it.

* `cli.ts` derives one source bundle from the selected entrypoint. Export
  its `COMMANDS` and re-export `FINALLY_HOOK` from `@habitat-ai/cli/host`.
* `package.json` points Oclif’s explicit command discovery and `finally`
  hook at those exports in `./dist/cli.js`. If discovery differs from the
  selected inventory, check these entries and rebuild before changing the topic.
* `src/index.ts` gives the same bundle to `createOclifHost`. The host calls
  `startApp` with its integration and waits for native shutdown. Adding a
  service dependency needs no new startup hook.

### Choose a service configuration key in the app

**Different values.** Keep the same topic in both apps. Suppose your
command calls `clients.reader` and the sealed `reader` service declares a
string config schema. Bind the logical key once in the topic.

```ts
import { defineCliTopicPlugin, useService } from "@habitat-ai/sdk/plugins/cli";

const selection = useService(reader, {
  binding: { config: { kind: "runtime.config", key: "READER" } },
});
export const topic = defineCliTopicPlugin({
  capability: "calendar", services: { reader: selection }, commands: [command],
});
```

Both apps select `plugins: [topic]`. Keep the CLI harness selected and
supply an absolute `sources.appRoot` for each launch. Set
`configSources: [{ kind: "env", prefix: "EAST_" }]` in one profile and
use `"WEST_"` in the other. Give each `startApp` call its own `sources.env`,
such as `{ EAST_READER: "east-marker" }` or `{ WEST_READER: "west-marker" }`.
The prefix changes the environment variable each process reads.

**Different keys.** If one app selects `WORK` and the other selects `HOME`,
replace the fixed topic with a function in the topic package. Both apps
reuse the command and sealed service. Each builds its own topic before
calling `defineApp`.

```ts
import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli";
import type { ServiceUse } from "@habitat-ai/sdk/service";

export function topicFor(selection: ServiceUse<typeof reader>) {
  return defineCliTopicPlugin({
    capability: "calendar", services: { reader: selection }, commands: [command],
  });
}
```

Import `topicFor` and the reader handle into the app.
Take the allowed keys from an existing source for the reader.
Here the profile uses `configSources: [{ kind: "memory" }]` and the launcher
passes `readerValues` as `sources.memory`. The markers stand in for test data.

```ts
import { defineApp } from "@habitat-ai/sdk/app";
import { useService } from "@habitat-ai/sdk/plugins/cli";

const readerValues = { WORK: "work-marker", HOME: "home-marker" };

function readerFor(key: keyof typeof readerValues) {
  return topicFor(useService(reader, { binding: { config: { kind: "runtime.config", key } } }));
}

const work = defineApp({ id: "work", plugins: [readerFor("WORK")] });
const home = defineApp({ id: "home", plugins: [readerFor("HOME")] });
```

`readerFor("WROK")` fails at the call site. A direct `useService` call accepts
that typo. An open environment dictionary also loses the finite set of names.

**Named instances.** If the app selects a reader by instance, declare
the pairing once and accept only the instance name.

```ts
const readerKeys = {
  primary: "WORK",
  secondary: "HOME",
} as const satisfies Record<string, keyof typeof readerValues>;

function selectReader(instance: keyof typeof readerKeys) {
  return useService(reader, {
    instance,
    binding: { config: { kind: "runtime.config", key: readerKeys[instance] } },
  });
}

const primaryTopic = topicFor(selectReader("primary"));
```

Validate external input against the instance names before calling
`selectReader`. A constructed `ServiceUse` loses the literal instance name.
Swapping two valid keys still compiles. Test the outcome independently
of `readerKeys`, for example by checking that the primary instance uses
`"work-marker"`. Keep real values out of command output and logs.

A provider’s `defaultConfigKey` and any profile override configure that
provider only. A child service with a config schema inherits its parent’s
config reference when available. An explicit child key takes precedence
and must resolve on its own. Omit the reference for a service without a
config schema. Habitat checks required keys and values before providers start.

### Upgrade CLI topics from 0.22

Upgrade the CLI and SDK together. In each CLI topic's `habitat.toml`, select
`blueprint = "plugin-cli-topic"` with `blueprintVersion = 3`. Update the
declaration in the same change, including builder aliases and test fixtures.
An app that already selects the exported value keeps its selection.

* For a fixed topic, replace `defineCliTopicPlugin.factory()({...})()`
  with `defineCliTopicPlugin({...})`. If the app used to call the exported
  factory, import the topic value and put it directly in `plugins`.
* If several topics shared a builder, call `defineCliTopicPlugin` once per
  topic. A package can export both values. The app selects each independently.
* For configuration, export a function that accepts the options and returns
  the definition. For example, this app names each occurrence explicitly.

```ts
export function calendarFor(instance: string) {
  return defineCliTopicPlugin({
    capability: "calendar",
    instance,
    services,
    commands: [command],
  });
}
```

The function runs during app composition. Bind the invocation inside the
command, even when the same definition runs in two apps. Habitat snapshots
membership when the topic is declared. Make a new declaration to change it.

Run the blueprint check and typecheck each topic, its tests and the selecting
apps. The version 1 blueprint can still accept an old builder alias. The 0.23
SDK removed `.factory`, so TypeScript reports `TS2339` where the old call
remains. Exercise each selected command after both checks pass.

### Switch implementations or upgrade an existing profile

To use deterministic time, replace `selectedClock` in the profile with
`providerSelection({ resource: clock, provider: clockProvider("fixed", () => new Date(0)) })`.
With the types inferred above, TypeScript rejects substituting `englishDates`
in that call because `"dates"` and `"clock"` differ. Omitting `resource`
changes what you supply when you switch providers. Remove `selectedClock`
from the example profile and derivation rejects the missing clock before
either provider acquires a value.

Broad `RuntimeProvider` or `ProviderSelection` annotations and unions can
erase the link between a provider and its descriptor. Call the helper before
combining branches. Only the helper fills in an omitted resource. Raw entries
in `profile.providers` require both references. Direct and deserialized data
can bypass the type check. Resolve external IDs to the original objects
before creating selections. Derivation checks
`selection.resource === selection.provider.provides` for every selection,
including unused ones and descriptors with matching IDs.

Existing explicit pairs remain supported. The more precise return type can
expose mistakes and change inference for mixed collections.

- If a conditional chooses between different resource/provider pairs, bind
  each branch first. Use `flag ? providerSelection(a) : providerSelection(b)`
  in place of `providerSelection(flag ? a : b)`.
- If `rows` already holds selections, pass `providers: rows` directly.
  Calling `rows.map(providerSelection)` can lose the link between each
  resource and its provider.
- If you push different selections into a mutable array, annotate the array
  as `ProviderSelection[]` from `@habitat-ai/sdk/runtime/profiles`. Call
  `providerSelection` for each entry so TypeScript checks the individual
  inputs before the array widens them.
- For a generic factory, accept `R extends RuntimeResource` and derive its
  value as `RuntimeResourceValue<R>` from `@habitat-ai/sdk/runtime/resources`.
  A separate key-to-value map can leave the value type unresolved.
- Omit the `resource` key to infer the descriptor. Explicit `null` and
  `undefined` throw, including with exact optional property checks disabled.

## Call a service over a browser WebSocket

Use this path when one request must stay open while the same browser issues
another. A public API plugin chooses the socket procedures. The app enables
upgrades on its existing Elysia listener. HTTP routes keep their publication
and middleware. A socket does not inherit either.

### Select the callable procedures

Use matching CLI and SDK releases. Keep the native oRPC packages on the
same version. The server package uses `elysia@1.4.34`, `effect@4.2.2` and
`@orpc/server`, `@orpc/openapi`, `@orpc/contract` and `@orpc/effect` at
`2.0.0-beta.54`. The browser uses `@orpc/client@2.0.0-beta.54`.

In `counters.ts`, import your sealed service and session verifier. Here
`counter` accepts an invocation with an `actor` string and exposes
`lookup()`. Its implementation loads the
[Effect extension](#customize-a-generated-service). Your `verifySession`
checks the browser's session cookie and returns the authenticated actor ID
or `undefined`. Pass the signal through to any I/O.

```ts
import { defineServerApiPlugin, useService } from "@habitat-ai/sdk/plugins/server";
import { os, type RouterClient } from "@orpc/server";
import { openapi } from "@orpc/openapi";
import { Effect } from "effect";
import { counter } from "./counter";
import { verifySession } from "./session";

const peers = new Map<string, () => void>();

export const counters = defineServerApiPlugin.factory()({
  capability: "counter",
  services: { counter: useService(counter) },
  routeBase: "/api",
  api: () => ({
    name: os.meta(openapi({ method: "GET", path: "/name" })).handler(() => "counter"),
  }),
  webSocket: {
    path: "/live",
    async admit(request, signal) {
      const actor = await verifySession(request, signal);
      if (!actor) return new Response(null, { status: 401 });
      return { caller: { actor } };
    },
    open({ withdraw }) {
      return Effect.acquireRelease(
        Effect.sync(() => {
          const id = crypto.randomUUID();
          peers.set(id, () => withdraw({ code: 4001, reason: "Replaced" }));
          return { id };
        }),
        ({ id }) => Effect.sync(() => {
          peers.delete(id);
        })
      );
    },
    router: rpc => ({
      peerId: rpc.handler(({ context }) => context.connection.id),
      lookup: rpc.effect(function* ({ context }) {
        return yield* context.clients.counter
          .withInvocation({ invocation: context.caller })
          .lookup();
      }),
    }),
  },
})();

export type CounterClient = RouterClient<ReturnType<typeof counters.webSocket.router>>;
```

The listener checks the public authority and Origin before calling
`admit`. Return a refusal or a small plain record of verified claims.
Habitat copies and freezes that record once per connection. Keep session
objects, credentials and live permissions out of it. Enforce current access
in the service on every call, including retries and resumed waits. A frame
can supply procedure input. It cannot establish the caller.

`lookup` receives fresh service clients and cancellation for its call.
There is no HTTP `request` in this context. An HTTP-only procedure such as
`name` stays off the socket.

If you add `open`, put it between `admit` and `router`. TypeScript infers
`caller` from `admit` and `context.connection` from the success value of
`open`. For a configured factory, type the outer options parameter so the
inline router can also infer the declared services.

### Keep a resource for one connection

Omit `open` and `peerId` if every call stands alone. Otherwise, Habitat runs
the Effect returned by `open` once after the socket opens. Calls wait for
setup within the usual in-flight limit. If setup fails, the host closes
that peer. Calls share the result as `context.connection`. If a procedure
reads that value, provide `open` in every configuration. A conditional
spread can leave the procedure without its resource. Return an Effect
that succeeds with `void` if setup only needs cleanup.

`open` receives the verified `caller`, the plugin's `clients`, `resources`
and `workflows`, a connection `signal` and a synchronous `withdraw` function.
Keep the callback in the plugin. Pass only the data the service needs in
its invocation and use each call's own clients and signal.

Here the plugin registers each peer under a fresh ID. After your application
decides to replace a peer, call `peers.get(id)?.()` in the same process.
Knowing an ID grants no permission to close a peer. Withdrawal immediately
stops new calls and replies on that connection, even while idle. It cannot
recall bytes already queued by Bun. A replacement gets a new ID and a new
callback, even for the same caller.

Keep the close reason short and public. [Bun](https://bun.com/reference/bun/ServerWebSocket/close)
truncates it at a UTF-8 character boundary to fit 123 bytes. Use the close
code for decisions that must survive truncation.

On withdrawal, disconnect or shutdown, Habitat signals cancellation and
waits for active calls and their cleanup before releasing the connection
resource. The finalizer removes only that peer's entry. Leave the scope
open for Habitat by returning the Effect directly from `open`.

### Enable the listener

Select `counters` in the app and its providers in the profile. Include
`harness.id` in the profile, select the server role and pass
`integrations: [{ surface: "server/api", harness }]` to `startApp`.

```ts
import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";

const harness = createElysiaHarness({
  id: "public",
  hostname: "127.0.0.1",
  port: 3000,
  publicDocument: { path: "/openapi.json", info: { title: "Counter", version: "1" } },
  webSocket: { origin: "https://counter.example", maxInFlight: 8 },
});
```

Use the browser's exact origin without a trailing slash. Here a trusted TLS
proxy forwards `/live` to the app on loopback with the original Host,
Origin and upgrade headers. It can serve assets from another upstream.
Keep each upgraded connection on the process that accepted it. Isolate
internal RPC separately.

`/live` is a literal path independent of `/api`. Keep query strings off
the upgrade URL. A conflict with another socket, a matching HTTP route
or the OpenAPI document prevents startup. Only `GET /api/name` appears
in this example's document.

For a browser connecting directly to a local server, use `port: 0` to let
the operating system choose a port. Set `origin: "listener"` to match
the exact Origin and Host from Bun's bound URL, including that port.
Capture the URL in `onListening` and wait for `startApp` to succeed before
calling the server.

```ts
let endpoint: URL | undefined;
const localApi = createElysiaHarness({
  id: "local-api",
  hostname: "127.0.0.1",
  port: 0,
  publicDocument: { path: "/openapi.json", info: { title: "Counter", version: "1" } },
  webSocket: { origin: "listener" },
  onListening(url) {
    endpoint = new URL("/api/name", url);
  },
});
```

`"listener"` requires a literal `127.0.0.1` or `::1` bind. Habitat takes
the expected Origin and Host from the bound URL alone. Omit `webSocket`
for an HTTP-only server.

Habitat waits for the callback once per bound listener. Record the URL and
return promptly. Waiting for `startApp` inside the callback would block
startup. If the callback fails, Habitat closes the listener before the mount
rejects. Other mounts can still fail. Use the URL only for the running
instance and discard it on stop. Keep the public URL and allowed WebSocket
origin explicit when serving through a proxy.

### Protect a private listener

Use `admitHttp` when the app must check the source before routing any
ordinary HTTP request, including discovery and unmatched paths. This works
on HTTP-only listeners too. Your verifier receives the original request
and an abort signal. Leave the body for the handler and pass the signal
through to I/O. Return `true` to proceed or a `Response` to finish the
request. A thrown error or any other result prevents dispatch.

In this variant, a trusted proxy preserves Host and signs each request.
The app's `verifySource` checks that signature before HTTP dispatch.

```ts
import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { verifySource } from "./session";

const harness = createElysiaHarness({
  id: "private",
  hostname: "127.0.0.1",
  port: 3000,
  publicDocument: false,
  admitHttp: verifySource,
  webSocket: {
    origin: "https://counter.example",
    maxPayloadLength: 4096,
    maxReplyBytes: 65536,
  },
});
```

For `server/api`, select a document or explicitly choose `false`. This
disables discovery while preserving route conflict checks. The API still
serves requests. Omitting `webSocket` keeps the HTTP check in place.

For upgrades, Habitat requires Origin `https://counter.example` and Host
`counter.example` here. It rejects a substituted Host such as `localhost`
or `127.0.0.1:3000` even if forwarding headers name the public host.
After those checks, Habitat runs `webSocket.admit` independently of
`admitHttp`. Verify the signature there too, since other local processes
can reach loopback. A refused upgrade cannot fall through to HTTP.

### Check access again before sending a reply

If access can expire while a call runs, replace the `webSocket` block
in `counters.ts` and remove the `peers` map and `Effect` import. Replace
the `verifySession` import with `import { verifyPeer, watchSession } from
"./session"`. The app's `verifyPeer` checks both source and session.
`watchSession` returns a scoped Effect that tracks this peer, calls
`withdraw` on revocation and exposes a synchronous `current()` check
against the app's clock and permissions.

```ts
webSocket: {
  path: "/live",
  async admit(request, signal) {
    const peer = await verifyPeer(request, signal);
    if (!peer) return new Response(null, { status: 403 });
    return { caller: { actor: peer.actor }, handoff: peer.source };
  },
  open({ caller, handoff, withdraw }) {
    return watchSession(caller.actor, handoff, withdraw);
  },
  canSend(connection) {
    return connection.current();
  },
  router: rpc => ({
    lookup: rpc.effect(function* ({ context }) {
      return yield* context.clients.counter
        .withInvocation({ invocation: context.caller })
        .lookup();
    }),
  }),
},
```

Use `handoff` for one verified string needed only by `open`. Supply it on
every successful admission or omit it entirely. Habitat passes it to
`open` after upgrade and keeps it out of the caller and procedure context.
Keep credentials in the app.

`canSend` needs a value from `open`. Habitat checks it after encoding each
reply, including errors, just before handing bytes to Bun. Only synchronous
`true` allows the send. A missing value, even during setup, a refusal or
a thrown check closes that peer. Omit the check when withdrawal alone
suffices. A suppressed reply cannot undo a committed write.

### Connect from the page

After the browser signs in, import only the client type from the server.
This example closes a one-use connection. Keep the same socket and client
for overlapping calls and give each cancellable call its own signal.

```ts
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { CounterClient } from "./counters";

const socket = new WebSocket(new URL("/live", location.href));
const client: CounterClient = createORPCClient(
  new RPCLink({ connect: () => socket, reconnect: false })
);
const controller = new AbortController();
try {
  const receipt = await client.lookup(undefined, { signal: controller.signal });
  console.log(receipt);
} finally {
  socket.close();
}
```

Each peer defaults to 16 active calls (`maxInFlight`) and a 1 MiB native
output threshold (`backpressureLimit`). The inbound message limit
(`maxPayloadLength`) defaults to 1 MiB. The reply limit (`maxReplyBytes`)
defaults to the selected inbound limit. The private example accepts 4 KiB
requests and sends up to 64 KiB per reply. Count the full encoded oRPC
message in bytes, including the envelope and UTF-8 text. Excess calls
receive `TOO_MANY_REQUESTS` while cancellation continues. An interrupted
call holds its slot through service cleanup. Use unary values. Event and
byte streams are unsupported.

[Bun can queue one more message beyond the threshold](https://bun.com/docs/runtime/http/websockets#backpressure).
A dropped or oversized reply closes the affected peer. If a write loses its
reply, establish a fresh connection and ask the service for the original
receipt by ID before deciding whether to retry. Habitat never replays the
write. The application owns idempotency, receipt storage and expiry.

To roll back, withdraw the browser feature and stop new upgrades at ingress.
Await `stop()` before reusing the port. A deadline reports a continuing
drain, including any unfinished HTTP response or idle native connection.
Restore the previous app selection, matched CLI and SDK manifests and
lockfile, run `bun install --frozen-lockfile`, rebuild and check HTTP
before switching traffic back.

### Run the socket example in Bun

The [standalone fixture](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/test/fixtures/server-websocket.ts)
starts its own listener and tests overlapping calls, idle peer replacement,
connection cleanup, cancellation, lost-reply recovery and restart. Save it
as `server-websocket.ts` in a standalone directory. Install the SDK, Elysia,
Effect and oRPC packages above with Bun. The example also uses
`typebox@1.4.9`, `typescript@5.9.3`, `bun-types@1.5.0` and `@types/node@26.6.12`.

The fixture uses [Bun's WebSocket headers](https://bun.com/reference/globals/bun/WebSocketOptionsHeaders)
to simulate different callers. Typecheck this file with Bun globals.
Including the DOM library selects the browser constructor, which rejects
the `headers` option. Keep DOM types in the browser project.

```bash
bunx --no-install tsc --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck \
  --lib ES2022 --types bun-types,node --target ES2022 --module ESNext \
  --moduleResolution Bundler server-websocket.ts
bun --no-install server-websocket.ts
```

The [native client guide](https://orpc.dev/docs/adapters/websocket)
covers connection options.

## Call a managed service over internal HTTP

The request supplies a name to greet. Middleware verifies the session and
binds its actor to the [preview client](#give-managed-callers-different-operations).
The service checks the actor’s current permission each time it runs.
For the Fetch link, use `origin: endpoint.origin` for the listener and
`url: api.routeBase` for the path (`/internal`). Passing the absolute URL
as `url` fails typechecking with this oRPC version.

Save this standalone example as `internal.ts`. It uses an ephemeral bearer
token and two in-memory stores so you can revoke permission independently
of the session. In an app, import your sealed service and use your session
verifier on `context.request`. Keep the actor out of the request body.

```sh
bun add --exact @habitat-ai/sdk@0.45.1 elysia@1.4.34 effect@4.2.2 typebox@1.4.9 \
  @orpc/client@2.0.0-beta.54 @orpc/server@2.0.0-beta.54
```

```ts
import assert from "node:assert/strict";
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";
import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";
import { RuntimeSchema } from "@habitat-ai/sdk/runtime/schema";
import { defineService, sealService } from "@habitat-ai/sdk/service";
import { standard } from "@habitat-ai/sdk/service/schema";
import "@habitat-ai/sdk/plugins/server/effect";
import {
  defineServerInternalPlugin, type ServerPluginContext, useService,
} from "@habitat-ai/sdk/plugins/server";
import { createORPCClient, ORPCError, ResponseError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { os, type RouterClient } from "@orpc/server";
import { Type } from "typebox";

// Service. Check the current grant on every call.
const allowed = new Set(["sam"]);
const definition = defineService({
  id: "greeting.preview", deps: {},
  invocation: RuntimeSchema.fromTypeBox(Type.Object({ actor: Type.String() })),
});
const preview = os.$context<{ invocation: { actor: string } }>()
  .errors({ FORBIDDEN: {} })
  .input(standard(Type.String()))
  .handler(({ context, input, errors }) => {
    if (!allowed.has(context.invocation.actor)) throw errors.FORBIDDEN();
    return `Hello, ${input}`;
  });
const router = { greeting: { preview } };
const previewer = sealService(definition, {
  view: { greeting: { preview: router.greeting.preview } },
});

// Internal plugin. Resolve the actor from the request, then bind this invocation.
const authorization = `Bearer ${crypto.randomUUID()}`;
const sessions = new Map([[authorization, "sam"]]);
const services = { preview: useService(previewer) };
const rpc = os.$context<ServerPluginContext<typeof services>>()
  .errors({ UNAUTHORIZED: {}, FORBIDDEN: {} })
  .use(({ context, errors, next }) => {
    const actor = sessions.get(context.request.headers.get("authorization") ?? "");
    if (!actor) throw errors.UNAUTHORIZED();
    const client = context.clients.preview.withInvocation({ invocation: { actor } });
    return next({ context: { client } });
  });
const requestBody = standard(Type.Object({ name: Type.String() }, { additionalProperties: false }));
const api = defineServerInternalPlugin.factory()({
  capability: "greeting", routeBase: "/internal", services,
  internal: () => ({
    preview: rpc.input(requestBody).output(standard(Type.String()))
      .effect(function* ({ input, context }) {
        return yield* context.client.greeting.preview(input.name);
      }),
  }),
})();

// Host. Ask the operating system for a free loopback port.
let endpoint: URL | undefined;
const http = createElysiaHarness({
  id: "http", hostname: "127.0.0.1", port: 0,
  onListening(url) { endpoint = url; },
});
const app = defineApp({ id: "greeting", plugins: [api] });
const { server } = defineProcessCatalog({ server: { id: "server", roles: ["server"] } });
const entry = defineEntrypoint({
  id: "demo", app, process: server,
  profile: defineRuntimeProfile({ id: "local", providers: [], harnesses: [http.id] }),
  identity: { app: app.id, process: server.id, entrypoint: "demo", deployment: "local", source: "demo" },
});
const started = await startApp(entry, {
  sources: { appRoot: import.meta.dirname },
  integrations: [{ surface: "server/internal", harness: http }],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
});
try {
  assert(endpoint);
  // Fetch client. The link appends the operation name to the route base.
  const web: RouterClient<ReturnType<typeof api.internal>> = createORPCClient(
    new RPCLink({ origin: endpoint.origin, url: api.routeBase, headers: { authorization } })
  );
  const denied = (code: string, status: number) => (error: unknown) =>
    error instanceof ORPCError && error.code === code &&
    error.cause instanceof ResponseError && error.cause.response.status === status;
  assert.equal(await web.preview({ name: "Jo" }), "Hello, Jo");
  allowed.delete("sam");
  await assert.rejects(web.preview({ name: "Jo" }), denied("FORBIDDEN", 403));
  sessions.clear();
  await assert.rejects(web.preview({ name: "Jo" }), denied("UNAUTHORIZED", 401));
} finally {
  await started.stop();
}
```

Run `bun --no-install internal.ts`. It exits silently after checking a
successful preview, a revoked grant (403) and a removed session (401).

In this example, an unmatched path such as `/internal/inspect` returns
a plain 404. The Fetch link raises `MalformedResponseError` from
`@orpc/client` with `error.response.status === 404`. A matched procedure
that denies access raises `ORPCError` with a `ResponseError` cause.
Check `error.code` and `error.cause.response.status` as in `denied` above.

The middleware covers procedures built from `rpc`. To check discovery
and unmatched paths too, [protect the listener](#protect-a-private-listener)
with `admitHttp`. It returns `true` or a response. It does not supply an
actor to the procedure.

## Serve a built web app and internal RPC on one port

Use `createWebRpcHarness` when a browser and a CLI need the same local
endpoint. In the [internal HTTP example](#call-a-managed-service-over-internal-http),
keep the imports, service and authenticated `api` plugin. Replace the host
and client code with the following, using your browser module for `./board`.
Deploy `browser/index.html` and `browser/assets/` beside the server entry.
Keep the standalone `createElysiaHarness` for a public API or WebSocket
upgrades.

```ts
import { defineWebAppPlugin } from "@habitat-ai/sdk/plugins/web";
import { createWebRpcHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";

const board = defineWebAppPlugin.factory()({
  capability: "board",
  routes: [{ id: "home", path: "/", module: () => import("./board") }],
})();
const app = defineApp({ id: "board", plugins: [board, api] });
const http = createWebRpcHarness({
  id: "local",
  hostname: "127.0.0.1",
  port: 3000,
  rpcBase: api.routeBase,
  web: {
    plugin: board,
    directory: new URL("./browser/", import.meta.url),
    navigation: ["/draft"],
  },
});
const { main } = defineProcessCatalog({ main: { id: "main", roles: ["web", "server"] } });
const entry = defineEntrypoint({
  id: "local", app, process: main,
  profile: defineRuntimeProfile({ id: "local", providers: [], harnesses: [http.id] }),
  identity: { app: app.id, process: main.id, entrypoint: "local", deployment: "local", source: "board" },
});
const started = await startApp(entry, {
  sources: { appRoot: import.meta.dirname },
  integrations: [
    { surface: "web/app", harness: http },
    { surface: "server/internal", harness: http },
  ],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
});
```

Pass the same plugin instance to the app and `web.plugin`, and the same
harness object to both registrations. The host checks the selected root
module and reads the deployed index before listening. It never calls the
browser loader. Deploy the matching build read-only with a regular
`index.html`. Under `assets/`, publish `.js` and `.mjs` chunks (including
workers), CSS, WebAssembly, and files Bun identifies as images, fonts,
audio or video. Source maps, dot paths, links and other files beside the
index stay private. Use asset URLs that still resolve on a deep link.

Open `/` or `/index.html`. For a refresh of `/draft`, the path must appear
in `navigation` and the request must explicitly accept `text/html`. HEAD
follows the same rules as GET and omits the response body. Use literal
paths without a trailing slash. A missing worker or chunk returns 404 even
when the request accepts HTML. To mark the local page, add
`transformIndex: (html) => html.replace("Board", "Local board")` inside
`web`. It runs once before serving. The document gets
`Cache-Control: private, no-store` and the original index stays portable.

Use `api.routeBase` for the browser's RPC link. The listener reserves that
path and its descendants for every method, including unknown procedures.
For a web-only process, omit the server role and registration. Keep
`rpcBase` to reserve the same paths.

Use `admitHttp` for checks that apply to every request, including public
files and misses. Match the same pathname as the listener with
`new URL(request.url).pathname`. Bun resolves dot segments before admission,
so the original request-target spelling is unavailable. Keep session
verification in the internal plugin and permissions in the service.
Await `started.stop()` to drain both surfaces.

The [standalone example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/packages/core/sdk/test/fixtures/web-native/web-rpc.ts)
uses an ephemeral port and a test credential. Save it as `web-rpc.ts` in an
empty directory with the dependencies from the previous example and run it
with a minimal browser build.

```sh
mkdir -p browser/assets
printf '%s' '<!doctype html><title>Board</title>' > browser/index.html
bun --no-install web-rpc.ts
```

## Choose HTTP statuses for internal RPC errors

The service owns the failure. The internal plugin chooses how clients
see it over HTTP. Use the same error code in the router and the plugin.

```ts
import { os } from "@orpc/server";
import { defineServerInternalPlugin } from "@habitat-ai/sdk/plugins/server";

const errors = { UPSTREAM_UNAVAILABLE: {} };
const router = {
  read: os.errors(errors).handler(({ errors }) => {
    throw errors.UPSTREAM_UNAVAILABLE({ message: "Calendar unavailable" });
  }),
};

export const calendar = defineServerInternalPlugin.factory()({
  capability: "calendar",
  routeBase: "/calendar",
  services: {},
  internal: () => router,
  errorStatuses: { UPSTREAM_UNAVAILABLE: 502 } satisfies Partial<Record<keyof typeof errors, number>>,
})();
```

The last call captures the map. A configured plugin can return the same
field from its options function. Supply integer HTTP error statuses
from 400 through 599. The optional `satisfies` check catches misspelled
keys when you already have a named error declaration.

Each [oRPC handler](https://orpc.dev/docs/rpc/handler) matches by code
across that entire plugin, including failures from middleware. Habitat
starts with oRPC's common statuses and applies your entries. A sibling
can map the same code differently. Omit the map to keep the defaults,
including 409 for `CONFLICT` and 400 for an unmapped custom code.

With an oRPC Fetch client, test the declared code, message and data
and check the HTTP status on the underlying `ResponseError`. In-process
calls have no HTTP status. Public OpenAPI routes keep their own response
contract. Handle client cancellation separately from a declared failure.

## Run a service when local state changes

Use a local server trigger when a handler needs to run at startup and when
the application signals a change. It can share a service and its locks with
an API or MCP catalogue in the same server process. It needs no route,
connected client or scheduler.

This example keeps the plugin local and lets TypeScript infer its service
map. If you export the plugin from a package, [check the emitted service
map](#export-a-topic-another-package-can-typecheck).

Install the [SDK and service dependencies](#serve-a-service-over-mcp).
You can omit `@effect/platform-node` for this example. Include ES2024 or
later in TypeScript’s `lib` for `Promise.withResolvers`. Start
`calendar-local.ts` with the first three TypeScript blocks from
[Start with one resource](#start-with-one-resource) through the declaration
of `today`. Stop before the CLI topic and append this code.

```ts
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";
import { Effect, Queue } from "effect";

const changes = new EventTarget();
const datesRead: string[] = [];
const refreshed = Promise.withResolvers<void>();

const refresh = defineServerLocalPlugin({
  capability: "refresh",
  services: { today: useService(today) },
  subscribe: () =>
    Effect.gen(function* () {
      const wakes = yield* Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown);
      const wake = () => Queue.offerUnsafe(wakes, undefined);
      yield* Effect.acquireRelease(
        Effect.sync(() => changes.addEventListener("change", wake)),
        () => Effect.sync(() => changes.removeEventListener("change", wake))
      );
      return wakes;
    }),
  run: ({ clients }) =>
    Effect.gen(function* () {
      const date = yield* clients.today.withInvocation({}).read();
      datesRead.push(date);
      // Simulate two changes during the first pass. One later read covers both.
      if (datesRead.length === 1) {
        changes.dispatchEvent(new Event("change"));
        changes.dispatchEvent(new Event("change"));
      } else {
        refreshed.resolve();
      }
    }),
});

const app = defineApp({ id: "calendar", plugins: [refresh] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"], harness: "local" },
});
const entrypoint = defineEntrypoint({
  id: "refresh",
  app,
  profile,
  process: server,
  identity: {
    app: app.id, process: server.id, entrypoint: "refresh",
    deployment: "local", source: "calendar",
  },
});

const started = await startApp(entrypoint, {
  sources: { appRoot: import.meta.dirname },
  integrations: [{ surface: "server/local", harness: createLocalHarness({ id: "local" }) }],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
});
try {
  await refreshed.promise;
  console.log(datesRead.join("\n"));
} finally {
  await started.stop();
}
```

Run `bun calendar-local.ts`. It prints two dates and exits. The initial
pass sends two events before it finishes. The app's one-slot sliding queue
retains a single wake. Habitat waits for the first pass to settle before
starting the second. If every event matters, choose a suitable buffer
or persist the work in the application.

For a live source, replace the simulated events with your producer. Return
the dequeue only after the subscription is listening. Each item requests
another read of current state. The driver discards both the item and the
handler's return value. Supply your own trusted invocation to
`withInvocation` when the service expects one. Each pass gets fresh clients.
Keep the listener and its cleanup in `subscribe`. When interactive callers
also borrow the feed, [let the provider own the shared producer](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/test/fixtures/shared-local-runtime.ts)
and give each borrower a separate subscription.

The local harness reports liveness after subscription and readiness after
the first successful pass. A typed error adds a warning until a pass succeeds.
The app supplies the next wake. A closed queue, a defect or an unexpected
driver exit fails both probes. Use [`Queue.shutdown`](https://effect.website/docs/v4/api/effect/Queue#shutdown)
to interrupt a held pass on immediate source loss. Graceful queue closure
can let a held pass finish. The driver refuses further passes on a closing
source. On process stop, Habitat cancels and joins active local work before
unsubscribing and releasing providers.

## Serve a service over MCP

Give an MCP client one tool that reads the date. Use the same sealed
`today` service, providers and catalogue for both launchers. Run this in a
Bun package with the matching SDK and Effect versions. Stdio uses the
platform's own Stdio layer. The HTTP launcher can omit that dependency.

```sh
bun add --exact @habitat-ai/sdk@0.45.1 effect@4.2.2 @effect/platform-node@4.2.2 \
  @orpc/server@2.0.0-beta.54 @orpc/contract@2.0.0-beta.54 @orpc/effect@2.0.0-beta.54
```

### Declare the catalogue once

Start `calendar.ts` with the first three TypeScript blocks from
[Start with one resource](#start-with-one-resource) through the declaration
of `today`. Stop before the CLI topic. Append this code.

```ts
import { defineApp, defineEntrypoint, defineProcessCatalog, startApp } from "@habitat-ai/sdk/app";
import { defineServerMcpPlugin, useService } from "@habitat-ai/sdk/plugins/server/mcp";
import { createMcpHarness, type McpHarnessConfig } from "@habitat-ai/sdk/runtime/harnesses/mcp";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const tools = Toolkit.make(
  Tool.make("read_date", {
    description: "Read today's date in UTC.",
    success: Schema.Struct({ date: Schema.String }),
    failure: Schema.Struct({ message: Schema.String }),
  })
);
const calendar = defineServerMcpPlugin({
  capability: "calendar",
  services: { today: useService(today) },
  register({ clients }) {
    const handlers = tools.toLayer({
      read_date: () => clients.today.withInvocation({}).read().pipe(
        Effect.map((date) => ({ date })),
        Effect.mapError(() => ({ message: "The date is unavailable." }))
      ),
    });
    return McpServer.toolkit(tools).pipe(Layer.provide(handlers));
  },
});

const app = defineApp({ id: "calendar", plugins: [calendar] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"], harness: "mcp" },
});

export function launch(transport: McpHarnessConfig["transport"]) {
  const entrypoint = defineEntrypoint({
    id: transport.kind,
    app,
    profile,
    process: server,
    identity: {
      app: app.id, process: server.id, entrypoint: transport.kind,
      deployment: "local", source: "calendar",
    },
  });
  const harness = createMcpHarness({
    id: "mcp", name: "calendar", version: "1.0.0",
    protocols: [McpProtocol.v2026_07_28],
    transport,
  });
  return startApp(entrypoint, {
    sources: { appRoot: import.meta.dir },
    integrations: [{ surface: "server/mcp", harness }],
    finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
  });
}
```

By default, the process selects every server plugin in the app. Keep exactly
one MCP catalogue in that selection. Compose multiple native registration layers inside it
when they share an audience. The harness ID must match the selected process
or profile. A mismatched integration or two catalogues fail before providers
start. The SDK never publishes a whole service router automatically.

Use the same SDK installation for `defineServerMcpPlugin` and `startApp`.
For a configurable package, export an ordinary `createPlugin(options)`
function that returns the declaration. Pass the final `register` callback
to the builder. Keep the catalogue and harness outside CLI and API imports
when those bundles should exclude MCP.

Bind `withInvocation` inside the handler. The call then uses the current
admission and the selected service's in-process router client. Registration
runs before a caller exists. For a service requiring an actor, resolve the
caller in trusted launcher context or native request middleware and pass the
verified identity in the service invocation. Ignore claims in tool arguments.

### Select a reader or a writer

When only the transport changes, keep one catalogue and choose a launcher.
When two processes need different tools or providers, select the occurrences
each one runs. Here the reader uses the date service. The writer allocates
booking numbers in memory. Restarting the writer resets its counter.

In `calendar.ts`, replace the block from `const app` up to, but excluding,
`export function launch` with the following code. In `defineEntrypoint`,
replace the shorthand `profile,` with `profile: selectedProfile,`.

```ts
import { requireResource } from "@habitat-ai/sdk/runtime/resources";

const bookings = defineRuntimeResource<"bookings", { reserve(): number }>({
  id: "bookings", title: "Bookings", purpose: "Allocate a booking number",
});
const access = requireResource({ resource: bookings, reason: "Reserve a slot" });
const counter = defineRuntimeProvider({
  id: "counter", title: "In-memory bookings", provides: bookings, requires: [],
  build: () => {
    let next = 0;
    return providerFx.acquireRelease({
      acquire: providerFx.succeed({ reserve: () => ++next }),
      release: () => providerFx.succeed(undefined),
    });
  },
});
const writerProfile = defineRuntimeProfile({
  id: "writer", providers: [providerSelection({ provider: counter })],
});
const edits = Toolkit.make(Tool.make("reserve_slot", {
  success: Schema.Struct({ booking: Schema.Number }),
}));
const editor = defineServerMcpPlugin({
  capability: "calendar", instance: "writer", services: {},
  resourceRequirements: [access],
  register({ resources }) {
    const handlers = edits.toLayer({
      reserve_slot: () => Effect.sync(() => ({ booking: resources.get(access).reserve() })),
    });
    return McpServer.toolkit(edits).pipe(Layer.provide(handlers));
  },
});

const app = defineApp({ id: "calendar", plugins: [calendar, editor] });
const processes = defineProcessCatalog({
  reader: {
    id: "reader", roles: ["server"], harness: "mcp",
    pluginIdentities: [{ pluginId: calendar.id }],
  },
  writer: {
    id: "writer", roles: ["server"], harness: "mcp",
    pluginIdentities: [{ pluginId: editor.id, instance: "writer" }],
  },
});

const launches = {
  reader: { process: processes.reader, profile },
  writer: { process: processes.writer, profile: writerProfile },
};
const { process: server, profile: selectedProfile } = launches.reader;
```

Use either launcher below. The reader lists only `read_date`. Calling
`reserve_slot` directly must fail. Switch `launches.reader` to
`launches.writer` and restart. Only `reserve_slot` appears, and the first
call returns booking 1. To test the dependency boundary, give the writer
the reader's profile. Startup must fail because it lacks `bookings`.

Omit `pluginIdentities` to run all app members in the declared roles.
An empty list selects none and keeps process-owned resources. An MCP
harness still requires one catalogue. Each identity must resolve once in
the app and belong to a declared role. An omitted instance selects only
the unnamed occurrence. For CLI processes, verify both command help and
dispatch. Check caller permissions and bundle contents independently.

If the writer's code or data must stay off the reader's machine, use
[separate builds from one app](https://github.com/rawr-ai/rawr-hq-template/tree/main/packages/core/sdk/test/fixtures/restricted-build).
The example checks both entrypoints against the complete app, then uses Bun
to include only the selected members. It checks scripts, lazy chunks, source
maps, external imports and copied files before treating a build as ready.

### Launch over stdio

Save this as `stdio.ts`. Have a local MCP client launch `bun stdio.ts` from
the package directory. Reserve stdout for protocol frames. Habitat sends
default Effect logs to stderr. Application code must also keep custom logs,
banners and direct writes off stdout.

```ts
import { NodeStdio } from "@effect/platform-node";
import { launch } from "./calendar";

const closed = Promise.withResolvers<void>();
const close = () => closed.resolve();
process.on("SIGTERM", close);
process.on("SIGINT", close);
const started = await launch({
  kind: "stdio",
  stdio: NodeStdio.layer,
  onClose: close,
});
await closed.promise;
await started.stop();
```

This dedicated launcher keeps its signal handlers until exit. A supervisor
can forward a termination signal and send another while closing the child.
Both signals and EOF resolve the same promise, so the launcher calls
`stop()` once and can finish releasing providers. Keep process signal handling
in the entrypoint when embedding the server in a larger host.

EOF interrupts active work by default. Use `onStdinEnd: "drain"` when the
caller expects finite in-flight operations to complete.

### Launch over guarded Streamable HTTP

Save this as `http.ts`. For a local check, supply a private, nonempty
`MCP_LOCAL_TOKEN` in the environment and run `bun http.ts`. Send the client
to the printed loopback URL with `Authorization: Bearer <token>`. This
single-user example grants only access to the calendar.

```ts
import { launch } from "./calendar";

const token = process.env.MCP_LOCAL_TOKEN;
if (!token?.trim()) throw new Error("Set MCP_LOCAL_TOKEN before starting.");
const closed = Promise.withResolvers<void>();
const close = () => closed.resolve();
process.on("SIGTERM", close);
process.on("SIGINT", close);
const started = await launch({
  kind: "http", hostname: "127.0.0.1", port: 0, path: "/mcp",
  maxRequestBodySize: 1024 * 1024,
  admit: (request) =>
    request.headers.get("authorization") === `Bearer ${token}`
      ? true
      : new Response(null, { status: 401 }),
  onListening: (url) => console.error(url.href),
});
await closed.promise;
await started.stop();
```

The HTTP host checks the path, Host and Origin before calling `admit` for
every eligible request, including discovery. Returning `true` forwards the
request without a caller. A returned `Response` ends it. The default accepts
the listener's own Host and requests without an Origin. Use exact
`allowedHosts` and `allowedOrigins` for a trusted ingress. This example limits
request bodies to 1 MiB. Omit the option to use Bun's default. Subscriptions
are disabled.

### Share the calendar with a local trigger

To serve requests and refresh state in one process, start with the original
`calendar.ts` and its guarded HTTP launcher. Copy the [local example](#run-a-service-when-local-state-changes)
from `const changes` through the declaration of `refresh` into `calendar.ts`
before `const app`. Add `Queue` to the Effect import. Keep one `today` service
and one `useService` import. Replace `const app` and the process catalog with
the following declarations.

```ts
import { defineServerLocalPlugin } from "@habitat-ai/sdk/plugins/server/local";
import { createLocalHarness } from "@habitat-ai/sdk/runtime/harnesses/local";

const app = defineApp({ id: "calendar", plugins: [calendar, refresh] });
const { server } = defineProcessCatalog({
  server: { id: "server", roles: ["server"] },
});
const local = createLocalHarness({ id: "local" });
const shared = defineRuntimeProfile({
  id: "shared", providers: profile.providers, harnesses: [local.id, "mcp"],
});
```

In `launch`, use `profile: shared` in `defineEntrypoint`. Replace its
`startApp` call with this one. The profile selects both harness IDs.
The registrations supply their implementations.

```ts
return startApp(entrypoint, {
  sources: { appRoot: import.meta.dirname },
  integrations: [
    { surface: "server/mcp", harness },
    { surface: "server/local", harness: local },
  ],
  finalization: { policy: "waitForNativeStop", deadlineMs: 5000 },
});
```

Run the same `http.ts` and keep its shutdown wait. The two simulated changes
exercise the local handler without closing the listener. Both handlers use
`useService(today)` with the same construction choices under `server`, so
they share one service and its locks. Each binds its own invocation inside
the handler. A different service instance or a separate process would have
its own locks. For a live app, connect a real producer and replace the
two-read demonstration with your update operation.

### Pass a verified HTTP caller to a tool

The single-user launcher needs only an access decision. When handlers need
a principal, bind the application's Effect key once. The following variant
protects the original reader catalogue over HTTP. Add this to `calendar.ts`
before `const tools`.

```ts
import { mcpHttpCaller } from "@habitat-ai/sdk/plugins/server/mcp";
import { Context as Services } from "effect";

export class Caller extends Services.Service<Caller, {
  readonly actor: string;
  readonly canRead: boolean;
}>()("calendar/Caller") {}

export const http = mcpHttpCaller(Caller);
const visible = McpServer.visibility(() => Effect.map(Caller, (caller) => caller.canRead));
```

Add `dependencies: [Caller]` to the options for `Tool.make("read_date", …)`.
Replace the return statement in `register` with this one.

```ts
return McpServer.toolkit(tools).pipe(
  Layer.provide(visible.combine(http.middleware).layer),
  Layer.provide(handlers)
);
```

In `http.ts`, import `Caller` and `http` alongside `launch` and replace the transport's
`admit` field with the following. This example maps a single local credential
to a reader. In a hosted app call your verifier here and pass it `signal` so
it can cancel pending I/O on disconnect or stop.

```ts
admit: http.admit((request, signal) => {
  signal.throwIfAborted();
  if (request.headers.get("authorization") !== `Bearer ${token}`)
    return new Response(null, { status: 401 });
  return Caller.context({ actor: "local-reader", canRead: true });
}),
```

Set `canRead` to `false` and restart. The authenticated client should see an
empty list and fail on a direct call. All eligible HTTP requests go through
admission, including initialization and session deletion. A session ID
carries no authority. Only the selected key crosses into the request.
The helper refuses a missing binding even when that key has a default.

The date service needs no actor. For a service with an actor in its invocation
schema, read `const { actor } = yield* Caller` inside the tool and call
`clients.records.withInvocation({ invocation: { actor } })`. The service
checks its own grants. The [runnable example](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/test/fixtures/mcp-runtime.ts)
uses this pattern, checks overlapping calls, and provides a trusted local
identity instead for stdio. Keep tool arguments and tokens out of that
identity. Global MCP middleware tracks work during shutdown and supplies no
authentication. For OAuth, serve [public metadata and challenges](https://github.com/rawr-ai/rawr-hq-template/blob/main/docs/system/plugin-invocation.md#protect-an-http-endpoint)
at the public ingress and the protected endpoint respectively.

### Verify the client and deploy

Use a client that supports the configured `2026-07-28` revision. List tools,
check that `read_date` advertises an object output schema and call it with
`{}`. Expect `structuredContent.date` in UTC. On HTTP, also check that a
request with no credential gets 401 before discovery or execution.

With `@modelcontextprotocol/client@2.6.0`, pass
`{ versionNegotiation: { mode: "auto" } }` as the second argument to
`new Client`. Both launchers also accept an explicit
[`2026-07-28` pin](https://ts.sdk.modelcontextprotocol.io/v2/protocol-versions).
The client's default `2025-11-25` handshake fails against the example.

For a client that requires that handshake, add `McpProtocol.v2025_11_25`
after `McpProtocol.v2026_07_28` in the harness's `protocols` array. This
enables stateful sessions for the older revision. Authenticate each HTTP
request, including DELETE. Set `allowSessionTermination: true` only when
your policy authorizes session termination. Otherwise DELETE returns 405
and the client can close locally while its session remains on the server.

Check `isError` before consuming structured success. Effect's default toolkit
can return a declared failure as text with `website.effect/toolError`
metadata and no `structuredContent`. A typed Effect client can inspect the
`ToolError` result. Keep private fields out of the failure schema.
With `failureMode: "return"`, Effect can serialize every declared field
into a text block, including fields omitted from an Error's message.
The result still reports a tool error. When clients require an explicit
error object, use the
[native server result API](https://effect.website/docs/v4/api/effect/ai/McpServer)
and test that contract. Arbitrary text need not be JSON.

| Feature | Verified with Effect 4.2.2 and Bun 1.5.0 |
| --- | --- |
| Tools | Discovery, invalid input, structured success, declared failure and interrupted work on stdio and HTTP with MCP `2026-07-28` |
| TypeScript client 2.6.0 | Calendar discovery and calls on both transports with automatic negotiation, the July 2026 pin and the optional November 2025 handshake. HTTP session termination leaves a sibling session usable. |
| Resources | Native skill discovery and skill resource reads over HTTP with the skills extension enabled |
| Prompts and sessions | No prompt, subscription or resumable session guarantee. This example needs none of them. |
| Lifecycle and diagnostics | Readiness and liveness for the mounted listener, HTTP drain, EOF interruption, stderr logging and ordered provider release. Collector delivery requires independent verification. |
| Another server in the same process | Elysia API and MCP on separate listeners shared one provider. A shared port requires a separate integration. |

| Target | Operator responsibility |
| --- | --- |
| Local process | Supervise the stdio child or restrict loopback access. Supply trusted local identity. |
| Self-hosted HTTP | Assign a deployment identity, configure a stable private address, enforce TLS at ingress, validate credentials and grants, and limit request size and duration. |
| ChatGPT tunnel | Run the [official outbound client](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) separately against a private target. Verify connector authentication, negotiated revision, discovery and a permitted call through the actual connector. |

The tunnel changes reachability. Keep authorization at the target. A different
endpoint alone cannot isolate private tools, code or a stateful writer.
Use separate application selections and artifacts when those must differ.
The [transport fixture](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/test/fixtures/mcp-runtime.ts)
covers local stdio and loopback HTTP. Qualify other clients, additional
protocol revisions and live connectors separately.

### Test a private HTTP server through a local proxy

Import `@habitat-ai/sdk/testing/mcp` from a test using an SDK build that
exports it. Supply the absolute path of a trusted full OpenAI
[`tunnel-client`](https://github.com/openai/tunnel-client/blob/v0.0.23/docs/development.md#mcp-tunnel-proxy-test-patterns)
and the running listener’s `URL`. Use plain HTTP on `127.0.0.1` with a
nonzero port and a simple path. Omit credentials, query strings, fragments
and commas. Keep tokens in your test requests. The helper never installs a
binary or signs in.

```ts
import { withOpenAiMcpProxy } from "@habitat-ai/sdk/testing/mcp";

// check uses the same requests and application assertions on both routes.
async function compare(executable: string, endpoint: URL, check: (url: URL) => Promise<void>) {
  await check(endpoint);
  await withOpenAiMcpProxy({ executable, endpoint }, check);
  await check(endpoint);
}
```

The [runnable example](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/test/fixtures/mcp-proxy.ts)
uses a Habitat HTTP harness and disables redirects. It checks discovery,
the exact tool list, a 401 without dispatch and a successful call before,
during and after the proxy scope. Run it from the repository after the SDK
build with `bun packages/core/sdk/test/fixtures/mcp-proxy.ts /absolute/path/to/tunnel-client`.
The native client can make anonymous probes during startup. Count dispatches
around the specific refusal. Keep the original OAuth audience, grants and
server lifetime in your application. Only the transport URL changes.
The local proof covers POST via `dev proxy` with v0.0.23. Verify session
termination directly and qualify live authentication and hosted connectors
separately.

The helper starts the proxy with a private home, temporary directory and
environment. It reads up to 16 KiB of multiline `--print-json` output
without a connection file and checks the distinct loopback port and
per-run tunnel path. Set `startupTimeoutMs` to override the 15-second
startup deadline. Success requires a clean exit after the callback. The
helper preserves a callback failure even if shutdown fails. Passing a
`signal` stops the proxy on abort. Pass it to your own requests as well,
since an outstanding callback can keep running after cancellation.

For a supervised test runner, supply `launch(argv, options)`. Forward the
arguments and isolated options unchanged. The launcher owns stdin and must
forward SIGTERM, escalate if needed and resolve `exited` only after reaping
its child. The callback’s second argument is the launcher PID. The default
launcher stops its direct child and escalates after five seconds. If the
runner itself can be killed abruptly, use an external supervisor with a
parent-death lease and arrange outer cleanup of the scratch directory.
SIGKILL prevents JavaScript cleanup from running.

A caller can stop waiting while the service continues. An explicit
[command deadline](https://github.com/openai/tunnel-client/blob/v0.0.23/docs/protocol.md#response-timeout)
can interrupt the upstream HTTP request. For a shared stdio child it can
instead discard a late reply. Check the outcome of an uncertain write with
the service before retrying.

To roll back, stop routing new calls, detach any connector, await the
entrypoint's `stop()` and restore the previous application artifact and
its pinned dependencies. Verify its listener and grants before restoring
traffic. A finalization deadline reports a delay while cleanup continues.

## Decide who owns cleanup

Keep `providerFx.acquireRelease` inline for one provider, as in the generated
dictionary. If several providers in one package repeat the same empty release,
put this helper in a private module in that package. It preserves the acquired
value type and the acquisition error type.

```ts
import { providerFx, type ProviderFx } from "@habitat-ai/sdk/runtime/providers/effect";

export function withoutProviderCleanup<A, E>(acquire: ProviderFx<A, E>) {
  return providerFx.acquireRelease({
    acquire,
    release: () => providerFx.succeed(undefined),
  });
}
```

For example, import the helper in the clock provider and replace just its
`build` function with `() => withoutProviderCleanup(providerFx.succeed({ now }))`.
Keep the provider ID, the original `clock` descriptor and the app's selection.
Keep the full plan if it carries `policy` or `telemetry`, or if the provider
owns a handle it must close on rollback or shutdown.

### Cancel a pending start

Keep the controller at the entrypoint. Pass its signal to `startApp` and await
the same promise after requesting cancellation. If activation wins, use the
returned handle to stop the running process.

```ts
import { isStartAppAbort, startApp } from "@habitat-ai/sdk/app";

const owner = new AbortController();
const starting = startApp(entrypoint, { ...options, signal: owner.signal }).catch(
  (error: unknown) => {
    if (!isStartAppAbort(error) || error.additionalFailure) throw error;
  }
);

async function shutdown() {
  owner.abort();
  const live = await starting;
  await live?.stop();
}
```

The promise settles after Habitat has joined pending work and cleanup. A
failure observed before cancellation keeps its original identity. If
cancellation wins, `isStartAppAbort` identifies the rejection, even when
another library also uses the name `AbortError`. Its `additionalFailure`
flag reports a separate failure Habitat observed during startup or cleanup.
It carries no underlying cause or signal reason.

A provider that can interrupt a read opts into `policy.acquire.interruptible`
and forwards the **Effect** signal to the read. Here a file read returns text and leaves no open lease.

```ts
import { readFile } from "node:fs/promises";
import { providerFx } from "@habitat-ai/sdk/runtime/providers/effect";

const plan = providerFx.acquireRelease({
  acquire: providerFx.tryPromise({
    try: signal => readFile(path, { encoding: "utf8", signal }),
    catch: () => ({ _tag: "InitialStateReadFailed" }) as const,
  }),
  release: () => providerFx.succeed(undefined),
  policy: { acquire: { interruptible: true } },
});
```

By default, acquisition stays protected until the value and its release are
registered. A slow protected acquisition or native mount can delay shutdown.
A provider owns anything it creates before it returns a value. If an
interrupted read needs partial cleanup, join it in a finalizer such as
`Effect.onInterrupt` from `effect`. A detached promise can outlive the start and
its failure cannot be reported by Habitat.

### Defer construction until the value is needed

`providerFx.succeed(make())` evaluates `make()` immediately. Inside `build`,
that call runs when the selected provider builds its plan. To defer it until
acquisition, use [`Effect.sync(() => make())`](https://effect.website/docs/v4/getting-started/creating-effects)
from `effect` for work that cannot throw. For fallible work, use
`providerFx.tryPromise` with a typed failure, as in the date formatter above.

### Close a child process inside the operation that starts it

A provider can supply a reusable [native spawner](https://effect.website/docs/v4/api/effect/process/ChildProcessSpawner).
Start each child in the operation's own [`Effect.scoped`](https://effect.website/docs/v4/resource-management/scope).
Drain stdout and stderr concurrently, applying a separate byte limit to each
before decoding. Set a deadline. Let the scope reap the child on completion,
overflow, timeout or interruption. The spawner stays available for other calls.
Keep arguments and payloads out of diagnostics. Never replay a write whose
outcome is uncertain.

## Ownership boundary

The service, resources, concrete providers, runtime-schema adapter, and cold
runtime-definition, including plugin declarations, remain private workspace
implementation owners. The SDK bundles their code and
declarations behind its qualified public surfaces, so consumers install and
import only `@habitat-ai/sdk`; private package identities are not part of the
published runtime or type interface. Third-party libraries remain ordinary
dependencies.

The application profile selects the provider; the process owns acquisition and
release. A service or plugin does not install its own exporter, replace the
request runner, or decide when the process shuts down. The SDK is not a
workspace policy client, package manager, or retained store.

[habitat-pack.json](habitat-pack.json) groups each blueprint id with the
exact versions the SDK ships. Version 1 resolves from
`dist/blueprints/<id>/blueprint.toml`. Later versions resolve from
`dist/blueprints/<id>/versions/<version>/blueprint.toml`. The CLI reads
only the declared members and checks their identities and assets.

Protocol 2 adds the permitted locations once per kind. A `*` matches one
path segment. For example, a resource at `resources/words` and a provider at
`resources/words/providers/dictionary` each need their own `habitat.toml`.
The provider's `providers/*` root is relative to the resource. Their versions
remain independent. A tooling group grants no production location.

Upgrade the CLI and SDK together. Keep valid project manifests unchanged.
Run `habitat resolve --placement --json` to see location issues without
running the rule suite. Run `bun run check` to verify the workspace.

### Service authoring and oRPC upgrades

Run `habitat resolve --json` from the governed workspace to see the rules
and remediation for the version selected in the service’s `habitat.toml`.

### Migrate a service and its consumers to version 11

Upgrade the CLI and SDK together. The CLI's Nx migration recognizes the
generated greeting on `service@5`, `service@8` and `service@9`. If you
selected `service@10` yourself or the migration reports a changed file,
keep your edits and follow the steps below. No released generator selected
version 10.

For a custom service, check every `sealService` call in `src/client.ts`,
including private dependencies and factory returns. Update the managed
clients with the SDK even if the owner still selects an old policy.

Use named value imports from `@habitat-ai/sdk/service` and call `sealService`
directly. Remove explicit type arguments from `defineService` so TypeScript
infers the dependencies from its input. Keep `router`, `defineService` and
`sealService` bound to their imports. If a factory takes a field named
`router`, destructure it as `{ router: host }` so `router` still refers to
the service’s final operations.

- For a full managed client, replace `{ contract, construct }` with
  `{ view: router }`. Use the completed private router after its last guard.
  Keep the definition, service ID, dependency bindings and any direct factory.
- For restricted clients, replace the contract subset and factory with
  [one inline view per client](#give-managed-callers-different-operations).
  Move each selection into the call, preserving the original paths, for
  example `view: { greeting: { greet: router.greeting.greet } }`.
  Using the full router here would grant additional operations.
  Remove unused subset variables, constructor helpers and native imports.
  Keep `createRouterClient` if the direct factory still calls it.
- Move stable adaptations into `project` and caller snapshots into
  `captureInvocation` only [where needed](#choose-who-calls-the-service).
  Delete the hand-built `withInvocation`, `clients.bind` and native options
  forwarding. Remove `ServiceClientAssembly` imports and references to
  `ServiceConstructorInput<D>["clients"]`. The projection receives only
  ready dependencies, scope and config. If the old constructor populated
  `provided`, move stable capabilities into `deps` and populate per-call
  values in middleware.

For versions 1–7, update public exports and callers together.

1. Keep `contract` inside the service. Remove exports of `contract`, `Contract`,
   the raw definition, routers, private schemas and module DTOs from
   `src/client.ts`. Remove alternate barrels and package entrypoints.
   [Type the direct caller’s options](#type-the-options-for-a-direct-caller).
   For a host implementation,
   [name the required port](#name-a-capability-the-host-supplies).
2. Call `useService(greetingService)` in a plugin or
   `serviceDep(greetingService)` in a sibling service. Let TypeScript infer
   the selection. For an exported plugin, [annotate the service map when needed](#export-a-topic-another-package-can-typecheck)
   with `ServiceUse<typeof greetingService>`.

   Remove `ServiceContractOf` imports from `@habitat-ai/sdk/service`,
   `@habitat-ai/sdk/plugins/server` and `@habitat-ai/sdk/plugins/async`.
   The sealed handle no longer exposes `.contract`, `.definition` or
   `.construct`. Use `.serviceId` for identity. For a handle type `Play`,
   replace `ReturnType<Play["construct"]>` with
   `ServiceClients<{ play: ServiceUse<Play> }>["play"]`. Import both
   client types from `@habitat-ai/sdk/service`.

   For a direct caller, derive a result from the callable client.

   ```ts
   import type { Client } from "@fixture/greeting-service/client";

   type Greeting = Awaited<ReturnType<Client["greeting"]["greet"]>>;
   ```

3. Declare each transport's own input, output and errors. Select which
   fields to forward and which results to expose. Adding a private service
   field must not expand a caller's authority. If two owners share a value
   independently of the operation, import it through an explicit package
   interface. Keep service policy and persistence decisions with the owner.

#### Check the migration

Set `blueprintVersion = 11` in the service's `habitat.toml`. If the package
exports managed services, pin `@orpc/client` directly at the same exact
version as `@orpc/contract`. For a manually converted greeting, align the
SDK pins in the service, topic, resource and app, and the CLI pin in the app.
Refresh the lockfile with `bun install`.

Run `habitat resolve --json`. If the workspace tracks
`scripts/habitat/required-policy.json`, run
`bunx nx generate @habitat-ai/cli:review-policy --dry-run`. Inspect each
changed owner and rule before repeating the command without `--dry-run`.

If Nx stopped for manual conversion, rerun the saved migration plan.
The greeting migration leaves a version 11 selection unchanged.
Build the service and typecheck callers
against the emitted declarations. Run `bunx nx run <project>:check` and `habitat check --owner <project> --json`.
Confirm that `service_v11_client_lineage` and `service_v11_public_face` were
evaluated and passed. Call each restricted client without the other
provider and verify the expected operations and refusals. To roll back,
restore the prior CLI and SDK pins, lockfile, source, owner selections and
reviewed policy together.

A plain native `.handler(...)` needs no bridge import. For an Effect handler,
put `import "@habitat-ai/sdk/plugins/server/effect";` once in
`src/service/impl.ts` and author the operation with the patched native
`.effect(...)`. Do not import the underlying vendor extension or its runner
from the service. Use `habitat check --owner <project> --json` and confirm the
selected bridge rule was evaluated (for example, `service_v11_effect_bridge`). The package includes the
[service@5 rule](dist/blueprints/service/versions/5/components/funnel/effect-bridge.md),
[service@6 rule](dist/blueprints/service/versions/6/components/funnel/effect-bridge.md),
[service@7 rule](dist/blueprints/service/versions/7/components/funnel/effect-bridge.md),
[service@8 rule](dist/blueprints/service/versions/8/components/funnel/effect-bridge.md),
[service@9 rule](dist/blueprints/service/versions/9/components/funnel/effect-bridge.md),
[service@10 rule](dist/blueprints/service/versions/10/components/funnel/effect-bridge.md)
and [service@11 rule](dist/blueprints/service/versions/11/components/funnel/effect-bridge.md).

### Other blueprint guarantees

The selected SDK package owns each reusable definition, version, runner asset,
and its policy-pack provenance. A repository remains the authority for its own
`habitat.toml` instances and qualified overlays; installing the package does
not select an instance or create an application. The Habitat workspace's exact tracked
authoring copy is inert during resolution, while a different local definition
at the same identity is rejected as drift.
Each member path locates one immutable, complete definition and runner-asset
closure. A version neither inherits nor traverses assets from another version.

Habitat itself selects `runtime-schema@1` for its private schema adapter and
`terminal-sdk@1` for the public distribution. Using the SDK in an application
requires neither selection. Import the schema API from
`@habitat-ai/sdk/runtime/schema`.

`runtime-bootgraph@1` and `runtime-compiler@1` preserve their original private
structure closures. Their selected complete version-2 successors admit closed
owner-local TypeScript helper and proof subdirectories. Every compiler and
bootgraph version remains asset-only: membership creates no implementation
bundle, public face, or SDK source/build edge.
`runtime-definition@1` preserves the immutable original cold definition
closure. `runtime-definition@2` independently closes the provider-plan
authoring owner and its behavior proofs, without inheritance, fallback, or
cross-version assets. Selected `runtime-definition@3` preserves that contract
while admitting closed owner-local TypeScript helper and proof subdirectories.
`runtime-derivation@1` preserves the topology-only predecessor closure.
`runtime-derivation@2` independently closes the complete derivation owner and
its behavior proofs, without inheritance, fallback, or cross-version assets.
Selected `runtime-derivation@3` preserves those contracts with the same closed
helper and proof grammar. Every predecessor remains byte-immutable.

Each selected definition exposes only its required `project` anchor.
Source-specific structure scopes carry blueprint-owned `src/**` relative
paths; a caller-authored `source` binding is rejected as an unknown root role.
The SDK build copies and hashes thirteen blueprint directories through the manifest-listed
build inputs, including the private `runtime-substrate-effect@1` provisioning
law. SDK integration tests consume compiler, bootgraph and substrate source;
their test-source edges do not add production entrypoints or public APIs.

`resource@1`, `resource@2`, and `resource@3` include the provider-neutral Effect failure law
promoted from the Magic Migration evidence at commit
`8f40bdff34dde18680352a9b91ce7b953c385942`. Only its generic Grit semantics
ship. `resource@1` and `service@1` preserve their `habitat-cli-v0.5.13`
definition and runner-asset bytes. Their complete version-2 successors change
only version and rule identity plus Grit acquisition, narrowing subjects to the
declared `rootPatterns`; no instance or generated staging data is part of either
closure.
