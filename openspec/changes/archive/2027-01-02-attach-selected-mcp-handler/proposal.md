## Why

An application already serves health checks and authenticates its MCP clients on one listener. Today it has to open another port or reimplement Habitat’s connection between a selected catalogue, the verified caller and the request lifetime. When a client disconnects before headers, the HTTP wait can end while a service finalizer is still using a provider. The next call can then take the same host slot too early.

## What Changes

- Add an HTTP handler transport to `createMcpHarness`. The application attaches an exact path on its own listener and can remove it independently.
- Let the host supply the normal admission callback or map evidence it verified for this request with `mcpHttpCaller`. The same catalogue can still run on trusted stdio.
- Keep the exchange open through response consumption or cancellation and settlement of its admitted work. A stopped mount refuses stale callbacks and leaves other routes serving.
- Exercise both a simple router and a host with a separate verification step. Document the boundary from admission through response completion.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` adds a selected MCP handler to an application-owned HTTP listener.

## Impact

The change affects the native MCP harness, the process invocation lifetime and the installed SDK guide and examples. It uses the existing server role, selection and service binding. Listener configuration, credentials, public metadata, transport quotas and business authorization stay with the application. No new provider, app kind, supervisor or deployment target is required.
