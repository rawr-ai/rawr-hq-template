## Why

Two teams reviewed their existing rules successfully. To put the verifier
behind their ordinary check, both had to extract files from a fully
initialized repository. One needed to retain its native test inputs and
Bun trust policy. The other needed to keep its tool versions, setup script
and Git hooks.

## What Changes

- Give an existing Bun and Nx workspace an explicit way to adopt the
  verified check after reviewing its selection.
- Reuse the preset caller, tooling project, plugins and required inputs.
  Show the check-specific changes in an Nx dry run. Identify any remaining
  manual steps for custom schedulers and flat configuration.
- Leave dependency installation, hook activation, selections and unrelated
  tool configuration under the workspace owner's control.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` gains independent adoption of verified checks
  in an existing workspace.

## Impact

The CLI generator, packaged schema, upgrade guide and installed tests
change. The existing verifier, full initialization, standalone commands
and published SDK contracts keep their current behavior. No additional
scheduler, service or repository is required.
