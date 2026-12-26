## Why

A private root can expose a repository tool by adding a single package export. The tool still passes its checks. Node and Bun can now import it by the package name. An app can similarly swap an ordinary worker for a test fixture without changing the import address. Both full checks accepted those changes.

## What Changes

- Check direct JavaScript and TypeScript source destinations declared by the repository package and packages at production locations. Cover explicit exports, including conditions, and direct runtime and type entry fields.
- Use the existing placement decision, the same package read as installed commands and the nearest selected owner. Keep project-specific public interfaces with their existing rules.
- Report the declaration, offending path and repair in both full checks. Preserve discovery, focused checks, genuine local tooling, independent provider entries and generated package builds.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` requires production ownership for concrete package source entries.
- `habitat-repository-preset` observes the same decision after an entry changes.

## Impact

The catalog service adds a placement diagnostic. The CLI guide and installed consumer tests cover its repair. The SDK pack, historical definitions, check schedule and release process keep their existing contracts. Pattern expansion, module resolution, generated provenance and import traversal remain separate work in HAB-190.
