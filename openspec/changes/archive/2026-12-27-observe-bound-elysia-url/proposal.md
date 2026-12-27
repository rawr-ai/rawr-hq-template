## Why

The local-runtime SDK example released a probe socket and then started the
process. A second listener could take that address before the Elysia harness
bound it. [The Linux run](https://github.com/rawr-ai/rawr-hq-template/actions/runs/52153066170/job/161268278126)
lost that race on loopback. The real listener can select its own port. Its
caller needs the resulting URL to send requests.

## What Changes

- Let the Elysia harness report a fresh URL to an optional `onListening`
  callback once the native listener binds. Keep stop and rollback with the
  harness. Continue to reject occupied configured ports.
- Use port zero and the reported URL for the local, server and workflow
  admission HTTP examples. The application still waits for startup before
  calling the server. Keep the contention and restart checks on the
  incumbent's actual port.
- Leave WebSocket origin configuration, generic mount contracts, public route
  metadata and process readiness unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` defines the Elysia bind notification and its
  failure behavior.

## Impact

[HAB-243](https://linear.app/mateic/issue/HAB-243) touches the Elysia harness,
its existing SDK export and the executable consumer examples. Users who
supply a fixed port and omit the observer keep the same launch path.
