## Why

Two production projects in Habitat have no selected structure rules. The
private runtime schema adapter cannot take an ordinary package manifest.
The public SDK assembles and ships that adapter along with the rest of the
runtime. [HAB-190](https://linear.app/mateic/issue/HAB-190) needs both roots
accounted for before a workspace-wide placement check can be credible.

## What Changes

- Select one complete structure definition for each existing project through
  its own `habitat.toml`. Keep the private adapter package-less and the SDK
  public. Preserve typed helpers and restrict mixed assets to the SDK
  fixtures that use them.
- Derive copied blueprint directories from the SDK pack manifest. Check
  the independently expected membership, exact build inputs, old file bytes
  and both new rules using the installed CLI.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-shared-blueprint-resolution` covers the two producer selections
  and distribution of their structure rules.

## Impact

Only the producer selects these rules. The SDK gains two definitions and
the CLI resolves them through the existing pack protocol. No consumer
migration, export, dependency edge or release group changes. Workspace
placement and validation of production references remain separate work.
