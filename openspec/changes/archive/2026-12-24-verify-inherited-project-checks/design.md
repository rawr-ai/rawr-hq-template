## Context

In the [installed greeting example](https://github.com/rawr-ai/rawr-hq-template/blob/fde353f42bfd4f395f056222cde22396ec134371/docs/product/extend-policy.md)
removing a service overlay left 17 successful applications. Removing a
service's boundary dependency left all 18 successful applications and
only five of six boundary tasks. Moving the dependency to a tool left the
set of task IDs unchanged. Removing the observer itself still let Nx exit
zero. The author needs to know which expectation broke and how to fix it.

## Goals / Non-Goals

Keep one `bun run check`, one graph and one policy execution per owner.
Preserve native focused commands, local constraints, legitimate empty
projects, upgrades and the pre-push hook. The supported caller detects
ordinary drift. Protecting against replacement of that caller, approving a
revision independently and identifying never-declared production files
are separate responsibilities. The repository's producer scheduling stays
unchanged.

## Decisions

### Remember the selection across discovery

Keep a small, committed `scripts/habitat/required-policy.json` beside the
existing tooling project. The preset starts empty. Record owner, manifest,
selected definition and origin, local overlay and a portable content
binding per owner. Bind the selected declaration, definition, runner
assets and any overlay scope and baseline. Exclude inspected source,
machine paths, unrelated definitions and incidental SDK version changes.
Use the catalog to verify all selected rules project once. A count cannot
distinguish a weakened rule. One workspace hash would force a generator
to refresh unrelated owners.

The record is a review input. It grants no rule selection. Use the same
Nx Tree write as a generated service or greeting to add just its new
owners. Bind their staged manifests to the immutable installed definitions.
Preserve earlier entries, including ones that no longer resolve. Leave an
unadopted service generator independent. For manual changes and existing
selections, provide a deliberate native Nx review generator with dry run
and a readable diff. Restore a lost expectation from version control.
A repeat initializer or check must never relearn requirements.

### Check the graph Nx is running

Use a small installed caller behind the preset script. Invoke the local
Nx binary once. Keep the existing tooling project's uncached `check` as
the place to inspect [the executor context](https://nx.dev/docs/reference/devkit/ExecutorContext).
Require that executor to confirm its successful verification to this
caller in a fresh private directory. Require both the confirmation and
a successful Nx exit. Remove the directory even on failure. No per-task
receipts, log parsing, persistent state or extra projects. A missing
tooling project can leave a green run. An ordinary [post-task hook](https://nx.dev/docs/reference/devkit/PostTasksExecutionContext)
can also disappear and lacks the graph's dependency edges.

Validate the effective projects, required registrations, scheduled tasks
and direct, discrete owner edges. Reuse the preset and catalog projections to check
effective options, configurations, overrides and inputs. A native task's
existence alone does not show that it still runs its evaluator. Preserve
consumer additions. Delegate completion, failure and cache reuse to Nx.
Keep focused and affected execution distinct from a full verified run.
Inspect the owner’s effective named inputs and the edges to declared
`typecheck`, `verify` and preset-managed Effect diagnostics. Preserve
native extensions outside the selected catalog.

### Keep approval outside the candidate when required

The CI example takes one independently protected owner record, compares
it to the workspace record and invokes the same caller with `--ci` and
`--skip-nx-cache`. It checks the clean revision before and after the run.
The owner executor already checks results, so the old CI command override
and per-owner capture files can go. The consumer protects the caller and
dependency pins. An independent hosted trial belongs to HAB-109.

### Put execution checks where the result is produced

Keep the existing owner projection and its precise inputs. For enrolled
projects, check the typed owner result in the installed adapter before a
success is cacheable. Compare actual application identities with those
derived from the catalog. Use the catalog's own verdict and dispositions.
Bind evaluation mode and any reviewed compatibility Grit no-match
exceptions to that owner's task identity. Revoke the exception without
changing source and the old success must become ineligible. Never infer
evaluation from cached terminal text. It can describe a different run.

Keep [Nx ESLint](https://nx.dev/docs/technologies/eslint/eslint-plugin/guides/enforce-module-boundaries)
for direct imports. Graph constraints alone missed a real nested-to-root
import. Inspect the effective rule with the consumer's [ESLint API](https://eslint.org/docs/latest/integrate/nodejs-api)
on the applicable project files. Guard unavailable evaluator state in
the task itself. A parent graph can be healthy while the child gets an
empty workspace-data directory. Hash the relevant inputs and prove that
a failed or skipped run cannot prime a successful cache entry. Check flat
configuration and ignores. Register the graph guard in the same ESLint
flat config and require its setting on each applicable file. Include
`bun.lock`, `NX_CACHE_PROJECT_GRAPH` and `NX_WORKSPACE_DATA_DIRECTORY`
in boundary inputs. Nx infers the root ESLint file. A custom helper
imported from elsewhere needs its own input or caching disabled. Preserve
those [native settings](https://nx.dev/docs/reference/nx-json#spread-token)
on re-entry. Inline source suppressions and consumer-specific
tag policies remain subject to the consumer's own review.

## Risks / Trade-offs

The uncached verifier has a cost even on a warm run. Measure it and reuse
one configuration lookup process. Preserve native extensions and existing
consumer policy. Do not turn a focused command or a graph preview into a
claim of full execution. Keep the installed package, Nx and ESLint as
trusted dependencies. No local marker or lock can protect itself against
deliberate forgery by the same checkout.

## Migration Plan

Validate the exact previous preset and current consumer files before
updating owned commands and targets. Preserve conflicts for the author,
including custom schedulers and checks. Keep the installed hook on
`bun run check`. For a manual adoption, review the initial owner record
against known projects. Demonstrate a fresh application, an upgraded
application with extensions and a return to the earlier package pair,
lockfile and matching tracked project configuration.

The 0.28 Nx migration advances matching generated 0.27.x package pins.
It leaves the choice to adopt verification with the author. Reviewing
the owner record and running `init` switch an earlier preset to the new
caller. A custom hook stays in place and must invoke the full check.
