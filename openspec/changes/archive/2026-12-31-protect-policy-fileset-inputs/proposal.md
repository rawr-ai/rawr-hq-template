## Why

A project can name an Nx input after a path. Nx then interprets that
string as the name. In a generated workspace, changing a forbidden call in
B left A’s policy out of the affected run. Six tasks passed. The full
check caught the call. Removing only the colliding name restored the
seventh task and the failure.

## What Changes

- Express Habitat’s policy paths as Nx filesets on rules and their owners.
- Keep directory acquisition recursive. Preserve the distinction between a
  literal path and a pattern, and between ordinary and ignored-inclusive
  inputs.
- Verify selection with the installed CLI and a real cross-project edit.

## Capabilities

### Modified Capabilities

- `habitat-check-cache-precision` — a named input cannot redirect a path
  the preset supplies for a Habitat policy.

## Impact

The CLI’s Nx integration changes its inferred configuration. Authors keep
their names, scripts, rules and reviewed selections. The independent
workspace check continues to verify the effective graph. No generator,
new process or service API is needed.
