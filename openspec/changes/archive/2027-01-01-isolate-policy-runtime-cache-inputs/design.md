## Context

A policy result depends on the owner's inputs and on what evaluates them.
The CLI pins its SDK, but Bun can apply an SDK patch without changing the
lockfile. At the other extreme, the lockfile also records dependency edges
for unrelated workspaces. Both problems affect the same shared input list.

## Goals / Non-Goals

- Keep a changed evaluator observable to every selected policy task.
- Reuse results for unrelated workspace edges when resolution is independent.
- Leave each rule's own inputs, Nx scheduling and the policy runner alone.

## Decisions

### Use the native Nx hash

Compute the shared inputs once when Habitat infers targets. Use the same
function in graph verification. Let Nx hash declared files and JSON fields.
No precomputed graph snapshot or command runs per target.

Keep the CLI external dependency. It cannot establish installed identity by
itself. The producer has a workspace SDK and a separate registry SDK nested
under its CLI. The Nx graph can omit that registry package.

### Separate the root importer from other workspaces

On a qualified isolated install, keep everything outside the lock's
`workspaces` object and also its empty-key root record. A root optional
dependency can fail to resolve without a manifest change. The package
records still cover registry versions, integrity and transitive resolution.
This trades some reuse on unrelated registry changes for a simple rule.

A registry package can resolve through a workspace override, even when
the names differ. Inspect Bun's recorded locators and dependency names.
A matching exact nested registry entry accounts for a workspace with the
same name. If Habitat cannot rule out mutable local code in the evaluator,
disable caching. Hashing just a local locator would miss changes to its code.

### Preserve selection as well as hashing

By default Nx selects all consumers on a lockfile edit. With narrower
dependency selection, a filtered JSON input alone can disappear from the
affected graph. Keep a whole lockfile input there, and whenever the install
does not qualify for the narrower input. A rule that reads the lockfile
retains its independent input in either mode.

### Observe the installation files

Include `bunfig.toml` and declared patch files even when ignored. Resolve
patch paths within the workspace. Keep every representable path visible
when a sibling is missing or invalid, and run the selection fresh. Nx can
exclude ignored paths before affected selection. Use the full check for
changes to those files.

The daemon can hash the previous file contents before its watcher processes
an edit. Read the declared patch bytes once in the existing pre-task hook
and put their digest in the shared observation input. Keep the filesets
for native selection. An unreadable patch leaves the invocation-specific
key in place.

### Distinguish patch intent from installed rules

A check after editing a patch but before reinstalling can still run the
old rule. The patch digest alone would replay that result after the new
rule is installed. Include the selected installed policy assets in the
same Catalog observation as their local counterparts. Share reads across
selections and keep machine paths out of the result.

## Risks / Trade-offs

The inputs describe a frozen install. Changing files by hand inside
`node_modules` is outside that contract. The existing installed Grit check
remains independent. A missing lock or unresolved package graph can prevent
Nx from scheduling a task at all.

## Migration Plan

Release the CLI and SDK together. Consumers upgrade their pins and run a
frozen install. The first checks use new keys. No cache purge, new target
or policy approval is required.
