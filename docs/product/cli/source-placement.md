# Fix a source placement finding

Start with the path and code in the [placement report](#check-production-project-locations).
If the file is a [repository tool or test](#declare-a-repository-tool-or-test)
or [private app source](#declare-private-application-source), check its owner.
If the finding names a [command](#check-an-installed-command),
[package entry](#check-a-package-entry) or [import](#fix-a-production-import),
trace the file it loads.

## Check production project locations

Run these commands from the repository root with the matching CLI and SDK
installed. The first shows what Habitat discovered. The second also checks
locations. The third evaluates the rules and locations together.

```sh
bunx --no-install habitat resolve --json
bunx --no-install habitat resolve --placement
bunx --no-install habitat check --json
```

With a protocol-2 pack, the last two commands exit nonzero on a misplaced
project. `habitat resolve --placement` prints the path, code and remedy for
each finding. Scripts that need the full catalog and `placementIssues`
array must use `habitat resolve --placement --json`. Plain `habitat resolve`
still prints the catalog as JSON without checking placement.

Both placement reports list up to 100 distinct findings in order by path,
code and message. When more remain, the plain report and `bun run check`
print the omitted count. JSON reports include `placementTruncation.omittedCount`
only in that case. Fix the listed findings and rerun the same command.

The uncached verifier checks placement once during `bun run check`, even
on a warm workspace. A check filtered by owner, instance, rule or runner
evaluates only the requested rules and can pass while placement fails.

For example, if you see `resources/words/providers/dictionary` in the
findings, check both manifests. The resource selects a shipped `resource`
version at `resources/words/habitat.toml`. Its child selects a shipped
`provider` version at `resources/words/providers/dictionary/habitat.toml`.
Restore the corresponding project definitions and run `bun run check`.
If you meant to retire the provider, remove its remaining source and
[review the selection change](require-checks.md#review-a-manual-change-or-adopt-the-check).
A shared file directly under `providers/` stays with the resource.

The installed SDK's `habitat-pack.json` lists the permitted roots for each
kind. For a misplaced project, move the project to a permitted root and
update its anchor. Local tooling can keep its own rules outside production
locations. Services may use `services/<name>` or
`services/<family>/<name>`. Keep a family directory free of a service
selection when it contains separate services.

A JavaScript or TypeScript file at a production location still needs an
owner when nobody imports it. For example, `apps/retired/worker.ts` can
remain after its project files disappear. Restore the app and its
`habitat.toml`, move the module into an existing app that owns the work,
or remove the leftover file. The check covers Git-visible modules in
catalog discovery, including new files before staging. Discovery skips
directories such as `build`, `dist`, `generated` and `vendor`, even if
Git tracks their contents. [Relative references](#fix-a-production-import)
and [package entries](#check-a-package-entry) have their own checks.
A compiled file alone cannot establish its source.

If the source inventory fails, restore Git access and rerun the full check
before relying on its result.

## Add a local rule

Follow the [worked example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.47.0/docs/product/extend-policy.md)
to give a tool its own blueprint or add an overlay to a service. Keep the
SDK rules intact. Use `structure.toml` for file layout and Grit for a
relationship visible in the selected source.

Give a new rule two passing examples with different local names.
Change only the relationship in a third example and make sure the rule
rejects it. Run the rule with the [installed CLI](install-cli.md#run-policy-checks-offline)
and confirm that it evaluated the intended file. Check resolved imports
and types with Nx and TypeScript. Use tests for behavior.

## Declare a repository tool or test

For `authority-unowned-source`, first decide what runs the file. Put a
worker in the project that owns it. Keep a project's tests in its own
test directory. Root `src/` is reserved. Moving a worker to `tools/`
or giving it a test filename still leaves it without an owner.

Use a local structure rule for a tool or test shared across the repository.
For example, suppose a documentation preview uses `tools/doc/render.mjs`
and `tools/doc/format.mjs`. In a preset workspace, include the existing
`habitat` project in `.habitat/index.json`. Preserve any other owners.

```json
{ "schemaVersion": 2, "ownerRoots": { "habitat": "scripts/habitat" } }
```

In `.habitat/overlays/repository/rules/document_tools/`, create
`baseline.json` containing `[]` and these two files.

**`structure.toml`**

```toml
schemaVersion = 3

[[scopes]]
name = "preview"
root = "tools/doc"
kind = "directory"
mode = "closed"
sourceRole = "repository"
required = ["render.mjs", "format.mjs"]
```

**`rule.json`**

```json
{
  "schemaVersion": 2,
  "id": "document_tools",
  "title": "Check documentation preview tools",
  "placement": { "niche": "repository", "blueprint": "_self", "category": "structure" },
  "operation": { "kind": "check" },
  "ownerProject": "habitat",
  "lane": "enforced",
  "forbids": "unreviewed preview inputs",
  "why": "The preview runs these two files.",
  "remediate": "Restore the tools or review a change to the scope.",
  "message": "Unexpected preview inputs.",
  "pathCoverage": [{ "kind": "exact-path", "patterns": ["tools/doc/**"] }],
  "supportFiles": { "baseline": ".habitat/overlays/repository/rules/document_tools/baseline.json" },
  "runner": {
    "name": "habitat",
    "mode": "structure",
    "files": { "structure": ".habitat/overlays/repository/rules/document_tools/structure.toml" }
  }
}
```

Run `bunx --no-install habitat check --rule document_tools`, then
[review the selection change](require-checks.md#review-a-manual-change-or-adopt-the-check)
and run `bun run check`. If a required file goes missing, restore it at
its Git-visible path or revise the scope and review it again.

Only literal, required direct files receive a role. For a single file,
use `kind = "file"` with its exact path as `root` and omit `required`.
Globs in `allowed` or `pathCoverage`, imports and local Grit selections
cannot enroll more files. Keep those files out of production imports,
package exports and installed commands.

The preset already accounts for its installed `scripts/habitat/check.mjs`
caller and connected `eslint.config.mjs`. Keep the caller unchanged.
Put a custom wrapper in a separate declared tool.

## Declare private application source

Use this role for source private to a native application outside Habitat’s
reserved locations. For example, the app can select its own routes through
React Router. If a Habitat web plugin controls a route, keep it in that plugin.

[Upgrade the CLI and SDK](upgrade-workspace.md#upgrade-the-cli-and-sdk) together. At each app
root, declare a named Nx application in `project.json` and a named package
with `"private": true` in `package.json`. The names may differ. Remove public
entries, package commands and any implicit package index. Keep the host’s
own declarations and build scripts.

Use the [local structure rule above](#declare-a-repository-tool-or-test).
Keep its checker and repository scopes. Append one scope per app to its
version 3 `structure.toml`.

**A command with a flat source directory.** Add
`extensions/command/src/**`, `extensions/command/project.json` and
`extensions/command/package.json` to the rule’s exact-path coverage.
List every direct file in `required`. This directory can contain only
the listed source files.

```toml
[[scopes]]
name = "command_source"
root = "extensions/command/src"
kind = "directory"
mode = "closed"
sourceRole = "private"
required = ["command.ts", "helper.ts"]
```

**A native app with nested modules and assets.** Add `native/guest/src/**`,
`native/guest/project.json` and `native/guest/package.json` to the same
rule’s coverage. Here the route imports a card from a sibling directory
and a stylesheet from `styles/guest.css`.

```toml
[[scopes]]
name = "guest_source"
root = "native/guest/src"
kind = "directory"
mode = "open"
sourceRole = "private"
members = ["routes/guest.$id.tsx", "features/guest/card.tsx", "vite-env.d.ts"]
```

List every Git-visible JavaScript and TypeScript module relative to
`native/guest/src`, including declarations and files nobody imports.
Keep each path under this root and within the same project and package.
`$id`, `[id]` and parentheses are literal in `members`.
Wildcards such as `*` and `?` are invalid. Leave CSS and `AGENTS.md` out of
`members`. To constrain direct children with `required`, `allowed` or
`forbidden`, use a separate scope without `sourceRole`.

**Verify a change.** When you add a helper or route, update the app’s
list and [review the overlay change](require-checks.md#review-a-manual-change-or-adopt-the-check).
Production imports of private modules must come from the same app.
Keep private modules out of checked package entries. Keep tools and tests
out of runtime imports.

1. In `bunx --no-install habitat resolve --json`, find the overlay by
   `ruleId` and `ownerProject` in `catalog.compatibility.rules`.
   `catalog.applications` lists blueprint applications.
2. Run `bunx --no-install habitat resolve --placement --json`. Require exit
   code zero and exactly one top-level `privateSources` row per expected
   app root, such as `native/guest`. Its `name` is the Nx project name and
   its `members` are sorted workspace-relative paths. Fail the selected
   app’s check if its row is missing, even when removing both source and
   scope makes placement pass.
3. In `bunx --no-install habitat check --json`, find the rule’s result in
   the top-level `applications` array. Run `bun run check` to confirm the
   live Nx project and the closest owner of each member.

Use the app’s native checks to verify route selection, assets and build
outputs. Check declaration files with the type checker. They can be absent
from the bundle.

When the host selects the flat command above, compare the union of the
verified build inputs with `members` from the same revision. Keep independent
per-command expectations, byte checks and load tests. An unused declared
helper must fail that comparison.
A host that excludes the command can verify placement without building
it. Use native checks for test and tool callers and for imports that
require installed resolution.

## Check an installed command

Keep the command in the package that installs it. The workspace root can
name an app launcher with `"bin": { "greet": "./apps/greeting/src/index.ts" }`.
The app package can instead register its own `"bin": "./bin/run.js"`.
Use one registration. Habitat reads the package at the repository root
and at selected projects and reserved project locations, including private
packages. With `directories.bin`, every immediate file is a command.

If `placementIssues` reports `authority-package-command`, follow the named
target from that manifest. Put the launcher in the selected app's `bin/`
or `src/` and use its real, Git-visible path. A role file such as `cli.ts`
declares what to start. The launcher starts it. For a repository tool,
remove the installed command and keep the package script or Nx target.

This checks the launcher's first file. A warm `dist/` directory cannot
establish the source of a compiled command. The full check also examines
source references as described below.

## Check a package entry

Keep repository tools in scripts or Nx targets. A private root package can
still make a tool importable with `"exports": { "./docs": "./tools/render.mjs" }`.
Remove that export. If consumers need part of the tool, move the reusable
code to an appropriate production project and expose its public module.

For `authority-package-entry`, follow the field and target in the message.
The closest project must own production code. Its top-level `test/` tree,
`tsdown.config.ts` and `vitest.config.ts` are for repository use. A resource
can export a module from its own separately selected provider. More
specific rules still apply, such as a service's single `./client` entry.

Habitat checks the root package and packages at production locations. It
checks concrete JavaScript and TypeScript source files named in `exports`
(including conditions and fallback arrays) and in string `main`, `module`,
`browser`, `types` and `typings` fields. It inspects declarations even when
the current host skips a condition.

For example, a root `package.json` with
`"exports": { "./proof": "./vendor/marker.mjs" }` makes the file importable
even if no app uses it. Habitat reports `authority-package-entry` for
`exports[./proof]`. Remove the export to leave the file unused, or move
the implementation into a selected production project and point the entry
at its public module. Run `bun run check` again with the existing cache.

Discovery skips `vendor/`. An import or re-export from production can
still trigger `authority-source-reference` for a file in `src/vendor/`.
For example, `export * from "./vendor/marker"` can load `marker.js` even
when TypeScript finds `marker.d.ts`. Move the implementation and its
declaration together. Habitat checks concrete paths even when Git ignores
the file or the path crosses a symbolic link. Export patterns match live
Git-visible files.

Keep export patterns narrow. For example, `"./*": "./*"` can expose the
package's tests. Point the pattern at `"./src/*"` if that whole subtree
is public, or list the individual modules. A `null` entry contributes no
file, but blocking one spelling can still leave the same file reachable
through an encoded name. Habitat checks all source files matched by the
declared target.

Habitat traces package entries back to source for direct `tsc` builds and
for generated builds that run `rm -rf dist && tsc -p tsconfig.build.json`.
An export can expose a private source through its compiled path. With
`rootDir: "."` and `outDir: "dist"`, a browser condition that names `./dist/test/proof.js`
can publish `test/proof.ts`. Remove the browser entry or point it to a
production module. You can keep compiling the test.

Habitat uses the explicit local compiler layout to identify the source
address, including a separate `declarationDir`. If several files could emit
the same entry and none is eligible, the message lists the candidates.
An empty or stale `dist/` makes no difference. This mapping applies to
package entries. A direct import of a live file under `vendor/` still
needs an owner. Import the public package entry instead. Run the native
build and check the installed package to verify the actual source, output
and any bundler renames.

## Fix a production import

If `apps/greeting/src/format.ts` imports `../test/example.js`, TypeScript
might resolve it to `apps/greeting/test/example.ts`. Both files belong to
the same app, but production cannot depend on test support.
`authority-source-reference` identifies the caller, the written reference
and the destination. Move the shared implementation into production and
import it from the test. If the caller only runs in tests, move it into
`test/` instead.

The full check reads each selected project's Git-visible production
JavaScript and TypeScript sources, including private helpers. It checks
relative module references that the shipped TypeScript compiler resolves
under Habitat's bundler settings, relative triple-slash paths and any
distinct source file at the exact address written in an import. A query
such as `?worker`, a fragment or a percent-encoded character can still
refer to the same file. If a JavaScript file is absent, check the TypeScript
file Bun loads for that address as well.

For a directory import such as `import "./lib"`, check both destinations.
TypeScript may find a public declaration through `lib/package.json` while
Bun follows `main` into `test/`. Point `main` at production code. If you
remove it, check which file Bun loads instead, including a possible
`lib/index.ts`. An explicit `import type` only needs the declaration.

For a private import such as `#example`, check the nearest `package.json`.
If `types` points to production but `bun` or `default` points to a fixture,
move the implementation into production or keep the import in a test.
Habitat checks local alternatives of the matching `imports` key, including
conditions the current host skips. An explicit `import type` only needs the
compiler's type destination. Unused aliases do not create dependencies.

For a name such as `@example/words`, start at the caller's nearest
`tsconfig.json`. Check `paths` and `baseUrl`, including the relative
configurations it extends. Without a `baseUrl`, a path is relative to the
configuration that declares it. If the first match is a declaration, a
value import may still load a later implementation. Keep both in production.
Restore linked or ignored configurations as ordinary Git-visible files.

Keep Nx dependency checks and typechecking enabled. Placement uses the
workspace's local configurations with Habitat's bundler settings. Import
resolution does not load configuration packages or check custom loaders,
alternate build configurations, external packages or computed paths.
Habitat does not trace imports through a build pipeline.
