## Context

The Elysia harness receives only selected, compiled HTTP route payloads.
On Bun 1.5.0, calling `.listen()` and awaiting `.stop(false)` on Elysia
1.4.32 and 1.4.34 releases the port but leaves one anonymous `beforeExit`
callback per mount. The same default options let another process take the
port on macOS. [HAB-182](https://linear.app/mateic/issue/HAB-182) records
the reproductions and controls.

## Goals / Non-Goals

Keep routing, original request identity, public OpenAPI publication, internal
RPC and graceful drain intact. Ensure a caller can reliably identify which
app answered after a restart. WebSocket transport, multi-process load
balancing and supervisor policy remain separate decisions.

## Decisions

**Keep the router and give its listener one owner.** The private harness
constructs and compiles the same Elysia routes, passes the [Fetch
handler](https://elysiajs.com/integrations/nextjs) directly to `Bun.serve`,
and retains the native stop handle. The selected Elysia app has no
author-supplied start or stop hooks. The harness already controls readiness
and provider release. Registering the server through `.listen()` would also
install the [process callback](https://github.com/elysiajs/elysia/issues/2034).
Removing callbacks by inspection could remove an unrelated app's listener.

**Reject competing mounts.** Set `reusePort: false` for independent processes
and [`id: null`](https://bun.com/reference/bun/Serve/Options) for the
same process under hot reload. Each addresses a different failure. A health
check can succeed even when a different app has taken all traffic. Verify
the response identifies the incumbent until its owner stops it.

**Preserve the host's effective settings.** Keep Elysia's production flag and
30-second idle timeout. The Bun default reset a request after ten idle seconds
in a 16-second comparison. Keep the Elysia peer optional and import it only
while mounting. Prepare the routes, publication and lazy stop handle before binding.
Binding is the last step. A successful bind passes its stop handle directly
to the process.

**Drain once.** Route rollback and graceful stop through the existing
single-flight owner. Await [`server.stop(false)`](https://bun.com/docs/runtime/http/server#server-stop)
before releasing providers. Keep the original mount error if cleanup also
fails. The existing deadline observes a pending drain and never forces it.

## Risks / Trade-offs

- A launch that relied on implicit sharing now fails. Stop the old process
  first or stage its replacement on another port.
- Bypassing Elysia's listener setup requires parity checks when the peer
  changes. Exercise both routes and native failure responses through a real
  socket and compare behavior under production and development settings.
- A port probe can race. Hold the incumbent open through the competing start,
  check both identities and keep the child process alive across restarts.

## Migration Plan

Update the CLI and SDK together and pin Elysia 1.4.34 in the HTTP workspace.
Rebuild, start, check a known application response, drain, and repeat on the
same port. A rollback restores the previous package pair and Elysia 1.4.32
together in a fresh process. This also restores the old ownership limitations.

## Open Questions

Revisit the native listener if a future stable Elysia release removes its
process hook on stop and meets both exclusivity checks.
