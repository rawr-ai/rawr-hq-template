## Why

An internal RPC consumer needs a declared failure to carry a specific HTTP
status. The native oRPC handler supports this. Today a literal is rejected
and an option resolver can silently lose the map. Replacing the handler
downstream would also replace the request lifetime that Habitat supplies.

## What Changes

- Accept optional `errorStatuses` on one `server/internal` definition. Copy
  and validate the entries when producing that definition.
- Pass the selected entries to that plugin's existing RPC handler on top of
  the pinned native defaults. Preserve the unconfigured path.
- Show authors how to pair a typed error with a wire assertion and verify
  the same code across plugins on one listener.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` adds a per-plugin native RPC transport option.

## Impact

The cold server declaration, selected server source and Elysia internal
adapter change together. Native procedures and clients, public API output,
MCP, service policy, dependencies and deployment selection stay unchanged.
Existing internal plugins need no source change.
