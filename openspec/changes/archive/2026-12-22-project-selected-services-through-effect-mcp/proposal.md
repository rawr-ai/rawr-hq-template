## Why

An author with a Habitat service should be able to offer selected operations
as MCP tools and choose a local or hosted entrypoint. Today that author must
own a separate host or translate a second API back into service calls.

## What Changes

- Add a `server/mcp` plugin surface within the server role. Authors declare
  native Effect tools, their handlers and the clients those handlers need.
  Service routers stay private.
- Bind declared clients as part of the selected process. Preserve admission,
  invocation context, cancellation and settlement through the native host.
- Mount the same declaration over local stdio or Streamable HTTP. An operator
  may expose an admitted target through OpenAI's tunnel client. Keep tunnel
  operation and external identity infrastructure outside the app runtime.
- Prove the installed path with a synthetic service, a real client, two
  concurrent callers and an independently selected host. Retain compatibility
  with existing external companions.

## Capabilities

### New Capabilities

None. The new surface extends the existing application and harness contracts.

### Modified Capabilities

- `app-runtime-realization` admits a selected native MCP plugin and defines
  the installed entrypoint evidence for its supported transports.
- `runtime-harness-boundary` admits the native Effect host independently of
  the existing conditional external companion.

## Impact

The SDK's server authoring and host exports, runtime selection and lowering,
source laws, installed example and operator documentation change together.
The implementation uses the existing Effect dependency. Applications choose
whether to add this surface. Existing service, HTTP, agent and workflow
consumers retain their current contracts.

[HAB-147](https://linear.app/mateic/issue/HAB-147) owns this capability.
[HAB-150](https://linear.app/mateic/issue/HAB-150) covers the protected HTTP
deployment and [HAB-149](https://linear.app/mateic/issue/HAB-149) covers the
operator's tunnel connection.
