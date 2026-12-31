## Why

In a generated workspace, a resource can reuse a successful boundary
check after a change to a nested provider introduces a forbidden import.
The same resource fails when run without its cache.

## What Changes

- Include Nx-visible files under the checked directory in the parent
  task's inputs, even when another project owns them.
- Preserve the provider check and native ESLint configuration.
- Upgrade the shared default through Nx. Show how to restore the input
  when a local override replaces it.

## Capabilities

### Modified Capabilities

- `habitat-repository-preset` requires the boundary check's inputs to
  cover the directory its command traverses.

## Impact

New and upgraded consumers can see more affected parent checks. A
project that replaces the required inputs must restore them for the
ordinary check to pass. The change leaves policy approvals, project
ownership, commands and dependency edges intact.
