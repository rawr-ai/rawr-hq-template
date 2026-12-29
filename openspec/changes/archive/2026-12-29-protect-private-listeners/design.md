## Context

Procedure checks miss the separate document GET. A check at procedure
return also misses expiry during encoding. The listener controls both
handoffs. Only the app knows which sources and leases it accepts.

## Goals / Non-Goals

Keep the existing server, Elysia routing, native oRPC encoding and Bun
send path. The app owns source verification, time and withdrawal. The
service authorizes writes and recovers durable outcomes. This change adds
no identity layer, idle timer, peer registry, router or custom sender.

## Decisions

**Use the existing split at the listener.** A minimal private HTTP host
with an application verifier needs only the following declaration.

```ts
import { createElysiaHarness } from "@habitat-ai/sdk/runtime/harnesses/elysia";

const host = createElysiaHarness({
  id: "assets",
  hostname: "127.0.0.1",
  port: 3000,
  publicDocument: false,
  admitHttp: verifySource,
});
```

The app checks the original request, including method, query and source,
without consuming its body. It can allow navigation without Origin. A
Response ends dispatch. Only true proceeds. On a host with sockets,
classify upgrades first. The plugin's `webSocket.admit` can reuse the
app's verifier after native handshake checks. No request needs both hooks.

**Keep the last check next to compiled fetch.** On Bun 1.5.0 and Elysia
1.4.34, both async [onRequest](https://elysiajs.com/essential/life-cycle)
and a fetch wrapper checked the fixed document, wildcard and misses once.
Both preserved a 403, seven binary bytes and five application headers.
Resolve admission and immediately queue stop as a microtask. The async
hook allowed the request, stop began, then the document handler ran.
The wrapper entered the handler before stop began. Both had approved the
request. The wrapper keeps the last abort check and handoff synchronous
without depending on how Elysia resumes routing.

**Join pending checks.** With a verifier held after TCP disconnect,
Bun's `stop(false)` settled before that verifier finished in both cases.
Use one listener lifetime for HTTP and upgrades. Close intake, signal
verification from disconnect or stop, and retain the work through
cancellation of any late response. Join it even on native stop failure.
The existing drain still owns admitted work and deadlines.

**Separate publication from ownership.** Check the selected routes before
binding even when publication is disabled. Use a document declaration
when discovery is wanted. Remove HTTP admission only if every HTTP route,
including discovery and misses, can proceed without that source decision.

**Select one authority.** Behind a proxy, configure the public origin
and require the proxy to preserve Host. The original test fixture replaced
Host with `localhost`. That suggested a separate override, which would
leave the listener unable to check the browser's original authority.
[Tailscale Serve v1.106.7](https://github.com/tailscale/tailscale/blob/v1.106.7/ipn/ipnlocal/serve.go#L944-L949)
preserves Host for TCP backends. Its rewrite applies to Unix sockets.
This listener binds a hostname and port. Revisit an override only if a
supported deployment demonstrates an unavoidable rewrite and identifies
where the public authority is checked.

For direct loopback on `127.0.0.1` or `::1`, select
`webSocket: { origin: "listener" }` when the port is assigned at bind.
Compare Origin and Host with this mount's native URL at upgrade time.
Neither request headers nor the observer's URL copy can set policy.

**Keep evidence local.** When setup needs verified data beyond the caller,
return one verified address as a `handoff` string alongside `caller`.
Capture the string once and clear it from the connector as `open` takes
it. A string needs no object copying or new schema. Omit it when the
caller suffices. Omit setup entirely when the peer needs no scoped
state. The plugin chooses the resulting connection
value. No live control belongs in the caller snapshot.

**Check delivery after encoding.** A delayed timer leaves a live peer
past expiry. Use `canSend(connection)` for a synchronous decision against
the app's current state. Recheck the peer after the callback because it
can withdraw itself. Keep that first close. A false decision or missing
binding closes with 1008. A thrown or invalid result closes with 1011.
Early errors also require a usable binding. Omit the predicate when
explicit withdrawal alone defines the end of delivery.

**Measure one envelope at a time.** Raise `maxReplyBytes` for larger
replies without admitting larger requests. Omit it for symmetric budgets.
Call slots and native queued bytes control different resources.

## Risks / Trade-offs

A verifier that ignores cancellation can delay provider release.
Local processes can supply matching headers, so the app still verifies
the source. A decision to suppress a reply cannot reverse a committed write
or recall a queued frame. Recover by receipt before considering a retry.
