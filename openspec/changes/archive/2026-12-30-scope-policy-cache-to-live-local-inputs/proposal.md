## Why

Editing one pattern can rerun unrelated policy checks. Editing that same
pattern through a symbolic link can also replay a pass for a rule that now
fails. Removing the broad fallback alone would expose more stale results.

## What Changes

- Include the local files each selected rule actually reads in the existing
  Catalog observation, even when no source matches.
- Keep exact Nx inputs for local files and conservative catalog discovery.
  Remove the compatibility rules' blanket dependency on `.habitat/**`.
- Reuse a result only when the selected inputs can be observed. Preserve
  one check per owner and focused feedback for individual rules.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-check-cache-precision` covers changes behind local links and
  reuse across rules with independent assets.

## Impact

Catalog, the Habitat Nx plugin, installed checks and the CLI guide change
together. The SDK and CLI ship as a matched patch. Review records, public
contracts, acquisition roots and the workspace check stay in force.
