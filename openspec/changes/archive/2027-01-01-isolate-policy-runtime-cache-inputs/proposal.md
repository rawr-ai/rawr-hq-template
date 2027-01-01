## Why

An installed SDK patch can change a rule while the CLI version, lockfile
and patch path stay the same. Nx can then replay a pass that the current
rule rejects. Conversely, changing one workspace dependency in Bun can
make every owner run even when the evaluator and its inputs are unchanged.

## What Changes

- Give focused and owner policy checks the same declared install inputs,
  including the bytes of Bun patches and the workspace installation settings.
- Include each selected installed rule in the existing Catalog observation.
  A check between editing a patch and reinstalling must not supply a stale
  pass after installation.
- For isolated registry installs where Nx still selects the checks, let
  unrelated workspace dependency changes preserve cached results.
- Keep direct file readers and conservative handling for local or uncertain
  resolution. Verify both the installed check and its inferred target.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-check-cache-precision` — distinguish changes to the installed
  evaluator from unrelated workspace dependencies.

## Impact

The CLI infers the inputs and verifies them against the scheduled graph.
This changes reuse for existing policy targets. It adds no command, check,
service or change to project ownership. Consumers keep the same install
and verification workflow.
