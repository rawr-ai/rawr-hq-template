## Why

An MCP listener can approve an HTTP request but cannot pass its verified caller to the selected service. Repeating verification inside tool middleware misses some protocol operations and can repeat work for every registration.

## What Changes

- Bind a verifier and native Effect MCP middleware to one application service key. Check the result before dispatch, propagate only that binding for one request and honor client and process cancellation.
- Add a native request body limit and retain exact path, authority, Origin, challenges and graceful stop behavior. Keep issuer, public metadata hosting, grants and invocation mapping in the application.
- **BREAKING** Move the MCP declaration to `@habitat-ai/sdk/plugins/server/mcp` and accept a cold declaration directly. Use an ordinary function for configurable occurrences. Keep native imports out of unrelated server and startup code.
- Exercise public declarations, installed listeners, trusted stdio, custom hosts and the ordinary bundle against the explicit MCP path.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` defines the MCP entry, trusted HTTP handoff and shutdown behavior.
- `app-runtime-realization` defines the installed evidence for request identity, selection and optional code.

## Impact

The change affects the SDK, its private runtime owners, CLI package verification, author guides and MCP consumers. Existing API plugins continue using matched oRPC middleware. The two published packages move together. No new role, provider, deployment agent or protocol implementation is needed.
