# Call services across processes

## Call a managed service over internal HTTP

The request supplies a name to greet. Middleware verifies the session and
binds its actor to the [preview client](author-service.md#give-managed-callers-different-operations).
The service checks the actor’s current permission each time it runs.
For the Fetch link, use `origin: endpoint.origin` for the listener and
`url: api.routeBase` for the path (`/internal`). Passing the absolute URL
as `url` fails typechecking with this oRPC version.

Save this standalone example as `internal.ts`. It uses an ephemeral bearer
token and two in-memory stores so you can revoke permission independently
of the session. In an app, import your sealed service and use your session
verifier on `context.request`. Keep the actor out of the request body.

```sh
bun add --exact @habitat-ai/sdk@0.49.0 elysia@1.4.34 effect@4.2.2 typebox@1.4.9 \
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
and unmatched paths too, [protect the listener](websockets.md#protect-a-private-listener)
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

To [open the app from the Mac menu bar](mac-menu.md), keep this listener
and use `runMacMenu` in the installed helper. Keep `startApp` for ordinary
server launches.

The [standalone example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/web-native/web-rpc.ts)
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
