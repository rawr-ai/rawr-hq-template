## Why

An installed application can lose Grit and still pass a warm `bun run check`.
In a five-owner application, all five policy tasks reused their previous
successes even though a direct check of the app reported the missing
executable. The developer needs the same repair guidance on either path.

## What Changes

- Include the identity and availability of the installed Grit executable
  in the existing Nx inputs for Grit rules and their owners.
- When the input cannot establish the identity, require a fresh check.
  Let the selected provider decide whether the evaluator can run.
- Preserve reuse for healthy, unchanged installations, including after
  restoring the original binary. Leave structure-only checks independent.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-check-cache-precision` requires the actual Grit installation
  to participate in cache identity wherever a selected rule needs it.

## Impact

The installed CLI owns the Nx projection and knows which Grit executable
it supplies to the provider. The provider retains its independent validation
and installation advice. No new dependency, installer, machine setting or
consumer configuration is required. This addresses evaluator availability
within [HAB-105](https://linear.app/mateic/issue/HAB-105). Establishing that
a workspace scheduled every required check remains separate.
