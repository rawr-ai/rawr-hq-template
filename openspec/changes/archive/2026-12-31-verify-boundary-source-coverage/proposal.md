## Why

A tracked test can disappear from Nx when an ignore pattern matches it.
In the generated example, the full check passed all 29 tasks after a
forbidden import. Running without the cache failed both the provider
and its parent. The verifier used the same incomplete file map as Nx.

## What Changes

- Compare the source names from the existing Git observation with the
  files Nx assigned to each reviewed project.
- Identify the owner and missing file even when a sibling keeps the
  boundary task in the graph.
- Show how to restore source coverage and keep compiler output separate.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` verifies that the full workspace check
  still covers the live source governed by its boundary rules.

## Impact

The full check will fail if an ignore hides a reviewed source file.
Consumers can narrow the exclusion. The change preserves policy
approvals, task definitions, catalog discovery and public CLI output.
