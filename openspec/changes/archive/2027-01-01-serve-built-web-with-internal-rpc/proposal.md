## Why

A browser and a command-line client need to reach the same local process on one
port. The existing web and server hosts each open a listener, and a catch-all
HTML response can hide a failed RPC call or a missing worker.

## What Changes

- Let an application opt into one Elysia listener for a selected built
  `web/app` and independently selected `server/internal` procedures. Keep both
  standalone hosts available.
- Check the selected root module, its deployed entry document and disjoint
  request ownership before listening. Serve the portable build without
  executing browser code or publishing the deployment directory.
- Reserve the configured RPC base and its descendants for every method, even
  with RPC deselected. Preserve the native handler's outcomes and keep web
  navigation explicit.
- Apply HTTP admission once across both surfaces. Give the listener one
  health report per probe and one drain for rollback and shutdown.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `runtime-harness-boundary` gains the rules for mounting a selected browser
  build with internal RPC, dispatching each request to one owner and draining
  both through the same native handle.

## Impact

The Elysia companion, its public SDK types and examples, and native and
installed-package tests change. Existing web and server adapters, process
selection, and Bun HTMLBundle behavior stay in place. Applications supply
their build, navigation policy and trust decisions. Build tooling, other
protocols and general listener composition remain separate work.
