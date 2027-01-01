# Nx Agent Workflow

This document defines the intended Nx posture for agents working in Habitat.

## Core Rule

Use Nx first for workspace truth.

When an agent needs to understand:
- what projects exist
- where a project lives
- what tags or targets a project has
- what generators or tasks are available

the first hop should be the Nx CLI and the official vendored Nx skills, not ad hoc grep or file-by-file exploration.

## Official Nx Skills

Use the official Nx skills if your downstream agent environment installs them globally.

This repository does not own the canonical managed distribution path for those skills.

## First-Hop Commands

Start with:

```bash
bunx nx show projects
bunx nx show project <project-name> --json
bunx nx graph
```

Use Nx generators and Nx task execution when the relevant official Nx skill indicates that a generator or task is the right workflow.

## Cache And Daemon

Use Nx cache by default.

If unchanged builds keep reporting cache misses, suspect bad task `inputs` / `outputs` before assuming Nx cache is broken.

If you see daemon `EPIPE` errors or a disabled-daemon marker, treat that as a local latency problem first, not proof that cache correctness is broken.

The local recovery loop is:

```bash
bun run nx:reset
bun run nx:doctor
```

If the behavior still looks wrong after that, rerun once with `NX_DAEMON=false` before assuming the workspace config is incorrect.

## Division Of Labor

- **Nx CLI + official Nx skills**: workspace/project truth, targets, generators, task execution conventions
- **AGENTS lattice**: repository routing, Habitat-vs-Rawr-vs-Marketplace destination rules, domain-specific guardrails
- **Nx**: also establishes project membership and project-level dependencies
- **TypeScript**: statically resolved symbols, types and imports; for dynamic dispatch, use registration or runtime evidence
- **ripgrep**: text location
- **Narsil** (optional): a locator for reference and symbol-usage search and plain-language search, where someone has it running. It is not an authority: verify candidate edges in source; a missing search result does not disprove an edge

Narsil trial note (November 2026): the stock build located one of two
plain-language targets. Its language-server mode and neural search were not
evaluated. The decision is recorded in project memory under "narsil"; recall it
with the command in `AGENTS.md` "Project Memory".

Do not add repo-local `.mcp.json` here.

## Target Vocabulary

Project kinds share the same foundational CI vocabulary:

- `build`: produce the project's ordinary build output
- `lint`: run the one workspace-owned source hygiene and static lint task
- `typecheck`: typecheck production source
- `test`: run the project's behavior tests
- `check`: compose the required project-quality prerequisites through Nx

Use `check:test` and `check:tools` only as internal typecheck leaves when a
project has separately compiled test or tool sources. Use
`acceptance:<capability>` only for a distinct installed, native, or boundary
behavior. Do not create package-specific synonyms for these targets.

`lint` is intentionally workspace-owned rather than repeated per project. The
root routes directly to `habitat:lint`. Project checks share that one uncached
task through `nx.json#targetDefaults`.

Pull requests run `bun run ci:affected` and then `bun run lint`. This workspace
uses project-based selection (`affected.legacy` in `nx.json`). A selected check
can already run lint, so the separate gate can repeat the scan. It also runs
when Nx skips every task. For example, Nx ignores a tracked file matching
`.gitignore`, while the platform's Biome configuration sets
`vcs.useIgnoreFile` to `false`. Merge groups and pushes to `main` run
`bun run ci`, which includes workspace lint once.

When a pull request affects the SDK, `ci:affected` selects
`@habitat-ai/sdk:acceptance:packed-runtime`. It depends on
`runtime-harnesses:acceptance:packed-runtime`, which groups the five installed
checks. SDK-only changes run those checks without the harness unit suite.
Full CI reaches the same checks through `runtime-harnesses:test`.
For focused SDK unit tests, use `bunx nx run @habitat-ai/sdk:test`.

