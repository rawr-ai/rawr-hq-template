## Why

Nx upgraded both Habitat versions in a Bun workspace catalog. The preset
compared the unchanged `catalog:` selector with the release number and
stopped a valid upgrade. Replacing the selectors by hand would give
the workspace two places to maintain each pin.

## What Changes

- Resolve catalog references in the dependency section under review.
- Preserve the author's references during initialization and upgrades.
- Keep the existing tool version requirements and generated package scope.
  Explain how to fix a missing, ambiguous or incompatible declaration.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` recognizes current pins declared in Bun catalogs.

## Impact

The CLI uses the installed Nx Devkit. The change affects preset setup,
check adoption, example generation and the generated pin migration. It
requires no new package, lockfile reader or migration entry.
