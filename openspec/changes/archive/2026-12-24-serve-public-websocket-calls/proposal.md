## Why

An installed app can serve a browser page and call a service through a selected
public API. It cannot keep a read open on one socket while the browser writes
or cancels it. The 0.26.4 control served the page, set a cookie and reached
the provider, then refused the upgrade with 404.

## What Changes

- Let a public API plugin declare an upgrade path, caller verification and a
  separate native oRPC router for browser-initiated unary calls. Infer the
  client, caller and declared capabilities. Keep HTTP publication independent.
- Let the app enable upgrades on the selected Elysia listener. Reserve each
  path, require a trusted browser origin and bound intake and output per peer.
- Keep concurrent calls and cancellation independent. Retain each admitted
  call until its descendants finish. Stop and join peers and verification
  before provider release.
- Exercise real browser calls, shutdown and recovery with an installed app.
- Keep generated workspaces on the same installed release through the existing
  Nx migration path. Update only recognized exact predecessor pins.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` gains selected public socket admission, dispatch
  and release rules on the existing HTTP owner.

## Impact

The SDK's server and Elysia companions, the private selected-source handoff,
native request assembly and listener share this contract. Existing HTTP,
OpenAPI and trusted RPC users keep their configurations. The service decides
authorization, ordering and receipt recovery. The application decides session
lifetime. General listener composition, server push and automatic replay
remain out of scope.
