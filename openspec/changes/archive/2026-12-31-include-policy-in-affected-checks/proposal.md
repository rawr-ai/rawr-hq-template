## Why

The affected command can pass when a test violates a rule owned by
another project. In a generated workspace, all six selected tasks passed
while the omitted owner caught the violation when run directly.

## What Changes

- Ask Nx to select affected policy tasks in the same invocation as build,
  check and test.
- Upgrade the original affected script in recognized full presets through
  Nx. Preserve custom scripts and checks-only setup.
- Show authors how to include policy feedback in their own CI and when
  they still need full verification.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` includes affected policy owners independently
  of the projects that own the edited files.

## Impact

The CLI preset, its package migration, tests and author guidance change
together. Existing policy definitions, cache inputs, repository gates and
approval records stay in place.
