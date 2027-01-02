# Add local checks to a Habitat project

Use a **local blueprint** when a new project needs its own rules and file
selection. Use an **overlay** to add a rule to an owner that already selects
a Habitat blueprint. In both cases the SDK supplies the built-in rules. Your
repository owns the selections and the extra checks.

This guide uses the greeting example in the [CLI quickstart](../../apps/habitat/README.md#build-your-first-command).
The [SDK guide](sdk/sdk-reference.md#other-blueprint-guarantees)
explains how Habitat resolves definitions.

## Start with the generated workspace

Follow the quickstart through the first command in a new Git repository.
In an [existing Bun and Nx repository](cli/adopt-workspace.md#adopt-an-existing-bun-nx-repository),
`nx add` initializes the CLI. Review the preset and preserve any existing
scripts and hooks. The tool below uses `nx:noop` for `check`. It depends on
the preset's `check` dependencies or equivalent wiring to schedule its
checks. Run the example generator only where its names and directories are
available. Use the workspace CLI. Check the [Grit installation](cli/install-cli.md#run-policy-checks-offline)
if the first evaluation reports a setup failure.

Keep the version in `services/greeting/habitat.toml`. The overlay adds a
rule without changing the service selection. The examples below use a new
Greeting project. On `service@11`, look for `service_v11_client_lineage`
instead of `service_v12_client_lineage`. For older versions, follow the
[service upgrade guide](cli/upgrade-workspace.md#service-policy-upgrades)
before comparing the results below.

| Project root | Selected SDK definition |
| --- | --- |
| `apps/greeting` | `app@3` |
| `services/greeting` | `service@12` |
| `resources/words` | `resource@3` |
| `resources/words/providers/dictionary` | `provider@1` |
| `plugins/cli/topics/greeting` | `plugin-cli-topic@3` |

The generated topic calls `defineCliTopicPlugin` directly. Version 3 accepts
the generated flat layout and groups with commands only in descendant
directories. Keep the generated topic selection for this example.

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

Inspect the catalog and preview the change to the reviewed selections.

```sh
bunx --no-install habitat resolve --json
bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run
```

In the catalog, find the SDK applications under `catalog.applications` with
`provenance.kind` set to `policy-pack`. The copy rule has local provenance.
Find `no_debug` under `catalog.compatibility.rules`. Expect the proposal
to add `greeting-copy` and update the service with its overlay. If any
other owner changed, investigate before proceeding.

```sh
bunx --no-install nx generate @habitat-ai/cli:review-policy
cat scripts/habitat/required-policy.json
bunx --no-install habitat check --json
bun run check
```

Commit the record with your local policy files. The direct check shows
the evaluations. The workspace check also verifies the task graph and
compares discovery with the reviewed selections. Expect six reviewed
owners. The overlay adds a rule to the existing service.

In the check result, confirm that `applications` includes both
`copy_no_exclaim` and `no_debug`. If either is missing, check the tool's
manifest or the overlay's owner registration.
For each required rule, look for `status` equal to `pass` and
`disposition.kind` equal to `evaluated`. A `not-applicable` row means
the rule did not evaluate any file.

To narrow the check, use the project name with `--owner`. Expect ten
results for the owner and nine for the instance. Only the owner includes
the `no_debug` overlay.

```sh
bunx --no-install habitat check --owner @example/greeting-service --json
bunx --no-install habitat check --instance @example/greeting-service --json
bunx --no-install nx show project @example/greeting-service --json
bunx --no-install nx run @example/greeting-service:check:policy
bunx --no-install nx run greeting-copy:check:policy
```

In the service project's `targets`, look for
`habitat:application:@example/greeting-service:service_v12_client_lineage`
for the SDK's client rule and `habitat:rule:no_debug` for your overlay.
Use either target to isolate a failure. Run `check:policy` to check the
owner's full selection in one pass.

Try one change at a time, rerun `bunx --no-install habitat check --json`
and undo each change before the next one.

| Change | Expected failure |
| --- | --- |
| Add `export { contract as api } from "./service/contract.js";` to `services/greeting/src/client.ts` | `service_v12_client_lineage` |
| Replace `"Hello."` with `"Hello!"` in the tool | `copy_no_exclaim` |
| Add `console.debug("trace")` in `services/greeting/src/client.ts` | `no_debug` |

## Keep coverage through an upgrade

Try removing `.habitat/index.json` temporarily. The direct command can
still pass the remaining rules. The workspace check should name the
service's missing overlay. Restore the index. In `services/greeting/project.json`,
temporarily replace `"..."` in `targets.check.dependsOn` with the entries
from `nx.json` under `targetDefaults.check.dependsOn` except `check:boundaries`.
Keep `diagnostics:effect` in the service list. Run `bun run check`. Even
if another project schedules the task, expect a missing service edge.
Restore `"..."` to inherit the preset dependencies before continuing.

[Upgrade the CLI and SDK together](cli/upgrade-workspace.md#upgrade-the-cli-and-sdk).
Review the migration plan before applying it. The CLI's greeting migration
can update a recognized generated service and its reviewed policy entry.
Check that the local blueprint and overlay are still selected. Inspect any
changed definitions or rule files before approving them.
For an earlier preset, [review the initial selection](cli/require-checks.md#review-a-manual-change-or-adopt-the-check)
and [run the checks-only initializer](cli/require-checks.md#adopt-the-check-while-keeping-your-own-tools).
Run `bun run check --skip-nx-cache` and repeat the three failure cases
above. Restore each edit. Run `bun run check` again to exercise the cache.

For independent approval, follow [Require inherited policy coverage in CI](cli/require-checks.md#require-inherited-policy-coverage-in-ci).
To roll back, restore the previous source, manifests, lockfile, selected
definitions, check configuration and matching approval. Run `bun install --frozen-lockfile`
and check the restored workspace.
