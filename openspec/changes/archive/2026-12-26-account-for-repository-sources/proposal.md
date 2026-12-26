## Why

Moving an unreferenced worker from an app into a new top-level directory currently clears its ownership finding. A repository still needs to keep local tooling, test fixtures and recorded evidence without making any of them a production entry.

## What Changes

- **BREAKING** Require each live, Git-visible JavaScript or TypeScript source to have a selected owner or specific evidence of a repository-only purpose. Keep root `src/` unavailable as a source home.
- Let a local structure rule mark the exact files in a named scope as repository support. Keep the existing rule owner and review. Never confer production access through this declaration.
- Preserve the generated workspace, active tools, the independent provider family and focused checks. Identify unclaimed paths and show how to repair them in both full check paths.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` — account for sources outside production locations with the catalog's existing observation.
- `habitat-repository-preset` — preserve the empty preset and detect new unclaimed files in the ordinary check even with warm caches.

## Impact

The catalog, native structure reader, installed CLI checks and author guidance change. Migrating repositories will need to identify existing non-product sources. Keep consumer controls in place until the released pair has been verified. Independent product hosts, compiled helpers and deployed artifacts need their own production evidence.
