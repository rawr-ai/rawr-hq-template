## Why

A declaration that a file is a repository tool cannot authorize using it in production. A relative import of `format.mjs` already fails when it points to that tool. Adding `?v=2` made it pass even though both Bun and Node still loaded the file. Changing an exact package export to a subpath pattern produced the same discrepancy.

## What Changes

- Check the actual source reached by a relative module URL, retaining the compiler resolution and literal spelling.
- Enumerate source files addressed by package export patterns, including repeated substitutions and dormant conditions.
- Check the observed Bun source substitutions for JavaScript requests. Keep a real JavaScript implementation and its independently resolved types accountable.
- Keep source declarations, focused checks, selection and the Nx graph unchanged.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` checks the owner of workspace source reached by these additional spellings.

## Impact

The catalog uses the existing inventory in standalone and preset checks. No new SDK surface, configuration, dependency or scheduler. A tool exposed through a wildcard may now need a narrower export or a production owner.
