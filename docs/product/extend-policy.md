# Add local checks to a Habitat project

Use a **local blueprint** when a new project needs its own rules and file
selection. Use an **overlay** to add a rule to an owner that already selects
a Habitat blueprint. In both cases the SDK supplies the built-in rules. Your
repository owns the selections and the extra checks.

This guide uses the greeting example in the [CLI quickstart](../../apps/habitat/README.md#build-your-first-command).
The [SDK guide](../../packages/core/sdk/README.md#other-blueprint-guarantees)
explains how Habitat resolves definitions.

## Start with the generated workspace

Follow the quickstart through the first command in a new Git repository.
In an [existing Bun and Nx repository](../../apps/habitat/README.md#adopt-an-existing-bun-nx-repository),
`nx add` initializes the CLI. Review the preset and preserve any existing
scripts and hooks. The tool below uses `nx:noop` for `check`. It depends on
the preset's `check` dependencies or equivalent wiring to schedule its
checks. Run the example generator only where its names and directories are
available. Use the workspace CLI. Check the [Grit installation](../../apps/habitat/README.md#run-policy-checks-offline)
if the first evaluation reports a setup failure.

In `services/greeting/habitat.toml`, change `blueprintVersion = 5` to
`blueprintVersion = 6`. This selects the version 6 rules used in this
example. Keep the generated source and all other manifests. The
overlay adds a separate rule to the service owner.

| Project root | Selected SDK definition |
| --- | --- |
| `apps/greeting` | `app@2` |
| `services/greeting` | `service@6` |
| `resources/words` | `resource@3` |
| `resources/words/providers/dictionary` | `provider@1` |
| `plugins/cli/topics/greeting` | `plugin-cli-topic@2` |

The generated topic calls `defineCliTopicPlugin` directly. Version 1 still
resolves, but its rule expects a factory and rejects the generated declaration.
Use version 2 for this source.

## Give a tool its own blueprint

The tool checks a greeting string in a sample file. Keep it separate from the
production application. Create these files relative to the workspace root.

`tools/greeting-copy/project.json`

```json
{
  "name": "greeting-copy",
  "root": "tools/greeting-copy",
  "sourceRoot": "tools/greeting-copy/src",
  "targets": {
    "check": {
      "executor": "nx:noop"
    }
  }
}
```

`tools/greeting-copy/src/welcome.ts`

```ts
export const welcome = "Hello.";
```

The blueprint maps each selected label to one file under the project root.
The pattern below matches the literal `"Hello!"`. Give the local blueprint
a distinct identity and choose rule IDs that are unique across authorities.

`.habitat/blueprints/copy-style/blueprint.toml`

```toml
schemaVersion = 1
id = "copy-style"
version = 1

[[rules]]
id = "copy_no_exclaim"
lane = "enforced"
message = "The copy contains an exclamation."
remediate = "Use a full stop at the end of the greeting."

[rules.runner]
name = "grit"
pattern = "no-exclaim.md"
patternName = "copy_no_exclaim"

[rules.runner.acquisition]
kind = "check"
rootRoles = []
selections = ["labels"]

[instance]
manifest = "habitat.toml"
anchorRoot = "project"

[[instance.roots]]
id = "project"
required = true
kind = "directory"

[[instance.selections]]
id = "labels"
root = "project"
kind = "file"
memberPattern = "^[a-z][a-z0-9-]*$"
pathTemplate = "src/{member}.ts"
```

`.habitat/blueprints/copy-style/no-exclaim.md`

~~~~md
# End the greeting with a full stop

```grit
language js(typescript)
`"Hello!"`
```
~~~~

Select the blueprint for the tool. The `ownerProject` names the Nx project.
The `welcome` label selects `tools/greeting-copy/src/welcome.ts`. If you add a
second file named `src/farewell.ts`, add `"farewell"` to `labels` to check it.

`tools/greeting-copy/habitat.toml`

```toml
schemaVersion = 1
id = "greeting-copy"
ownerProject = "greeting-copy"
blueprint = "copy-style"
blueprintVersion = 1

[roots]
project = "tools/greeting-copy"

[selections]
labels = ["welcome"]
```

## Add one rule to the service

Register the existing service root. If the index exists, merge the entry
into `ownerRoots` and preserve the other entries. Removing the index makes
the overlay disappear from discovery even when its files remain.

`.habitat/index.json`

```json
{
  "schemaVersion": 2,
  "ownerRoots": {
    "@example/greeting-service": "services/greeting"
  }
}
```

The runner looks under `services/greeting/src`. Within that directory,
`pathCoverage` selects only `services/greeting/src/client.ts`. The same
selection applies to an ordinary check. Keep the service's own
`habitat.toml` unchanged.

`.habitat/overlays/service-local/rules/no_debug/rule.json`

```json
{
  "schemaVersion": 2,
  "id": "no_debug",
  "title": "Keep service clients quiet",
  "placement": {
    "niche": "service-local",
    "blueprint": "_self",
    "category": "quality"
  },
  "operation": {
    "kind": "check"
  },
  "ownerProject": "@example/greeting-service",
  "lane": "enforced",
  "forbids": "Debug output from the service client.",
  "why": "CLI callers own terminal output.",
  "remediate": "Remove the debug call.",
  "message": "Unexpected debug output from the greeting client.",
  "pathCoverage": [
    {
      "kind": "exact-path",
      "patterns": [
        "services/greeting/src/client.ts"
      ]
    }
  ],
  "supportFiles": {
    "baseline": ".habitat/overlays/service-local/rules/no_debug/baseline.json"
  },
  "hookCheck": true,
  "runner": {
    "name": "grit",
    "files": {
      "pattern": ".habitat/overlays/service-local/rules/no_debug/pattern.md"
    },
    "patternName": "no_debug",
    "acquisition": {
      "kind": "check",
      "roots": [
        "services/greeting/src"
      ]
    }
  }
}
```

`.habitat/overlays/service-local/rules/no_debug/pattern.md`

~~~~md
# Debug output

```grit
language js(typescript)
`console.debug($args)`
```
~~~~

`.habitat/overlays/service-local/rules/no_debug/baseline.json`

```json
[]
```

## Confirm the selection and run it

From the workspace root, use the installed CLI to inspect the catalog. Then
check all selected rules and run the ordinary workspace check.

```sh
bunx --no-install habitat resolve --json
bunx --no-install habitat check --json
bun run check
```

In the catalog, find the SDK applications under `catalog.applications` with
`provenance.kind` set to `policy-pack`. The copy rule has local provenance.
Find `no_debug` under `catalog.compatibility.rules`.

In the check result, confirm that `applications` includes both
`copy_no_exclaim` and `no_debug`. If either is missing, check the tool's
manifest or the overlay's owner registration.
For each required rule, look for `status` equal to `pass` and
`disposition.kind` equal to `evaluated`. A `not-applicable` row means
the rule did not evaluate any file.

With CLI and SDK 0.27.1, the full example evaluates 16 SDK rules and two
local rules. To narrow the check, use the project name with `--owner`.
The service owner has ten results. The service instance has nine because
the overlay belongs to the owner.

```sh
bunx --no-install habitat check --owner @example/greeting-service --json
bunx --no-install habitat check --instance @example/greeting-service --json
bunx --no-install nx run greeting-copy:check:policy
```

Try one change at a time, rerun `bunx --no-install habitat check --json`
and undo each change before the next one.

| Change | Expected failure |
| --- | --- |
| Inside `createClient`, assign `const delegate = createRouterClient` before the return and call `delegate(router, …)` there | `service_v6_client_lineage` |
| Replace `"Hello."` with `"Hello!"` in the tool | `copy_no_exclaim` |
| Add `console.debug("trace")` in `services/greeting/src/client.ts` | `no_debug` |

## Keep coverage through an upgrade

For CI, follow [Require inherited policy coverage](../../apps/habitat/README.md#require-inherited-policy-coverage-in-ci).
Review the proposal on a clean revision. Keep the approved file outside the
candidate's control. In the job, supply its path as `APPROVED_POLICY`.

```sh
bun install --frozen-lockfile
bun scripts/required-policy.mjs require "$APPROVED_POLICY"
```

On 0.27.1, removing `.habitat/index.json` drops `no_debug`. The ordinary
check and pre-push can still pass. The CI example rejects the difference
in `ownerRoots` against the approved inventory.

Check the service's ESLint dependency separately. If the service omits
`check:boundaries` from its check dependencies, all three commands can pass
with six owner policies and only five boundary checks. Inspect the scheduled
tasks with `bunx --no-install nx run-many -t check --graph=stdout`. Each of the
six governed projects should reach its own `check:boundaries` and
`check:policy` tasks. In the generated service, keep `"..."` in
`targets.check.dependsOn` so Nx retains the preset dependencies.

If ESLint reports that it skipped the boundary rule because the project graph
was unavailable, unset `NX_CACHE_PROJECT_GRAPH` and rerun
`bun run check --skip-nx-cache`. This bypasses earlier results for that run.

[Upgrade the CLI and SDK together](../../apps/habitat/README.md#upgrade-the-cli-and-sdk).
For example, moving from 0.27.0 to 0.27.1 changes the root CLI pin in
the Nx plan and generates no migration for the other packages. For this
example's exact registry pins, apply the selected version across the workspace.

```sh
bun update --recursive --exact @habitat-ai/cli@0.27.1 @habitat-ai/sdk@0.27.1 --lockfile-only
bun install --frozen-lockfile
```

Review the manifests and lockfile separately from the blueprint selections.
All 18 rules should still evaluate. Recheck each intended failure. Compare
the new proposal with the approved inventory. The CI example binds the
package version, so even a patch requires a matching approval. For rollback,
restore the previous manifests, lockfile, selected definitions and matching
approval. Reinstall with the frozen lockfile and run the same checks.
