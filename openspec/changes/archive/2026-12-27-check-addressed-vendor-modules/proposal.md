## Why

A root package can export `./vendor/marker.mjs` and both Node and Bun will execute it. The published full checks pass even without caching because the catalog drops the destination during discovery.

## What Changes

- **BREAKING** Require production ownership when a checked package entry, import or re-export reaches local JavaScript or TypeScript under `vendor`. A manifest alone can publish a module.
- Identify the declaration or caller, destination and repair. Preserve the existing decisions for explicit compiler outputs and installed packages.
- Keep vendor content out of catalog discovery and preserve existing rule selections. Use the same full placement check for the installed CLI and the Nx preset.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` distinguishes module destinations from the files admitted to discovery.

## Impact

The catalog service changes its placement observation and policy. The installed CLI documents the repair and exercises the ordinary preset. Existing consumers that expose local vendor code must move it under a selected owner or remove the reference. The SDK, blueprint selections, command registration and build providers keep their existing contracts.
