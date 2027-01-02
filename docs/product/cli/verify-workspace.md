# Verify the workspace checks

Run the complete check when you need to know whether every reviewed project
and task still participates. To investigate a failure, [check one rule](#check-one-rule-while-editing),
[trace a production import](source-placement.md#fix-a-production-import) or [find a missing Nx input](#restore-a-file-missing-from-nx).
For pull requests, [choose the checks and lint step](#choose-what-to-check-on-pull-requests).

Check the root `package.json` first. Earlier presets that still run
`nx run-many -t check` directly can pass after losing a required check.
[Adopt the verifier](require-checks.md#review-a-manual-change-or-adopt-the-check) to use
`bun scripts/habitat/check.mjs` instead.

Run `bun run check` from the workspace root. Look for both a successful
exit and `Habitat verified the check graph for N reviewed owners.` The
caller prints the count after Nx finishes successfully, even when Nx hides
successful task logs. Use `bun run check --output-style=static` to see the
individual rule results.

The generated pre-push hook runs the same command. The preset's `bun run ci`
adds builds and tests to that Nx run. Nx can reuse valid results.
Use `bun run check --skip-nx-cache` for a fresh evaluation.

Keep manifests and policy configuration visible to Nx so it can discover your
checks. Run `bun run check` to cover changes that affected selection may skip.

## Check Effects in a generated project

Run `bun run check` or select a single project, for example
`bunx nx run @example/greeting-topic:check`. A generated service and the
greeting packages use their own `tsconfig.json` for both editor diagnostics
and the Nx target `diagnostics:effect`. That project includes `test`. The
build keeps its original source list and output paths. A nested dictionary
provider belongs to the resource's TypeScript project.

If your editor supports a custom TypeScript language server, set its
executable to the absolute path of `node_modules/.bin/effect-tsgo` in this
workspace. Pass these arguments in order.

```text
tsc@7.1.2 --lsp --stdio
```

The preset installs the [Effect compiler](https://effect.website/docs/v4/getting-started/devtools/)
and adds its plugin settings to `tsconfig.base.json`. You choose the active
server. Ordinary TypeScript still builds the packages. In a generated topic,
try the following in a test file.

```ts
import type { TelemetryResource } from "@habitat-ai/sdk/telemetry"

export function read(telemetry: TelemetryResource) {
  telemetry.readDiagnostics()
}
```

With the preset's compiler, both the Effect server and the project check
report `TS377001` on the discarded call. A custom language service may
number `floatingEffect` differently. Compare the rule and source location.
Return the Effect to the caller to clear the diagnostic in both places.
If only one reports it, verify the selected editor command, the nearest
TypeScript project's included files and any local override of `plugins`.

For an existing hand-written project, review its TypeScript inputs first.
If the workspace uses Habitat's Effect defaults, declare the target and
add it to that project's `check` dependencies. For a standard `project.json`,
the following entries under `targets` retain the shared checks with `"..."`.

```json
{
  "check": { "executor": "nx:noop", "dependsOn": ["...", "diagnostics:effect"] },
  "diagnostics:effect": {}
}
```

Keep existing local check dependencies and a separate build config if tests
should stay out of the package. If the workspace already manages Effect or
has a custom Effect check, the preset preserves that choice and reports it.
Review the existing check before adopting another.

## Diagnose a copied project

If a build stops before compilation after you copy a project, check the
Habitat catalog from the workspace root. This works even when Nx cannot
build the project graph.

```sh
bunx --no-install habitat resolve --json
```

- `Habitat catalog resolution rejected during Nx projection` — Look in
  `issues` for `authority-duplicate-instance` (multiple manifests claim the
  same ID) or `authority-anchor-mismatch` (the directory containing the
  manifest differs from the declared anchor).
  Compare the reported `habitat.toml` paths. Habitat can find a manifest
  in a hidden directory that Git ignores, even when `git status` is clean.
- `The following projects are defined in multiple locations` — Even if
  the catalog resolves, check the paths Nx lists for a copied `project.json`.
  For example, Habitat skips manifests under `generated/`, but Nx can still
  find the copied project there.

Keep an inactive snapshot in an archive or move the unpacked copy outside
the workspace. If both projects are active, give them distinct Nx names
and Habitat instance IDs and put each manifest at its declared root.

Rerun the resolve command. In `catalog.instances`, check that each intended
`id` appears once with the expected `manifestPath`. Retry the original Nx
command.

## Diagnose app selection

For `app_v2_selection` or `app_v3_selection`, check that the file calls
the SDK value it imports. Use `@habitat-ai/sdk/runtime/profiles` for
`defineRuntimeProfile` and `@habitat-ai/sdk/app` for `defineApp`,
`defineProcessCatalog` and `defineEntrypoint`. If you import a builder
under an alias, call the alias.

Two valid changes can still fail on `app@2` even when structure passes.

- **Single quotes around the SDK module.** Use double quotes on that import.
- **A provider import in `runtime/profiles/web.ts`.** Version 2 can mistake
  the profile for an entrypoint. Rename it to `web-profile.ts` and update
  the import path. Keep the profile ID and provider selection in place.

[Select `app@3`](#change-one-owners-blueprint) to use either quote style
with direct or aliased imports and keep the profile named `web.ts`.
A provider import in the app’s root `web.ts` still fails. Move the provider
selection into the profile and import the profile in the entrypoint.

## Change one owner's blueprint

Use a matching CLI and SDK that include the desired version. From the
workspace root, run `bunx --no-install habitat resolve --json`. Match
`manifestPath` in `catalog.instances` to the project’s `habitat.toml`.
Read its `blueprint`, `blueprintVersion`, `id` and `ownerProject`. Installing
packages alone leaves existing selections unchanged. If the owner already
selects the desired version, go straight to the checks.

| Current selection | Change in that `habitat.toml` | Expected rules |
| --- | --- | --- |
| `package@3` | `blueprintVersion = 4` | `package_v4_structure` |
| `app@2` | `blueprintVersion = 3` | `app_v3_selection` and `app_v3_structure` |

Keep the owner, roots and proof selections unchanged. If the workspace
tracks reviewed checks, [preview the policy change](require-checks.md#review-a-manual-change-or-adopt-the-check)
with `bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run`.
Expect only that owner’s version and digest to change in
`scripts/habitat/required-policy.json`. Investigate other changes before
repeating the command without `--dry-run` to record the selection.

Resolve again and confirm the selected version. Substitute the actual
`ownerProject` for Greeting below.

```sh
bunx --no-install habitat check --owner @example/greeting-app --json
bunx --no-install nx run @example/greeting-app:check:policy --skip-nx-cache
```

In `applications`, match `instanceId` to the manifest’s `id` and find each
expected `ruleId`. Check for `disposition.kind` of `evaluated` and `status`
of `pass`. Confirm the Nx check passes, then [verify the workspace](#verify-the-workspace-checks)
with `bun run check`.

## Check one rule while editing

If you know the rule, run it directly for a fresh result without starting Nx.

```sh
bunx --no-install habitat check --rule <ruleId> --json
bunx --no-install habitat check --instance <instanceId> --rule <ruleId> --json
```

Use the first form for a compatibility rule and the second for a blueprint
application. To reuse cached results, find the owner's Nx target in
`bunx --no-install nx show project <owner> --json` under `targets`.
For example, after you [declare the documentation tool](source-placement.md#declare-a-repository-tool-or-test),
run its rule alone or check all policies owned by `habitat`.

```sh
bunx --no-install nx run habitat:habitat:rule:document_tools
bunx --no-install nx run habitat:check:policy
```

**Starting from a file?** A rule in another project can cover your file.
Run `bunx --no-install habitat resolve --json` and look for candidates in
both lists using the path relative to the workspace root.

- In `catalog.compatibility.rules`, Grit requires both a matching
  `coveragePatterns` glob and a file or directory in `runner.acquisition.entries`
  that covers the path.
  Run `bunx --no-install nx run <ownerProject>:habitat:rule:<ruleId>`.
- In `catalog.applications`, check the blueprint's Grit files, directories
  and globs in `runner.acquisition.entries`.
  Run `bunx --no-install nx run <ownerProject>:habitat:application:<instanceId>:<ruleId>`.

For Grit, open `runner.pattern.absolutePath` to check for filename exclusions.
For structure rules, inspect the scopes in `runner.structure.absolutePath`
and any `runner.rootBindings` that supply their paths.

Nx inputs can be broader than rule coverage. A rule can report
`disposition.kind` of `evaluated` even when it excluded your file. Read
`status` and `findings`. Nx can replay a cached report. Add
`--skip-nx-cache --output-style=static` to the Nx command for a fresh report.

Focused checks test the current selection. Even `nx run habitat:check`
can pass after an unapproved edit. [Review intentional policy changes](require-checks.md#review-a-manual-change-or-adopt-the-check)
and run `bun run check` to verify the full graph against the reviewed selection,
even if you found no matching rule.

Once Nx schedules a check, an ignore rule cannot hide changes to its declared
local patterns, structure files or baselines. Editing the target of an
allowed symbolic link also invalidates checks that use that file. Independent
rules can reuse their results. When an owner's `check:policy` runs again,
it evaluates the owner's whole selection in one pass.

Grit checks track direct files and the paths and contents selected through
Git. Structure checks track
Git-visible roots and children and their live filesystem kinds. If Grit scans
a directory directly, the rule and its owner run fresh because Grit can read
nested projects that an Nx glob skips.

**Matching filenames in custom Grit rules.** On macOS and Linux, a rule with
`rootPatterns` that selects only files now sees `w/<repository path>` in
`$filename`. The checkout path no longer consumes the argument budget for
each file. Replace absolute prefixes such as `^/` with a pattern that
matches either form, such as `r"^.*/src/service/router[.]ts$"`. Findings use
repository-relative paths.

Habitat passes all selected subjects to Grit together. If a rule selects a
directory directly, the entire invocation keeps absolute paths so Git ignore
rules apply to the same files during the directory walk.

**If Grit skips a file.** Each Grit program must report every file the rule
selects explicitly, even when the rule also selects a directory. Grit still
decides which other files to visit during the walk.

If Grit omits an explicit file, both the rule and its owner fail with
`disposition.reason` set to `InvalidOutput`. This is a coverage error.
Check the path in `disposition.detail`. Restore read access or convert
the file from UTF-16 to UTF-8, then rerun the same check. If the rule now
reports a finding, Grit read the file and found a violation.

If the selection exceeds 256 subjects or 28,672 quoted UTF-16 code units,
the rule reports `SetupFailed` before evaluation. Review the rule’s scope
and use narrower patterns only when they still cover every required file.

The preset starts with an empty `scripts/habitat/required-policy.json`.
The service and greeting generators record the owners they create, each
new package's typecheck and any preset Effect diagnostics they enable.
The resource package checks its nested provider. Commit the file with
the manifests so Habitat can detect deleted owners and tasks.

## Choose what to check on pull requests

**Preset scripts.** Use `bun run ci` to verify the full reviewed graph,
including workspace lint. For faster feedback, `bun run ci:affected`
asks Nx for affected `build`, `check`, `test` and `check:policy` tasks.
For example, a rule owned by A can reject an edit in B even when A's
`check` is unaffected. Requesting `check:policy` directly lets Nx select
the policy task. If a selected check also needs it, Nx schedules it once.

Habitat declares policy paths as [Nx filesets](https://nx.dev/docs/reference/inputs).
For example, a policy covering `packages/*/src/**/*.ts` still checks those
files if a project defines a named input called
`{workspaceRoot}/packages/*/src/**/*.ts`. Other targets can keep using
that name for their own inputs.

If a local structure rule closes a literal directory, Habitat includes
that directory in both the rule and its owner's inputs. For example,
closing `packages/b/test` catches a new `test/notes/draft.md` even when
`pathCoverage` selects only TypeScript. The unexpected child is `notes`.

For an open literal directory, Habitat tracks named children in
`required` and `forbidden`. Without a usable literal name, the scope
adds no input. With one, Habitat tracks the [whole directory](https://nx.dev/docs/reference/inputs#directory-paths)
if `allowEmpty` is true or no literal child is required. A different
child can create or remove that directory. Open `.` always tracks
only the named children.

**Resolve JSON change in 0.43.8.** In `catalog.compatibility.rules`,
`runner.literalInputPaths` replaces `runner.closedDirectoryPaths`. This
optional list includes both directories and child paths. The upgrade
leaves authored coverage and approvals unchanged.

**Check a patterned scope.** With Nx's default task selection, start
from a passing revision. Make one local edit that should fail the rule.
Substitute your owner and rule ID for `tools` and `ops_layout`.

```sh
bunx nx affected -t check:policy,habitat:rule:ops_layout \
  --base=HEAD --explain=stdout
bunx nx run tools:habitat:rule:ops_layout --skip-nx-cache
```

The first command explains selection without running tasks. If it lists
`tools:check:policy` alone, a sibling rule may have selected the owner.
If `tools:habitat:rule:ops_layout` is absent and the forced run reports
the expected finding, the focused task missed the change.

For a committed change, use `--base=HEAD~1 --head=HEAD`. Compare the
whole change when a directory becomes a file. The deletion of a required
child may be what selects the rule. A probe with just the new filename
omits that deletion. For a file that still exists, you can also run
`bunx nx show target inputs tools:habitat:rule:ops_layout --check <path>`.

Cover patterned roots and children explicitly in `pathCoverage`. For
example, include both `packages/*/ops` for the root itself and
`packages/*/ops/**` for descendants. [Review the rule change](require-checks.md#review-a-manual-change-or-adopt-the-check)
and repeat the same edit once the revised rule passes on the original tree.

An affected run can succeed with zero tasks. It cannot tell you that
someone removed a required policy target. Use the full check for that.

By default, [Nx 24 selects tasks by their inputs](https://nx.dev/docs/features/ci-features/affected).
For example, a root TypeScript file outside any project can be an input
to `habitat:lint` alone. The dependency on lint doesn't make `check`
affected, so Nx can skip both tasks. Workspaces with `affected.legacy`
set to `true` in `nx.json` select whole projects instead. Both modes can
skip tracked paths that match `.gitignore` or `.nxignore`.

For affected tasks plus workspace lint, run both preset scripts from
the workspace root.

```sh
bun run ci:affected
bun run lint
```

**Custom CI.** Checks-only adoption leaves `ci:affected` untouched.
If you use `nx affected`, add `check:policy` to the targets you request.
Keep your other checks. To match the preset and include workspace lint,
run both commands from the root.

```sh
bunx --no-install nx affected -t build,check,test,check:policy
bunx --no-install nx run habitat:lint
```

For the full reviewed graph, run `bun scripts/habitat/check.mjs --ci`.

The separate lint step runs even if an affected task already ran lint.
Biome decides which files to read. The generated configuration honors
`.gitignore`. A file listed only in `.nxignore` can still need linting.

## Check files in nested projects

The preset runs `eslint .` from each checked project's root. A resource
can therefore lint a file inside a provider that Nx treats as a separate
project. In the [greeting example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.48.0/apps/habitat/README.md#run-a-first-command), check the
resource's inputs directly.

```sh
bunx nx show target inputs @example/words:check:boundaries \
  --check resources/words/providers/dictionary/index.ts
```

To repair a missing input, keep `"..."` and append
`{ "fileset": "{workspaceRoot}/{projectRoot}/**/*" }` to
`targetDefaults["check:boundaries"].inputs` in `nx.json` if absent.
The [workspace prefix](https://nx.dev/docs/reference/inputs#token-behavior-with-nested-projects)
includes nested projects under that directory. Nx also uses this input
for affected selection when caching is off. A nested README can select
the parent even if ESLint ignores the file.

Inspect `bunx nx show project <owner> --json` to see which inputs Nx uses.
A matching [executor default](https://nx.dev/docs/reference/nx-json#target-default-priority)
for `nx:run-commands` takes priority over the named default. If it applies
to ESLint, narrow its filter or add the required inputs to the matching
ESLint entry. If a project replaces the shared inputs, restore inheritance
or preserve the required inputs explicitly.

Run `bun run check`. Keep the native ESLint plugin's
`{ "fileset": "{workspaceRoot}/eslint.config.mjs", "always": true }`.
The flag keeps the config in the cache key when Nx traces file reads.

If `eslint.config.mjs` imports local constraints, add their files to
`targetDefaults["check:boundaries"].inputs` in `nx.json`. For example,
append `"{workspaceRoot}/config/exceptions.mjs"` to the existing array.
Keep the [Nx spread token](https://nx.dev/docs/reference/nx-json#spread-token)
`"..."` and the preset inputs. An undeclared helper can change while Nx
reuses an earlier result. Set `cache: false` on that target default if
the configuration depends on inputs you cannot enumerate. Change a
constraint alone and verify the ordinary check catches the violation.

## Restore a file missing from Nx

`bun run check` checks that Nx sees each reviewed project's JavaScript
and TypeScript source, including tests, declarations and new files Git
would add. [Nx can omit a file](https://nx.dev/docs/reference/nxignore)
from both the cache key and affected selection while the project still
runs ESLint.

For a dictionary test, inspect both the path and its project.

```sh
file=resources/words/providers/dictionary/test/tmp/keep.ts
git check-ignore -v --no-index -- "$file"
bunx nx show project provider-words-dictionary --json
bunx nx affected -t check:boundaries --files="$file" --explain=stdout
```

If Git prints no match, check `.nxignore` and compare the filename
on disk with `git ls-files`. A case-only rename can leave Git and Nx
using different spellings. Restore the tracked spelling or stage the
rename through a temporary name.

Narrow any matching ignore pattern. Adding `includeIgnored` to a task
input alone cannot restore a missing target.

## Keep compiler output out of ESLint

Prefer `dist/` for disposable output. The preset reserves every directory
named `dist`, even under `test/`. Keep authored files elsewhere. If your
root `eslint.config.mjs` lists `"**/dist/**"` in the boundary rule's
`ignores`, move that pattern to its own entry in the exported array.

```js
{ ignores: ["**/dist/**"] },
```

Suppose the dictionary compiler writes to `test/tmp/compiler/` beside
`test/tmp/keep.ts`. If the root `.gitignore` contains `tmp`, add these
[patterns](https://git-scm.com/docs/gitignore#_pattern_format) after it.
If you used the earlier example, replace its entire three-line block.
The old `tmp/*` pattern hid every new test beside `keep.ts`.

```gitignore
!/resources/words/providers/dictionary/test/tmp/
/resources/words/providers/dictionary/test/tmp/compiler/
```

Add a [global ignore](https://eslint.org/docs/latest/use/configure/ignore)
to the root `eslint.config.mjs` array. Keep `ignores` alone in this entry.
Leave `requireBoundaryGraph()`, the boundary rule and your other settings
in place. For `out-tsc/`, use its exact output path in both files.

```js
{ ignores: ["resources/words/providers/dictionary/test/tmp/compiler/**"] },
```

With compiler output present, run these commands from the workspace root.

```sh
dir=resources/words/providers/dictionary/test/tmp
git ls-files -- "$dir/compiler/"
bunx nx affected -t check:boundaries --files="$dir/keep.ts" --explain=stdout
bun run check
bun run check --skip-nx-cache
```

Expect `git ls-files` to print nothing. Tracked or force-staged output can
still fail the full check. Look for `check:boundaries` on both
`provider-words-dictionary` and `@example/words`. For a new test, pass
its path alone to `--files` so `keep.ts` cannot mask a missed selection.
With Nx 24.2.1, an exception in a nested `.gitignore` can let the full
check pass while affected selection misses both tasks.
