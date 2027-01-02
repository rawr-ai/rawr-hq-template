# Offer a service as an MCP tool

## Serve a service over MCP

Give an MCP client one tool called `read_date`. It calls the same date service as the local example.

### Declare the catalogue once

Save [calendar.ts](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/examples/calendar.ts) and **one launcher** side by side at the project root. Run all commands there. The catalogue file defines `launch`. Run the launcher to start the server.

The installed SDK also contains these files in `dist/examples/`. Use Bun 1.5.0.
Choose an MCP client that supports the `2026-07-28` revision.

```sh
bun add --exact @habitat-ai/sdk@0.49.0 effect@4.2.2 \
  @orpc/server@2.0.0-beta.54 @orpc/contract@2.0.0-beta.54 @orpc/effect@2.0.0-beta.54
```

The catalogue binds the service inside each call. Here is the relevant part of `calendar.ts`.

```ts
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

Use `stdio.ts` or `http.ts` below. The reader lists only `read_date`. Calling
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
[separate builds from one app](https://github.com/rawr-ai/rawr-hq-template/tree/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/restricted-build).
The example checks both entrypoints against the complete app, then uses Bun
to include only the selected members. It checks scripts, lazy chunks, source
maps, external imports and copied files before treating a build as ready.

### Launch over stdio

Save [stdio.ts](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/examples/stdio.ts). Add the platform’s stdio layer.

```sh
bun add --exact @effect/platform-node@4.2.2
```

Have your local MCP client run `bun stdio.ts` in that directory. Reserve stdout for protocol messages. Use stderr for diagnostics. Closing the client's input to the server interrupts active work by default. EOF, SIGINT and SIGTERM all lead to one call to `started.stop()`.

This dedicated launcher keeps its signal handlers until exit. A supervisor
can forward a termination signal and send another while closing the child.
Both signals and EOF resolve the same promise, so the launcher calls
`stop()` once and can finish releasing providers. Keep process signal handling
in the entrypoint when embedding the server in a larger host.

EOF interrupts active work by default. Use `onStdinEnd: "drain"` when the
caller expects finite in-flight operations to complete.

### Launch over guarded Streamable HTTP

Save [http.ts](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/examples/http.ts). Set a private, nonempty `MCP_LOCAL_TOKEN` in the server environment before you run `bun http.ts`. The launcher prints a loopback URL to stderr. Use that exact URL and send `Authorization: Bearer <token>` on each request, including discovery. The single-user example accepts requests without an Origin and limits bodies to 1 MiB.

A missing or incorrect token returns 401 on the expected path and host. For 403, check that you used the printed host and that your client omitted Origin. Stop the launcher with Ctrl+C or SIGTERM and let it finish releasing providers.

The HTTP host checks the path, Host and Origin before calling `admit` for
every eligible request, including discovery. Returning `true` forwards the
request without a caller. A returned `Response` ends it. The default accepts
the listener's own Host and requests without an Origin. Use exact
`allowedHosts` and `allowedOrigins` for a trusted ingress. This example limits
request bodies to 1 MiB. Omit the option to use Bun's default. Subscriptions
are disabled.

### Attach MCP to an existing HTTP host

If your host can register a route, keep its listener and call the same
`launch` from `calendar.ts`. Save `dist/examples/http-handler.ts` from the
installed SDK next to the original `calendar.ts` and run `bun http-handler.ts`.
It sends Web requests in memory, so you can try it without opening a port.
Expect `401` without a credential and `read_date` with one. After
`await started.stop()`, the host returns `404` for `/mcp` and still answers
`ok` on `/health`.

Use your host's route table and verifier in place of the example's
`routes` and `admit`. Install the route synchronously. If the path is
occupied, leave the existing route intact. Return a function that removes
only the registration you installed.

```ts
const started = await launch({
  kind: "http-handler",
  path: "/mcp",
  attach({ path, handle }) {
    if (routes.has(path)) throw new Error(`Route already in use: ${path}`);
    const route: Route = (request) => handle(request, { admit });
    routes.set(path, route);
    return () => {
      if (routes.get(path) === route) routes.delete(path);
    };
  },
});
```

Check the request authority and Origin and enforce body size and concurrency
limits at your listener. Before admission, the handler rejects a different
path with `404` and any Origin outside `allowedOrigins` with `403`. By default
it accepts only requests without an Origin. Each request needs a decision,
including discovery. A verifier can return a refusal `Response`, allow the
request with `true` or [bind a caller](#pass-a-verified-http-caller-to-a-tool).
After stop, a retained handler returns `503` before admission.

Forward the original response stream with its status and MCP headers.
Let the host set the framing. When streaming, omit `Content-Length` and
wait for writable capacity before pulling another chunk. If you pump
the stream yourself, hold the work slot until the original reader
reaches EOF or cleanup finishes. On disconnect
or write failure, keep the **first** cancellation promise
(`cancelling ??= reader.cancel()`) and await it before releasing the slot.
A pending read can finish first. Receiving the advertised byte count or
calling `cancel()` again can also finish while work is still running.
Cancellation can reject `handle` or error a body already in flight.

### Share the calendar with a local trigger

To serve requests and refresh state in one process, start with the original
`calendar.ts` and its guarded HTTP launcher. Copy the [local example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/examples/calendar-local.ts)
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
exercise the local handler without closing the listener. Both handlers share the `today` binding, clock and formatter in `server`.
Each binds its own invocation. If writes need serialization, the service
must provide it. For a live app, [connect a real producer](local-triggers.md#use-a-real-event-source)
and replace the two-read demonstration with your update operation.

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
  readonly signal: AbortSignal;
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
  return Caller.context({ actor: "local-reader", canRead: true, signal });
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
checks its own grants. The [runnable example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/mcp-runtime.ts)
uses this pattern, checks overlapping calls, and provides a trusted local
identity instead for stdio. Keep tool arguments and tokens out of that
identity. Global MCP middleware tracks work during shutdown and supplies no
authentication. For OAuth, serve [public metadata and challenges](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/system/plugin-invocation.md#protect-an-http-endpoint)
at the public ingress and the protected endpoint respectively.

If your host already verified the caller, keep the same `Caller`, `http`
and visibility middleware. Inside the attached route, close over the
verified evidence for this request. Here the host also has a separate
deadline. Omit `signal: deadline` if `request.signal` already covers it.

```ts
return handle(request, {
  signal: deadline,
  admit: http.admit((_, signal) => {
    signal.throwIfAborted();
    return Caller.context({ actor: verified.actor, canRead: verified.canRead, signal });
  }),
});
```

Use the signal supplied to `admit` for work that should stop on disconnect,
deadline or unmount. Inside the tool, read it from `yield* Caller` and pass
it to the service call. The service must cancel and wait for any external
operation it starts. Interrupting a caller alone can leave that work running.

### Verify the client and deploy

If you tried the denial above, restore `canRead: true` and restart the
HTTP server. Use an authorized reader and a client that supports the
configured `2026-07-28` revision. List tools,
check that `read_date` advertises an object output schema and call it with
`{}`. Expect `structuredContent.date` in UTC. On HTTP, also check that a
request with no credential gets 401 before discovery or execution.

With `@modelcontextprotocol/client@2.6.0`, pass
`{ versionNegotiation: { mode: "auto" } }` as the second argument to
`new Client`. The stdio and HTTP launchers also accept an explicit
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
The [transport fixture](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/mcp-runtime.ts)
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

The [runnable example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/mcp-proxy.ts)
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
