## Why

A repeat run can leave an old extension manifest in place and fill missing
files from a different generator release. Authors cannot tell which Node
version and commands the combined directory supports.

## What Changes

- **BREAKING**. Accept only the current extension output on repeat runs.
  Refuse a differing planned file before writing anything. Name the file and
  explain how to compare a fresh copy without losing local work.
- Generate a standalone Core 5 extension for the Node 26 release line.
- Retire Core 4 from the optional SDK authoring peer. Keep the host and
  participating topics on the same Core release.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `qualified-artifact-authoring` requires one current extension output.

## Impact

The CLI generator, SDK peer declaration and installed consumer checks change
together. Existing extensions remain on disk. Their owners choose when to
migrate. Creation leaves installations and registrations alone.
