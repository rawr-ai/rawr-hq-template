## Why

An author can call a Habitat service, discard the returned Effect and still
pass an ordinary TypeScript check. The editor and the required repository
check should both point to that statement before it reaches a consumer.

## What Changes

- Use the same pinned Effect compiler for editor diagnostics and the platform's
  required Nx check. Retain the existing project compilers and emitted types.
- Repair the findings in source and tests. Keep narrow exceptions for the
  unstable APIs the platform actually integrates.
- Verify the selected files, resolved SDK declarations, diagnostic activation
  and cache behavior using a real discarded SDK call and its repair.

## Capabilities

### Modified Capabilities

- `repository-ratchet-runtime` requires the platform to diagnose discarded
  Effects through its existing project checks.

## Impact

This change affects development in the Habitat platform repository. It leaves
the SDK dependency graph, installed CLI commands, generated consumer configs
and the choice of editor alone. A separate change will qualify the preset and
upgrade path against independent consumers.
