# Require checks in an existing workspace

To add Habitat checks while keeping your own tools and hooks,
[start with the checks-only setup](#adopt-the-check-while-keeping-your-own-tools).
If you already use the preset, [review changes to your selection](#review-a-manual-change-or-adopt-the-check)
or [require an additional task](#require-a-local-task). A separate
[CI comparison](#require-inherited-policy-coverage-in-ci) can catch edits to
the reviewed record itself.

## Review a manual change or adopt the check

Install the matching CLI and SDK first. Follow the [upgrade guide](upgrade-workspace.md#upgrade-the-cli-and-sdk)
or [install the pair directly](#adopt-the-check-while-keeping-your-own-tools).
Compare the initial proposal with the projects and local rules you intend
to cover. Repeat this review after changing a selection,
overlay, baseline or selected rule file. If a tracked record disappears,
restore it from Git before reviewing any change.

```sh
bunx --no-install habitat resolve --json
bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run
```

Inspect every addition, removal and changed digest. Compare each owner,
root, selected blueprint, version and rule source with the intended change.
If the selection is right, record it and inspect the diff.

```sh
bunx --no-install nx generate @habitat-ai/cli:review-policy
cat scripts/habitat/required-policy.json
```

## Adopt the check while keeping your own tools

For an existing Bun and Nx workspace, install the matching CLI and SDK
directly with Bun. For example, a new consumer can install the CLI at
the root and the SDK in the packages that import it.

```sh
bun add --dev --exact @habitat-ai/cli@0.47.0
bun add --exact @habitat-ai/sdk@0.47.0
```

If you already use the preset, [upgrade the pair](upgrade-workspace.md#upgrade-the-cli-and-sdk)
first. Both paths use the [selection review](#review-a-manual-change-or-adopt-the-check)
above. Keep your reviewed record and protected approval separate from
setup. Repeating setup never approves a changed selection.

1. [Align the workspace toolchain](adopt-workspace.md#align-the-workspace-toolchain). Keep Nx,
   `@nx/eslint`, ESLint and Biome in the root dependencies. For the
   supplied flat config, also install `@nx/eslint-plugin` and
   `@typescript-eslint/parser`. Match the Nx versions.
2. In `package.json`, list the root scripts Nx should expose in
   `nx.includedScripts`. Leave out `check` so Nx cannot invoke its
   own scheduler. Use `[]` if there are none. Move independent work
   from a custom `check` script to its owner's `verify` target. For example,
   rename the original script to `product:check` and let `host:verify` run
   `bun run product:check` from the workspace root. Keep any existing
   verification steps. Calling `bun run check` inside `verify` would start
   the scheduler again.
3. Check every selected project and every project receiving native
   work, even if it has no Habitat selection. Where `check` is missing,
   add `"check": { "executor": "nx:noop" }` inside `targets`. Nx applies
   defaults to existing targets. Retain your required `typecheck` and
   `verify` targets. [Record the tasks that must survive deletion](#require-a-local-task)
   in the reviewed file. If a selection uses Grit, follow the [installation
   instructions](install-cli.md#run-policy-checks-offline) under your own trust policy.
4. Preview the wiring and resolve the reported conflicts. For example,
   move a test exclusion out of `namedInputs.default` into an input
   used only by native tasks that need the exclusion. Check references
   to other named inputs too, including project overrides. If a wildcard
   like `check:*` replaces policy inputs, give `check:policy` its own
   default with `"inputs": ["..."]` in `nx.json` to keep the inferred inputs.
   Keep any additional inputs required by your workspace.

```sh
bunx --no-install nx generate @habitat-ai/cli:init --checks-only --dry-run
bunx --no-install nx generate @habitat-ai/cli:init --checks-only
bun run check
```

The generator installs the caller and tooling project, wires the check
in Nx and upgrades recognized preset scripts. It leaves package installs,
trust settings, compiler configuration and Git hooks to you. If you used
the earlier CI example, remove its `capture` entry under
`targetDefaults["check:policy"]` in `nx.json` and replace the helper and
approval using the [protected comparison](#require-inherited-policy-coverage-in-ci).

Confirm the verified count matches your review. For Grit, check that a
selected rule actually ran. Make a native check fail deliberately,
confirm `bun run check` fails, then repair it. Repeat the preview and
expect no file changes. Chain `bun run check` into your pre-push
hook and confirm a failure stops the push. In custom CI, invoke
`bun scripts/habitat/check.mjs --ci` for builds, checks and tests in
one run. Keep the [protected comparison](#require-inherited-policy-coverage-in-ci)
when CI must detect edits to the reviewed selection itself. Commit the
caller, reviewed record and changed configuration together.

| If the check reports | What to inspect |
| --- | --- |
| Missing owner or changed selection | Restore the named manifest or local rule, or review the intentional change. |
| Missing task or edge | Inspect `bunx --no-install nx show project <owner> --json`. Keep `"..."` in project `check.dependsOn` when extending preset dependencies. |
| Inactive boundary check | Check that the owner runs `eslint .` from its root, including tests. Keep `@nx/enforce-module-boundaries` at error severity on the reported file. In custom flat config, import `requireBoundaryGraph` from `@habitat-ai/cli/nx-check` and include `requireBoundaryGraph()` in the exported array. |
| Source missing from Nx | Check the reported path against [Git and Nx ignores](verify-workspace.md#restore-a-file-missing-from-nx). A passing sibling can keep the task in the graph. |
| No workspace verification | Restore `scripts/habitat/project.json` and the preset caller. Use native `nx run` for focused work. |

## Require a local task

In an existing workspace, add `requiredTargets` alongside `owners` in
`scripts/habitat/required-policy.json`. Keep the existing owners. A native
Nx project can require a task even when `owners` is empty.

```json
{
  "schemaVersion": 1,
  "owners": [],
  "requiredTargets": [
    { "project": "manager-tools", "target": "check:effect" }
  ]
}
```

Keep the team's executable `check:effect` target. Add it to the same
project's `check.dependsOn` and preserve other dependencies. The object
form keeps the name local even if a project called `check` also exists.

```json
{
  "check": {
    "executor": "nx:noop",
    "dependsOn": ["...", { "target": "check:effect" }]
  }
}
```

Use `target` for a team-defined task. Habitat verifies that Nx schedules
one finite, executable task from that project's check. Local `nx:noop`
targets can group extensions. Existing direct dependencies stay direct.
Your team owns the command's behavior and cache inputs.

For a project using Habitat's Effect compiler, use
`{ "project": "@example/words", "preset": "diagnostics:effect" }`.
This also verifies the selected configuration, compiler command, working
directory and required inputs. List each task once. Leave optional work
out of the list. Existing projects opt in explicitly.

Selection review and check-only setup preserve your requirements. To
rename a task, change its declaration, dependency and reviewed name
together. Run `bun run check` and the pre-push hook, then update any
[independent approval](#require-inherited-policy-coverage-in-ci) through
its own review. To roll back, restore the matching package pins, lockfile,
project configuration and reviewed file together.

## Allow optional Grit subjects

A compatibility Grit rule with deliberately optional subjects can use
`"allowNoMatch": ["no_debug"]` on its specific owner in the reviewed file.
This permits only `no-matched-acquisition-roots`. The rule and its report
remain required. Advisory findings are allowed on advisory rules.

## Require inherited policy coverage in CI

For independent approval, protect the workflow, caller, dependency pins
and approved copy of `required-policy.json` outside the candidate's control.
Use the [matching Bun example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.47.0/apps/habitat/test/fixtures/required-policy.mjs)
as `scripts/required-policy.mjs`. [Declare that file as a repository
tool](source-placement.md#declare-a-repository-tool-or-test) and review the selection before
approving it. A closed file scope names just the caller. Protect the
script's contents separately. Run on a clean revision with
`APPROVED_POLICY` pointing to the protected file.

```sh
bun install --frozen-lockfile
bun scripts/required-policy.mjs "$APPROVED_POLICY"
```

The example compares the two records, runs the same CI check without
cached results and confirms the revision stayed clean. Review package
pins separately. An unchanged selection can survive a package upgrade.
A focused command, a graph preview or a successful direct `habitat check`
covers less than the full workspace check. None can prove that undeclared
code has the right owner or defend against a compromised runner.
