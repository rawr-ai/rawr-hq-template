## Why

A private command can pass its native build and load checks while Habitat rejects every runtime file outside a packaged location. Calling those files repository tools would hide real production imports. HAB-209 needs a closed source boundary that leaves command selection with the host.

## What Changes

- Let a reviewed local structure rule opt one native application’s exact source files into private placement. Reuse its project and package manifests. Extend the version-three role vocabulary while preserving repository and unmarked scopes.
- Reject observed imports from other production projects and exposure through checked package entrypoints. Preserve all selected-kind requirements.
- Compare static declarations with the live project graph during the existing full workspace check. A downstream check separately proves what a selected host actually builds and loads.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` gains private source placement, reference boundaries and a workspace identity check.

## Impact

The Catalog service owns local structure admission and source observation. The Habitat CLI consumes that observation in its existing Nx verifier. No new blueprint, activation registry, project target or dependency is required. The consumer retains its proof of import direction for test and tool callers, build selection and artifact contents.
