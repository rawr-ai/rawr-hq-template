# Use a service from a browser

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
[Effect extension](author-service.md#customize-a-generated-service). Your `verifySession`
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

The [standalone fixture](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/test/fixtures/server-websocket.ts)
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
