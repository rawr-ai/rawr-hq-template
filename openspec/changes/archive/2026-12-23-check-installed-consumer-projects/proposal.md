## Why

An app can import a generated CLI topic but miss packages under other supported
plugin paths. A second gap lets a discarded service Effect pass the consumer's
checks even when the same call fails the platform check. Both affect the
first application an author builds with the installed SDK.

## What Changes

- Include the supported plugin package paths in the Bun preset. Check newly
  admitted package names before changing the workspace.
- Use the installed Effect compiler with each generated TypeScript project.
  Include tests in editor and check inputs while preserving build outputs.
- Upgrade recognized generated package pins independently of check ownership.
  Give Nx a next step for dependency changes that its installer cannot see.

## Capabilities

### Modified Capabilities

- `habitat-repository-preset` defines plugin package membership, Effect
  diagnostics and upgrade behavior for existing authors.

## Impact

The CLI's Nx generators, migration collection, packaged guide and installed
fixtures change. A generated app still selects its plugins. Installed SDK
blueprints still govern structure. The editor remains the author's choice.
