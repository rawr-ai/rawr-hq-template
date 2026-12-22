## Why

A reader and a writer can share one server role and even one plugin ID. Today
both become executable roots in either process. A private writer can therefore
block a reader on missing configuration, or two MCP catalogues can reach a
harness that correctly requires one. The same problem affects API viewers and
CLI topics.

## What Changes

- Let a process select exact app members by plugin ID and optional instance.
  Omitting the selector retains today's role selection.
- Derive topology, executable references and provider demand from the same
  selection. Refuse ambiguous or invalid choices before provisioning.
- Show a consumer how to select two audiences in a single app and launch
  the right catalogue. Verify a hidden operation cannot be called directly.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `app-runtime-realization` — an explicit selection narrows the executable
  roots within the process's roles.

## Impact

The public app definition, private derivation and consumer guide change.
The portable topology and deployment records keep their current shapes.
Caller verification, which code ships, and an application's grants stay
independent of this choice.
