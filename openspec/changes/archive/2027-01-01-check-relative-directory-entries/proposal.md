## Why

A production caller can import a directory whose public declaration passes placement while Bun runs a test file. [HAB-296](https://linear.app/mateic/issue/HAB-296) reproduces this in the generated Greeting application by changing only `main`.

## What Changes

- Check the local source Bun selects for an observed relative directory import alongside the compiler's destination, even when the directory has no index.
- Keep unused entries and indexes out of that import's findings. Preserve the declaration check for explicit type references.
- Show the failure and repair on the same installed workspace with warm checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` clarifies how the production destination requirement applies when a directory supplies different types and runtime code.

## Impact

Catalog uses the existing inventory, ownership decision and `authority-source-reference` diagnostic. A project that loads a test implementation from production must fix that import or its package entry. The preset, project graph, CLI options and public SDK stay the same.
