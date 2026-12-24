## Why

A stopped Habitat HTTP host leaves one process callback behind on every mount.
On Bun 1.5.0, a second listener can also take traffic from a healthy process
that still owns the address. This breaks the assumption that a successful
mount identifies the running release.

## What Changes

- Give each Elysia harness a private listener. Refuse a second owner of the
  same address and port and preserve the incumbent's responses.
- Release the listener on rollback and graceful stop without accumulating
  process hooks. Preserve native routing, publication and provider order.
- **BREAKING** for HTTP consumers with an explicit peer pin. Move the optional
  Elysia peer from 1.4.32 to 1.4.34 alongside the SDK. Other consumers can
  continue to omit it.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` requires exclusive listener ownership on mount and
  a reusable address after stop, with stable process callback counts.

## Impact

The existing Elysia harness, its SDK peer declaration, the installed consumer
fixture and the process isolation checks change together. Authors keep the
same descriptor, routes and process policy. A replacement must wait for the
prior owner to release its port or bind a different address. WebSocket
transport and deployment orchestration have separate owners.
