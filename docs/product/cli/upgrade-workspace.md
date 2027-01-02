# Upgrade the CLI and SDK

Use these steps for an existing Habitat workspace on macOS or Linux.
For a new adoption, [start with the preset](adopt-workspace.md#adopt-an-existing-bun-nx-repository).

[Plan the upgrade](#plan-the-upgrade), [review the migrations](#review-the-workspace-migrations)
and [apply or resume the plan](#apply-or-resume-the-plan). For a service with
local edits, see [Service policy upgrades](#service-policy-upgrades).

## Check what changes for your app

After [aligning the toolchain](adopt-workspace.md#align-the-workspace-toolchain), use Nx to
upgrade the CLI and SDK as one package group across the workspace.
Test each process's tool list, command help and allowed operations
before rollout. If a process has a restricted inventory, also verify that a
direct call to an excluded operation fails.

Managed CLI commands accept `--json` only when declared. Check each
[command declaration](cli-commands.md#add-a-command-to-a-cli-topic) that uses this flag.
Keep explicit flags for custom output. Set `enableJsonFlag: true` for native
Oclif output. Commands that never offered JSON need no change.

Run `bun run check` after upgrading. If it flags caching or missing inputs
on `habitat:lint`, [refresh workspace lint](#refresh-workspace-lint).
The diagnostic includes a preview for workspaces with custom CI.

For a [private application](source-placement.md#declare-private-application-source) with
nested modules, list their exact paths in `members`. A flat command can
keep its existing `required` list. The framework still selects the routes.

A package entry or production import that reaches a local module under
`vendor/` needs a production owner.
If the entry is unused, remove it. Otherwise move the module under a
selected project and update the [entry or import](source-placement.md#check-a-package-entry).
Unreferenced vendor files need no changes.

If a test builds a web handler context by hand, add
`trySetIdleTimeoutSeconds: () => false` beside `resources` to model a host
that declines the request. Habitat supplies the method at runtime. See
[Allow quiet work on one web request](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/http-services.md#allow-quiet-work-on-one-web-request)
for the supported hosts and cancellation behavior.

To serve a built web app and internal RPC on one port, use the
[shared listener example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/http-services.md#serve-a-built-web-app-and-internal-rpc-on-one-port).
Existing standalone hosts need no changes.

## Plan the upgrade

If you use a [Bun catalog](https://bun.com/docs/pm/catalogs), keep the
dependency references. In a workspace with an array of package patterns,
use `catalog:` with the root `catalog` or `catalog:build` with
`catalogs.build`. Nx updates the selected table. Check both Habitat pins
there. Use matching names even for the default table. Bun accepts
`catalog:default` for a pin in `catalog`, but Nx looks in `catalogs.default`.
Keep each default pin in just one table.

Use [`NX_USE_LOCAL=true`](https://nx.dev/docs/reference/environment-variables)
to plan and apply Habitat migrations with the workspace's installed Nx.
This works without `npm` on `PATH`. On its own, `bunx --no-install` still
lets Nx try to fetch `nx@latest`.

```sh
NX_USE_LOCAL=true bunx nx migrate @habitat-ai/cli@0.49.0
```

Before installing, check the selected SDK's dependencies and optional peers
against the manifests of every participating host, topic and service. When
the plan includes a generated pin migration, leave those pins in place for
that step. Align other SDK pins with the CLI. Keep `@orpc/contract`, `@orpc/server` and any
other direct oRPC pins on `2.0.0-beta.54`, and `typebox` on `1.4.9`. Use `4.2.2` for
`effect` and `@effect/platform-node`. Keep `@effect/opentelemetry` on `4.1.7`
for OpenTelemetry SDK 2. Use `elysia@1.4.34` or `inngest@4.28.0` where the
corresponding optional harness is used. Check overrides and resolutions too.

Generated workspaces and standalone extensions default to TypeScript
`5.9.3`. Existing Oclif hosts using Elysia can keep `5.9.3` or `6.0.3` for
command discovery. Check emitted declarations separately in a consuming
project with `skipLibCheck: false`. If you use Inngest, keep the compiler
that passes that check for your integration.

Keep any temporary TypeScript override for command discovery until you
upgrade the CLI and SDK together to a release whose CLI declares TypeScript
as a required peer. Then remove only that override and keep the workspace
compiler pin. Refresh and verify the Bun lockfile as shown below.

An upgrade can update the root CLI without scheduling a migration for
the generated packages. If all workspaces use exact Habitat registry pins
and should move together, run [Bun's recursive update](https://bun.com/docs/pm/cli/update)
from the workspace root with the version Nx selected. Review the manifest
and lockfile changes before the install below.

```sh
bun update --recursive --exact @habitat-ai/cli@0.49.0 @habitat-ai/sdk@0.49.0 --lockfile-only
```

For an Elysia host, update the peer in the host package with the CLI and
SDK. Keep the same `createElysiaHarness` configuration. Stop the old listener
before reusing its port, including during hot reload. For a rolling change,
start the new process on a different port and verify an application response
before switching traffic. A competing bind on the same address fails with
`EADDRINUSE`.

Existing HTTP apps need no socket settings. To enable
[browser WebSocket calls](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/websockets.md#call-a-service-over-a-browser-websocket),
ship the selected public plugin and matching Elysia harness together.
Use `webSocket.open` if an application resource lives for one connection.
For a private listener, apply `admitHttp` before ordinary HTTP dispatch
and choose whether to publish the document. Check upgrade credentials
separately. If delivery permission can expire while a reply is encoding,
provide a synchronous `webSocket.canSend` check.
When replacing a peer, check that another connection for the same caller
can still make a call and recover an accepted result.
Verify the actual public origin, cookie admission and an HTTP response
before routing browser traffic. To roll back, withdraw the socket client,
drain the listener and restore the old app, manifest pair and lockfile.

## Review the workspace migrations

The `0-43-6-nested-boundaries` migration adds the
[boundary directory input](verify-workspace.md#check-files-in-nested-projects) to the shared
`check:boundaries` default. It preserves additional inputs, your cache
setting and any executor defaults. If you maintain your own defaults or
replace a project's inputs, check the resolved target after applying the plan.

The `0-43-3-affected-policy` migration adds `check:policy` to `ci:affected`
when the root still has the full preset's original scheduler scripts
and excludes them from Nx target inference. It skips customized or
incomplete setups. After applying the plan, check your
[affected target list](verify-workspace.md#choose-what-to-check-on-pull-requests) to include
rules that inspect files in other projects.

The `0-29-0-generated-pins` migration advances exact 0.28.2 SDK pins in recognized
generated services and greeting packages, including the matching CLI in
the greeting app. The separate `0-43-0-greeting-service` migration upgrades
the generated greeting on `service@5`, `service@8` or `service@9`. It checks
the generated source, package pins and selection before changing the
managed client, service manifest and its reviewed policy entry. It aligns
the four example packages and adds `@orpc/client` where needed. For version
5 it also updates the service context and the CLI topic's service map.

No released generator selected `service@10`. If you selected it yourself
or the migration reports a changed file, keep your edits and
[convert the service manually](#service-policy-upgrades). Align the example
packages, review the policy and rerun the saved plan. The migration skips
the greeting once it selects `service@11`. Review other package
selections, custom ranges, catalogs and overrides yourself. [Adopt verified workspace checks](require-checks.md#review-a-manual-change-or-adopt-the-check)
separately after updating the packages.

## Apply or resume the plan

```sh
bun install
bun install --frozen-lockfile
```

If Nx generated a nonempty `migrations.json`, review it and apply the
package-owned changes. Otherwise, skip this command.

```sh
NX_USE_LOCAL=true bunx nx migrate --run-migrations=migrations.json --agentic=false
```

Keep `--agentic=false` when applying the plan. Inside an AI agent, Nx 24.2.1
can otherwise start a guided run. If Nx already printed a runbook, follow
its instructions with the supplied `--run-id` to finish that run.

If you saved an unfinished Habitat plan, review the remaining steps and
resume it with the new CLI. This also works when Nx generated no new plan.
Replace `saved-migrations.json` with the name of your saved file.

```sh
NX_USE_LOCAL=true bunx nx migrate --run-migrations=saved-migrations.json --agentic=false
```

If a migration changes dependencies in child packages, run `bun install`
and then `bun install --frozen-lockfile`, even if it also updates a root
script.
Verify every participating package resolves the selected CLI or SDK before building.

## Verify the upgrade

If project discovery still looks stale after the frozen install, compare
`bunx nx show projects` with `NX_DAEMON=false bunx nx show projects`.
Project names can match even when the daemon still reports old inputs.
If Habitat says `Restore the required inputs`, compare the named target's
`inputs` before changing policy. For `@example/greeting-service:check:policy`,
look at `targets["check:policy"].inputs` in these two results.

```sh
bunx nx show project @example/greeting-service --json
NX_DAEMON=false bunx nx show project @example/greeting-service --json
```

If only the normal command is stale, run `bunx nx reset --only-daemon` in
that workspace and retry the check. This keeps the task cache. If both
commands show the same missing inputs, follow the reported repair guidance.

Before you rerun the full preset, pin `@types/node` to `26.6.12` in the
root `devDependencies` or in the Bun catalog that supplies that entry.
Align any conflicting `overrides` or `resolutions`, then run `bun install`.
The [checks-only refresh](require-checks.md#review-a-manual-change-or-adopt-the-check)
leaves your workspace’s tool versions alone.

When the new preset changes the Biome pin, [refresh workspace lint](#refresh-workspace-lint)
before you run the checks. Run
`bun run check`, build the participating services and exercise an operation
through the host. Confirm the service and the SDK facade resolve the same
`@orpc/server` and, for Effect handlers, the same extension and Effect runtime.
Commit the participating manifests and `bun.lock` together. To roll back,
restore the previous set and run the frozen install.

### A build still includes a renamed or deleted module

In an older Greeting workspace, check `scripts.build` in the `package.json`
of `apps/greeting`, `plugins/cli/topics/greeting` and `resources/words`.
Apply this repair only if the project’s own `dist/` contains just its
rebuildable output. Replace `tsc -p tsconfig.build.json` with
`rm -rf dist && tsc -p tsconfig.build.json` in that script. The generated
service already cleans its output. Leave custom scripts, shared outputs
and files outside that directory alone.

`--skip-nx-cache` bypasses a cache read. It cannot remove an obsolete file
already in `dist/`, which Nx can then cache alongside the new files.
For example, after renaming `runtime/profiles/local.ts` to `north.ts` and
updating the import in `cli.ts`, run
`bunx --no-install nx run @example/greeting-app:build` from the workspace
root. Check that `apps/greeting/dist/runtime/profiles/` contains `north.js`
and no `local.js`.

### A service fails its checks or its client is missing after a build

Upgrading Habitat leaves existing projects’ TypeScript settings in place.
Check the project’s `tsconfig.json` if you see one of these symptoms.

- The structure check reports `tsconfig.build.tsbuildinfo` or
  `tsconfig.tsbuildinfo` as an unexpected child.
- Nx reports a successful build, but a caller cannot load the client.
  An inherited `emitDeclarationOnly` can suppress JavaScript. A workspace
  `declarationDir` can send the types outside the package.
- TypeScript reports `TS5069` because a project disables the output that
  an inherited `mapRoot` or `declarationDir` requires.

If other projects reference this service through TypeScript project
references, keep its composite build. Give each configuration a distinct
`tsBuildInfoFile` outside the service root. Use a reference-aware build
or invalidate that file whenever you clear `dist`.

For a service built independently by Nx, leave the workspace settings
alone. Keep the existing `rootDir` and `outDir` in the service’s
`tsconfig.json`. Set these options under `compilerOptions`. For an existing
Greeting example, make the same change in the service, CLI topic, Words
resource and app.

```json
{
  "composite": false,
  "incremental": false,
  "emitDeclarationOnly": false,
  "declaration": false,
  "declarationMap": false,
  "declarationDir": null,
  "mapRoot": null
}
```

Keep `"declaration": true` in the library’s `tsconfig.build.json`.
The build writes declarations next to the JavaScript in `dist`. If you
want declaration maps, set `"declarationMap": true` in that build file.
The editor also checks tests, whose helpers need no public declarations.
The Greeting app emits JavaScript only.

Move leftover compiler metadata outside the service. If the old build wrote
types into a shared directory, move aside only the outputs you can trace to
this project. From the workspace root, substitute your service’s Nx name
in these commands.

```sh
bunx nx run @fixture/jobs-service:typecheck
bunx nx run @fixture/jobs-service:build --skipNxCache
bunx --no-install habitat check --owner @fixture/jobs-service --json
```

Confirm the build produced both `dist/client.js` and `dist/client.d.ts`.
Load the service’s `/client` export from a caller. If you use the Habitat
preset, run `bun run check` for the whole workspace.

## Windows limits

**Windows is not supported in 0.49.0.** Installed-package acceptance runs on
Linux in CI and separately on macOS. Windows is not tested in CI. In earlier
hosted Windows runs, the package-manager install inside `create-nx-workspace` and the install
of the new pair during an upgrade intermittently stalled past their deadlines,
with the cause not identified. The Windows policy behaviour described below is
kept in the CLI but is no longer tested.

**Windows policy checks.** Habitat can check explicit files with Grit on
Windows. If a selected Grit rule scans a directory, the CLI reports
`cannot evaluate on Windows`, marks the application as an error, and exits
nonzero from `habitat check`. This includes rules whose patterns might work
on Windows in isolation. Run the same selection on macOS or Linux to obtain
a verdict. A catalog rule that resolves
a directory or glob to an explicit file list still gets checked. The bundled
service v1 and resource v1 policies include direct directory scans. A new
preset does not select them automatically. Native structure checks are
unaffected. Codex agent-stop runs only structure checks.

Windows also limits the length of a native command line. A large explicit
file list may exceed that limit. The check returns an error and provides no
partial result. Run the full selection on macOS or Linux.

Habitat's inferred Nx policy targets track the host platform, architecture
and installed Grit executable, even for explicit files. Prefer those targets.
If a custom target wraps `habitat check`, run it uncached unless its inputs
also cover those inputs and the files the rule actually checks.

## Service policy upgrades

New services and the Greeting example select `service@12`. To move an
existing version 11 service, [select version 12 for one owner](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/upgrade-services.md#select-service-version-12-for-one-owner).
You can keep other services on 11.

### Finish the version 11 migration

If the Greeting migration stopped, complete the conversion before
selecting version 12. Upgrade custom managed services with the SDK.
An older blueprint does not restore the previous SDK constructor.

1. In `src/client.ts`, replace the managed `{ contract, construct }` with
   `{ view: router }` only if the caller should get every operation,
   including future ones. Otherwise list individual procedures inline at
   their original paths in every `sealService` call, including private ones.
   See [Give managed callers different operations](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#give-managed-callers-different-operations).
   Keep any standalone `createClient` factory.
2. Declare `@orpc/client` at the same exact version as `@orpc/contract`
   for managed services. From versions 1–7, also remove public contract,
   schema and module DTO exports. Keep only the `./client` entry.
   In explicit topic maps, use `ServiceUse<typeof greetingService>` with
   `useService(greetingService)` and remove the old `Contract` import.
3. Set `blueprintVersion = 11` in the service's `habitat.toml`. Run
   `bunx nx generate @habitat-ai/cli:review-policy --dry-run` and
   [review each change](require-checks.md#review-a-manual-change-or-adopt-the-check).
   Rebuild the service and callers, then run `bunx nx run <project>:check`.
   See [Migrate a service and its consumers to version 11](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/upgrade-services.md#migrate-a-service-and-its-consumers-to-version-11)
   for the caller checks. To roll back, restore the CLI and SDK pins,
   lockfile, source, selections and reviewed policy together.

If `service_v11_client_lineage` flags the whole file, check the direct
factory in `src/client.ts`. Its body must contain only the return statement.
Move setup into a private helper called while constructing the context.
Keep the custom `createClient` options type private.
Rebuild the service and use `Parameters<typeof createClient>[0]` in the
calling package. See [Type the options for a direct caller](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#type-the-options-for-a-direct-caller).

If the rule flags a host type, check the factory signature.
For a service-owned requirement, import the type from
`./service/model/ports/index.js`, use it directly as a parameter or callback
result and write `export type { Port }` under the same name in `src/client.ts`.
Keep independent protocol types with their owner. Remove DTO re-exports,
barrels and aliases that extract a port from the factory signature. See
[Name a capability the host supplies](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#name-a-capability-the-host-supplies).

Versions 7–12 allow stores without SQL migrations. Only SQL files belong
in `db/migrations/`. Versions 8–12 also check direct raw context reads in
router leaves and whole-context spreads in module projections.

To verify the version 11 migration, run `bunx --no-install habitat resolve --json`
and `bunx --no-install habitat check --owner <project> --json` from the
workspace root. Confirm that `service_v11_client_lineage`,
`service_v11_public_face`, `service_v11_effect_bridge` and
`service_v11_context_funnel` were evaluated and passed.
A pass on the older rule does not cover the renamed bridge. Align any
direct native dependencies with the selected SDK. A single physical oRPC
and Effect installation is required. Plain handlers need no bootstrap.
Effect services use only the SDK facade in `src/service/impl.ts`.

## Refresh workspace lint

When moving from the Biome 2.5.15 preset to 2.6.12, choose the path
that matches who maintains your configuration.

**Generated configuration.** Preview the preset again. For an unchanged
2.5.15 foundation it updates the direct tool pin, `biome.json` and
`scripts/habitat/project.json`. The preset retains any extra inputs on
`habitat:lint`, such as an environment variable. If the old
`targets.lint.inputs` array contains comments, the preset stops before
writing. Move those comments just above the `"inputs"` key, leave the
entries in place and repeat the preview. Review the diff before applying it.

```sh
bunx --no-install nx generate @habitat-ai/cli:preset --packageManager=bun --dry-run
bunx --no-install nx generate @habitat-ai/cli:preset --packageManager=bun
bun install --frozen-lockfile
```

**Your configuration.** Keep your own file selection, rules and hooks.
If `biome.jsonc` governs your workspace, keep that file and move any empty
`biome.json` aside before migration. The full preset stops before creating
or filling a `biome.json` that would take precedence over `biome.jsonc`.
For a direct dev dependency, use the following commands. If you use a
catalog or override, update its selection too.

```sh
bun add --dev --exact @biomejs/biome@2.6.12
bunx --no-install biome migrate
```

Review every path in the preview. Even with `--config-path=biome.json`,
Biome can propose changes to nested configurations. If a separate project
such as `archive/` is outside your workspace checks, add `"!!archive"` to
the root [`files.includes`](https://biomejs.dev/reference/configuration/)
and repeat the preview. This excludes the directory from indexing. Keep
active projects in scope. Once the preview covers only the intended files,
apply the migration.

```sh
bunx --no-install biome migrate --write
bunx --no-install biome lint --verbose .
```

Compare the processed paths with your previous run. Biome 2.6 recognizes
more files, including Markdown. Keep your existing coverage when
[adopting the checks](require-checks.md#adopt-the-check-while-keeping-your-own-tools).
The generated configuration disables the new file types with overrides
so `folder.md/real.ts` still runs. Checks-only adoption leaves your
Biome configuration untouched.

**Custom CI.** If the full preset refuses your `ci` script, keep it.
Use the Biome commands above and review the processed files. Then
[adopt the checks only](require-checks.md#adopt-the-check-while-keeping-your-own-tools).
This path expects the 2.6.12 pin and leaves your CI script and Biome
configuration in place.

Run `bun run check` after the upgrade. Nx runs workspace lint once per full
check, even on a warm cache. Running only `nx run habitat:check` can miss
a stale lint target.
