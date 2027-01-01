## Context

The existing start path checks selected surfaces against integration
registrations, lowers each plan with its own adapter and mounts records for
the same descriptor together. The standalone Bun web host expects native
HTMLBundle modules or web Effects. The Elysia host already binds one Bun
listener, checks HTTP admission and dispatches internal procedures through
native oRPC. Running both hosts on the same port fails at the second bind.

## Goals / Non-Goals

Serve an existing browser build and internal RPC from the same process and
port. Keep the build usable on a static host. A CLI and a browser reaching
that port must encounter the same RPC handler and application policy.

Leave bundling, credentials, caller identity, discovery and permissions to
the application. Keep standalone hosts and the existing process and web
projection models. This change covers one root module and internal RPC.
It does not combine public APIs, WebSockets, web Effects or arbitrary
native listeners.

## Decisions

### Put the choice at the native listener

Expose `createWebRpcHarness` on the existing Elysia companion. Register the
same descriptor object for `web/app` and, when selected, `server/internal`
under one profile harness ID. Use existing adapters and one compiled request
path. A separate factory keeps web registration out of the server-only
type and public API and upgrade options out of this smaller host. Both
factories use the same private listener implementation.

A reverse proxy can provide one browser origin but requires another
listener. Handwritten file procedures can share a listener but bypass
the selected web projection.

### Bind the deployment to the selected root

Pair `web.plugin` with a deployment-relative file URL in `web.directory`.
Capture the plugin's capability, instance and root route identity at cold
configuration. Compare those facts with the lowered web record, including
the module loader by reference and the route ref's owner against the record's
plugin owner. Never call the loader. A pathname alone cannot distinguish
two owners of the same route. Keep host input separate from the portable
graph. The deployer owns the correspondence between the published bytes
and the build. A successful mount proves a valid handoff and readable entry,
without attesting to how the build was produced.

Use the existing web module handoff. Requiring a Bun HTMLBundle here would
change a portable deployment into a host-specific build. A new web surface,
build compiler or second route registry would duplicate selection.

### Decide ownership before dispatch

Apply configured HTTP admission once, including on misses. A refusal ends
the request. Preserve the original Request, cancellation and native response
for RPC. An unmatched RPC procedure still belongs to the listener's RPC
namespace. A web fallback after a failed lookup would serve HTML to clients
expecting a protocol response.

Set `rpcBase` from the internal plugin's `routeBase`. Check every selected
internal record against it and retain native checks for overlapping routes.
Deselecting RPC removes its registration and procedures. The host keeps the
base and its slash descendants reserved. Otherwise a web-only profile could
accept `/rpc/help` as a navigation and fail only when RPC returns. A fixed
`/rpc` convention would miss a renamed base and reserve unrelated paths.

Treat `/` and `/index.html` as one document. Additional navigation needs an
exact path in `web.navigation` and an HTML navigation request. Own the entire
`/assets` segment for asset lookup, including misses. Serve the published
assets directly. Inferring files from the entry or a Vite manifest can omit
a module worker. Apply `web.transformIndex` once during preparation and serve
the result privately with storage disabled. The disk artifact stays portable.

### Keep one lifetime

Use the Elysia listener's existing admission, health, address observation
and graceful stop. The native owner retains partial state until mount
succeeds. If the bound-address observer rejects, close the listener and
join cleanup before propagating the original error. After handoff, runtime
mounting owns stop order. A later startup failure uses ordinary reverse
stop. A second handle would allow one surface to release resources while
the other still uses them.

## Risks / Trade-offs

- A broad fallback turns a missing worker into a successful document.
  Exercise a lost worker with HTML accepted alongside a real worker reply.
- Path spelling can change which handler sees a request. Check conflicts
  before bind and test ambiguous requests against the native control.
- A socket can close while verification or stream cleanup still runs.
  Hold that work open in tests and check the order of provider release.

## Migration Plan

Existing deployments keep their hosts. Opt in through the installed SDK,
relocate the build away from source and qualify both clients on a real
listener. To revert, stop that listener and restore the previous deployment.
No data or build conversion is required.
