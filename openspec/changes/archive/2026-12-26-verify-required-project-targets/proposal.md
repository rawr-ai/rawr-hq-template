## Why

[HAB-203](https://linear.app/mateic/issue/HAB-203) reproduces a successful
workspace check after a required local task disappears. Nx can drop the
dependency, retain a no-op target or schedule a different project's task.

## What Changes

- Let a team record an executable requirement for an Nx project in the
  existing reviewed file. A project can have checks without a Habitat manifest.
- Verify the scheduled dependency in the ordinary check and pre-push hook.
  Identify the project, the task and the repair when verification fails.
- Record the typecheck and any enabled preset Effect diagnostics when
  generating a package. Check the effective preset command and inputs.
- Preserve explicit choices during review, adoption and later generation.
  Explain how to rename a task and keep independent approval in CI.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` gains explicit requirements for project checks
  and verifies them in the existing full workspace run.

## Impact

The installed CLI owns the Nx generators, reviewed record and verifier.
Existing records continue to work. Upgrade the CLI and SDK together before
using the new field. The standalone CLI, product policy, native build and
test configuration and hosted CI stay with their current owners.
