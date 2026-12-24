## Context

HAB-127 needs one page, one selected public plugin and overlapping browser
calls over one connection. In a published 0.26.4 app the existing API can
set an HttpOnly cookie, serve inline HTML bytes and call a selected service.
The upgrade returns 404. The descriptor already owns the listener, can mount
multiple selected surfaces and must drain before providers release.

## Goals / Non-Goals

Use the existing server role and service client binding. Give the browser a
typed unary client, a verifiable caller per connection and a signal per call.
Do not expose internal RPC, invent a request envelope, mirror the HTTP
router, add an app host or turn transport delivery into a domain receipt.

## Decisions

### Select operations explicitly

A public plugin can add `webSocket` with an absolute literal path, an
`admit(request, signal)` verifier and a `router` callback. The callback
receives a native oRPC builder with inferred caller, services, resources
and dispatchers. The API still describes public HTTP routes. The app
explicitly enables upgrades on its Elysia descriptor and selects the
browser origin and budgets. An unselected plugin stays cold. Each selected
occurrence travels with the existing private server source. Bind its
capabilities once and project only connection operations to the host.

```text
browser GET /api/page  ───────→ published OpenAPI handler
browser GET /live + upgrade ──→ host checks → plugin verifies → one peer
  ├─ next + signal A ──→ procedure A → client A ──┐
  └─ act  + signal B ──→ procedure B → client B ──┴─→ service → provider
```

Filtering a finished router by exact path can preserve its middleware.
It cannot supply an HTTP request for a socket call or keep a socket-only
method out of the HTTP contract. Selecting a raw procedure before router
composition can lose its middleware. Sharing a compatible procedure is
explicit and both projections must supply its required policy.

### Admit the browser before upgrading

Reserve the exact path against publication, other upgrades and native
route matchers, including parameter matches. Check the Host and Origin
against one configured public origin. A proxy preserves that authority
and forwards the upgrade to the selected process. Ignore forwarded hints.
Require an explicit admission result carrying the caller. A refusal stays
an HTTP response. Retain no upgrade request in procedure context. Reconnect
runs admission again. Snapshot plain claims once and freeze their nested data. A verifier
may reuse its source session. An invocation must never mutate that object
or the identity seen by a sibling. Services still check current grants
and ownership.

### Bound work without blocking cancellation

Use one stable sending endpoint per peer and call the native oRPC handler
immediately for each incoming message. A serialized message loop deadlocks
a write that must unblock a read. A gate on all outstanding messages can
discard the cancellation that would free a slot. Apply the per-peer limit
in the native routing interceptor before any lazy match. Refuse excess
work without queuing. Retain one
existing process invocation group per admitted call through its descendant
finalizers. Keep the native signal and Effect wrap. Stream transmission
can outlive procedure return. Reject unsupported streams and release
visible stream handles without starting a second protocol implementation.

### Close and join

Use Bun's receive and backpressure limits. A queued send is already
accepted. Never resend it on drain. Close the affected peer if a reply
cannot be sent. Stop intake, signal pending admission, close peers, call
the one graceful stop and join outstanding work. Record a deadline while
cleanup continues. An upgraded peer's close event alone does not establish
that its service has released storage.

## Risks / Trade-offs

- Lost reply → The caller reconnects, verifies and looks up its receipt.
  Only the service can prove acceptance or make a retry idempotent.
- Cancellation during validation → Check the native signal again at the
  Effect boundary. Plain JS code cooperates with cancellation. A service
  rechecks authority before accepting an operation. Cancellation of a
  response cannot roll back an accepted write.
- Slow readers → Bound frame bytes and native buffering. A queued reply
  can be lost on disconnect. These limits do not bound an author's
  allocations, total connections or the entire process heap.
- Public and trusted traffic → The public socket picks only its declared
  router. Place trusted internal RPC on a private listener or guard it
  independently. A public document provides no access control.

## Migration Plan

Upgrade the CLI and SDK together. Select the socket projection and host
settings together. Verify HTTP publication, denied upgrades, overlapping
calls and draining with the installed package before routing traffic.
Withdraw browser traffic, drain, restore both manifests and lockfile and
rebuild to roll back. Keep the HTTP path available throughout rollout.

Nx updates the workspace root. The 0.27 package migration also advances
recognized generated 0.26.x SDK pins and the matching greeting CLI.
The migration respects custom ranges, Effect choices and check targets.
No configuration migration enables WebSockets.

## Qualification

The SDK fixture checks the public types and actual Bun listener. The
installed consumer adds Chrome, two same-origin layouts and a paused
reader on a loopback socket. In both layouts the upgrade stays on one
process for the lifetime of its connection. The split layout requires
the edge to preserve the public authority. On macOS and Linux a queued
frame drained once. A later drop closed only that peer. The close error
and native stop failure tests use injected faults.

The process tracks a streamed refusal until its body drains or finishes
cancellation, even after the native listener stops. A partial HTTP request
kept the native stop pending on both systems. With no request bytes,
macOS waited for the connection and Linux reset a late request. The
process retains resources until both the listener and tracked work settle.
