## Context

A new application can accept the portable preset. An existing operator
may already run tests after a native build, maintain extra ESLint inputs,
choose stricter Bun trust settings and share its Git configuration across
worktrees. Adopting an existing version of the check should touch only
the files needed to run it.

## Goals / Non-Goals

An author who has installed the pair and reviewed the selection can
preview the check changes, resolve conflicts and demonstrate a verified
owner count with the ordinary command. Existing standalone checks,
policy approvals, project generation and full initialization keep their
current meaning. The generator cannot certify an arbitrary CI workflow
or make an unrelated script run the installed caller.

## Decisions

### Keep review independent from wiring

Use `nx generate @habitat-ai/cli:init --checks-only`. Ordinary
`review-policy` remains the one explicit action that accepts a new
selection. A flag there would make repeating setup an opportunity to
accept a deleted owner. A separate generator would add another entry
point for a subset of initialization.

Require a valid reviewed record, including a deliberately empty one.
Never create or refresh it in this mode. The installed verifier compares
it to actual discovery at execution. Retain the consumer's protected
approval outside the working tree when that assurance is needed.

### Reuse the check portion of the preset

Plan the caller, root check, tooling project, plugins, check defaults
and required inputs using the same definitions as full initialization.
Allow a known previous preset to advance. Keep the native extension
points and unrelated settings. Add only missing prerequisites owned by
the check. Preserve custom CI and hook bodies. Tell the author how to
invoke the caller from those paths and where to insert the graph guard
in a custom ESLint array. Do not parse arbitrary JavaScript or shell.

Keep a consumer's toolchain choices. Tell the author about missing
prerequisites. Never run a package install, activate Husky, configure
Codex or change compiler, formatter or trust policy in this mode.
Require the caller to run from the workspace root without a recursive
Nx script target.

### Separate planning from proof

Check incompatible inputs, scripts, targets and existing destinations
before staging changes. Group independent fixes in one diagnostic where
the inputs can be read. Use an ordinary Nx Tree dry run for the file
preview. Reconcile custom commands explicitly. Let the existing verifier
inspect the graph Nx actually scheduled, including overridden targets
and effective per-file rules. A successful generator exit says only that
the configuration changes could be made.

## Risks / Trade-offs

An existing workspace may need to install missing development tools or
move unrelated exclusions to more specific inputs. Give exact remedies
without weakening cache coverage. Preserve extensions that widen
coverage. Avoid guessing whether arbitrary scripts are equivalent.

## Migration Plan

Install matching versions and retain a clean baseline. Review the
selection, preview check adoption and inspect the resulting diff.
Verify local and hook execution once healthy, once after losing a
required edge and once after repair. To undo adoption restore the prior
configuration, reviewed record, package pins and matching lockfile
together.

## A stable dependency exposed a stale result

The acceptance workspace first caught a forbidden test import when
it added a new dependency. That graph change could cause Nx to rerun
the task even when the file was absent from the hash. The second trial
held the dependency in place across both revisions.

The original preview accepted a reference to a named input that excluded
the test directory. An ordinary check then reused the successful result
after the test imported a peer's private source. The uncached run failed.
The planner and verifier now reject narrowing through named inputs and
object filesets. The preview checks each reviewed project's named inputs
and asks the pinned Nx resolver which policy default applies. A wildcard
that replaces inferred inputs fails unless a matching, more specific
default preserves them. The verifier checks the actual scheduled tasks.
After repair, a warm success still reuses valid results and editing the
test alone reruns the boundary task.
