## Why

A file under `apps/`, `packages/` or a service namespace can survive removal of every manifest. A full check currently passes because there is no selection to check. A generated consumer reproduced this with three ordinary TypeScript files and six unchanged reviewed owners.

## What Changes

- Check JavaScript and TypeScript source against the production locations in the selected SDK pack, including files with no callers or project metadata.
- Explain which source lacks an owner and how to restore the selection. Preserve existing diagnostics when the owner is present but wrong.
- Reuse the current source observation, placement result and uncached workspace verifier.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` requires selected production owners for source occupying the pack's project locations.

## Impact

This tightens full catalog checks without changing the pack, historical definitions, generated projects or task graph. It leaves local operations outside these locations, other file types, generated provenance and actual production references to the wider HAB-190 work.