Shared dependencies, cache inputs, and outputs belong in
`nx.json#targetDefaults`. Keep an explicit project target only when it declares
real graph behavior that differs from the shared kind. Otherwise let Nx infer
the package script. Each resolved task has one command owner; a leaf command
must not start another Nx scheduler. See
[[../../openspec/changes/archive/2026-08-05-complete-agent-plugin-lifecycle-public-interface/design#Required checks follow the Nx graph|the archived Nx design record]].

## Check runtime cache behavior

Run `bunx nx run @habitat-ai/sdk:test -- test/runtime-cache.test.ts` to check
that runtime typechecks include upstream tests and each build claims only
its own runtime artifacts. Typechecks must claim none of those files.
Repository Ratchet runs the runtime builds on a fresh runner before ordinary
checks start. It moves the cold outputs aside, requires local cache hits on
the second run and compares every relative path and byte. The ordinary graph
can reuse the job's local cache and the verified outputs. This step runs on
full checks and on pull requests that affect the SDK, a runtime project or
the workflow itself.

When upgrading the pinned Nx version, compare the repository test's internal
membership calls with `nx show target inputs` and `nx show target outputs`
using `--check`. Confirm that an omitted source or declaration fails and that
`NX_PROFILE` still distinguishes execution from restoration. The definition,
harnesses and compiler tests cover cross-owner writes, non-emitting typechecks
and stale compiler results. Run `bunx nx run runtime-compiler:acceptance:nx-cache`
for the compiler case.

## Verify production source placement

The platform's `habitat:check` runs the installed `habitat resolve --placement`
once per check graph. It stays uncached because a new file can appear outside
every known project's inputs. Nx still reuses valid results for the individual
policy targets. A focused `check:policy` run covers only the selected owner.

To inspect a failure, run `bunx --no-install habitat resolve --placement --json`
from the repository root and read `placementIssues`. Move production code into
its declared owner. For a repository tool, test or archived example, declare
the exact file in a qualified [repository scope](../product/cli/source-placement.md#declare-a-repository-tool-or-test).
Then rerun `bun run check` with the existing cache.

## Run Effect diagnostics in the platform

From the repository root, run `bunx nx run habitat:diagnostics:effect`. The
first run builds the workspace declarations used by SDK consumers. A missing
declaration can hide a discarded Effect even when the compiler lists the
consumer file. Nx restores or rebuilds those outputs before the check. Every
project's `check` shares this one task. This includes pre-push, affected CI and
full CI.

Only the diagnostics command sets `--checkers 1`. This pins the
[type-checking order](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
for the shared project. With the same declarations, both stock TypeScript
7.1.2 and the Effect build reported TS2315 on Inngest's generic
`GetFunctionInput` with four checkers and accepted it with one. Recheck
that control when updating the compiler. Leave the language server arguments
and Nx parallelism unchanged.

### Connect an editor

From the workspace root, run `bunx nx run habitat:diagnostics:effect` before
starting the server on a fresh checkout. It builds the declarations that let
the editor recognize SDK calls as Effects. Run it again after changing a
workspace package's public types.

Set the TypeScript language server command to the absolute path of this
checkout's `node_modules/.bin/effect-tsgo` and pass these arguments in order.

```text
tsc@7.1.2 --lsp --stdio
```

This is [Effect's direct launch](https://github.com/Effect-TS/tsgo/blob/%40effect%2Ftsgo%400.79.0/README.md#run-the-patched-tools-without-patching).
It leaves the existing `tsc`, TypeScript API and package installations intact.
The [Effect v4 language service](https://effect.website/docs/v4/getting-started/devtools/)
reads the `@effect/language-service` plugin options from
[`tsconfig.base.json`](../../tsconfig.base.json). Selecting the workspace's
ordinary TypeScript 5 compiler alone will miss the Effect diagnostics.

To check the connection, open a source file in the workspace and add this
unsaved example.

```ts
import type { TelemetryResource } from "@habitat-ai/sdk/telemetry"

export function read(telemetry: TelemetryResource) {
  telemetry.readDiagnostics()
}
```

The call should report `TS377001`. Add `return` before the call, confirm the
diagnostic clears and discard the edit. If the editor cannot resolve the
import, check the declaration build. If it resolves the import but misses
the diagnostic, check the active server command and whether a nearer
TypeScript config replaces the inherited plugin list.

### Keep the check useful

The [workspace project](../../tsconfig.json) includes source, fixtures, tests
and tools. Owner typechecks still enforce their own compiler options. The
[activation test](../../scripts/habitat/effect-diagnostics.test.ts) compares
the file set and checks that discarding a real SDK Effect fails while returning
it passes.

Use the [native API settings](https://github.com/Effect-TS/tsgo/blob/%40effect%2Ftsgo%400.79.0/README.md#configuration)
to review stability warnings. The platform uses specific unstable modules
for its Effect platform, HTTP, telemetry and MCP adapters. Only the two SDK
client fixtures opt into the three experimental MCP client exports they need.
A new use outside those files should still produce a warning. Prefer a stable
API where it covers the same behavior. Keep any necessary exception as narrow
as the dependency and test that another caller still gets a diagnostic.

## Repo Documentation Policy

- Keep repo-owned routing and invariants in `AGENTS.md` and nested `AGENTS.md` files.
- Do not add a repo `CLAUDE.md` just because Nx can generate one.
- Do not turn this repository into the canonical managed source for globally installed Nx skills.
- Integrate Nx guidance into the existing lattice rather than letting Nx-generated docs overwrite repo-owned router documents.

## Future Seam

This repo intentionally keeps a clean seam between:
- vendor-managed Nx foundation content
- repo-owned routing and domain guidance

That seam should make later AGENTS generation/autostub work easier, but this repo is not introducing AGENTS generation in this slice.

## Deferred

Hosted or managed Nx connectivity is intentionally deferred.

If we revisit it, do it as a hosted/managed service rather than per-client local stdio wiring.

Revisit it only if there is real leverage from:
- shared multi-client connectivity
- Nx Cloud / CI integration
- long-lived process communication that stdio does not handle cleanly
