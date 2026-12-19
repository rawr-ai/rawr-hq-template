## Why

A Core 5 host changes what new extensions should import. Rerunning the
generator in an existing Core 4 extension must preserve its files, and an
edited manifest must still block the entire operation.

## What Changes

- Align the host, integrated topics, help plugin and manifest builder.
- Generate Core 5 extensions with Bun instructions. Recognize earlier
  generated manifests and READMEs by exact bytes on each path.
- Exercise both generations against the installed CLI and published SDK.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `qualified-artifact-authoring` preserves known historical extension output
  during repeat creation.

## Impact

The CLI, topic packages, SDK peer declarations, authoring tests and installed
package tests change together. Authors who compose topics into this host
must align their runtime pins and rebuild. Existing standalone extension
source can stay on Core 4.
