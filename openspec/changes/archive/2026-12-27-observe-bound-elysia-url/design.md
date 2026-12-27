## Context

A listener with `port: 0` lets the OS choose a port during the actual bind.
[The native Bun server](https://bun.com/docs/runtime/http/server) exposes
the address as `server.url`. Habitat already accepts zero. Only the selected
harness can see that URL.

## Goals / Non-Goals

Let a consumer call the real local HTTP listener without guessing a free
port. Keep the listener handle and graceful shutdown with its current owner.
Leave public origin policy, deployment discovery and application health
with their existing owners.

## Decisions

- Match the existing MCP bind notification on the Elysia configuration.
  Snapshot and validate the optional callback during declaration. Notify it
  with a new URL per successful native bind. One descriptor can serve
  multiple surfaces or participate in multiple mounts.
- The callback should record the address and return promptly. Complete
  notification before handing ownership to the process. A thrown error
  or rejected promise triggers the same graceful shutdown as an ordinary
  stop. Wait for cleanup and retain the original failure.
- Let `startApp` complete before the example uses the URL. A later failure
  can roll back an earlier listener. No fixed-port search, retry budget,
  socket interception or alternate mount path is necessary.
- A dedicated mount handle would force authors to wrap the harness during
  composition. Publishing addresses through the process would change every
  integration to solve a question local to one native transport.

## Risks / Trade-offs

A callback waiting for startup could hold its own mount open. Document the
ordering at the public entry point. Leave explicitly configured WebSocket
origins intact. A local bind cannot identify a browser's allowed origin
behind a proxy.
