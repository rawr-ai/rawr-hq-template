## Why

A generated application can lose an entire owner and still pass `bun run
check`. A service can keep its policy but lose its import checks. A healthy
empty project and one whose final owner disappeared can have identical
files. Authors need one answer about the checks they intended to keep,
including when a dependency upgrade or a local edit changes that answer.

## What Changes

- Give a standalone project one reviewable record of the owners and
  selections it expects. Derive the rules from Habitat's existing catalog.
  Preserve an explicitly empty project and unrelated native Nx projects.
- Make the ordinary check validate those expectations and the actual
  scheduled dependencies in one Nx run. Keep the pre-push hook on the
  same command. Identify the affected owner, missing check and repair.
- Prevent disabled or unavailable boundary checks and omitted policy
  evaluations from producing a reusable success. Preserve valid cache
  hits, consumer rules and legitimate extensions.
- Document fresh setup, intentional changes, migration and rollback. Keep
  focused Nx targets and standalone Habitat commands usable independently.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `habitat-repository-preset` defines the supported full check, review and
  adoption path for new and existing projects.
- `habitat-check-cache-precision` requires that a reusable success cover
  the selected rules with an available evaluator.

## Impact

The installed CLI owns the preset and Nx integration. The catalog retains
selection and evaluation semantics. The application owns the reviewed
expectation. No hosted service, additional scheduler or new policy authority
is required. This addresses [HAB-105](https://linear.app/mateic/issue/HAB-105).
Classification of previously undeclared production code stays with
[HAB-190](https://linear.app/mateic/issue/HAB-190). Independent invocation
on a protected revision stays with [HAB-109](https://linear.app/mateic/issue/HAB-109).
