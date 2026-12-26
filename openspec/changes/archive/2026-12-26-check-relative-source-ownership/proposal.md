## Why

An app can keep its public address unchanged and import its own test fixture from a private implementation file. It can also import a type from a declaration in an unowned directory. Both examples passed the installed standalone and workspace checks. The first example stays within a single Nx project.

## What Changes

- In full placement, check whether the relative modules that TypeScript resolves for production source have a production owner. Use the same ownership decision as direct package entries.
- Read the production files once for this observation. Give the compiler a bounded view of the existing workspace inventory. Keep tests and tools available as destinations to diagnose without loading their contents.
- Report the referring file, written path, destination and remedy through both check paths. Retain plain discovery and focused checks.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` checks the production role of source destinations that the compiler identifies.
- `habitat-repository-preset` applies the same decision to edits within an existing project after a warm check.

## Impact

The catalog uses the same TypeScript release that the CLI already ships. The command surface, SDK pack, review policy, Nx schedule and historical blueprints stay unchanged. This work addresses positive relative source references within HAB-190. It leaves runtime-computed requests, named package surfaces, generated artifacts and the role of unreferenced files to their own evidence.
