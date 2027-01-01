# Adopt an existing Bun Nx repository

First [align the workspace toolchain](#align-the-workspace-toolchain) on macOS or Linux.
Then choose how much of the setup Habitat should manage.

- If you manage your own tools and hooks, [add just the checks](require-checks.md#adopt-the-check-while-keeping-your-own-tools).
- If you already have a Habitat preset, [upgrade the CLI and SDK](upgrade-workspace.md#upgrade-the-cli-and-sdk).
- For the full preset, review the [Grit install hook](install-cli.md#run-policy-checks-offline).
  The initializer adds trust for that dependency and activates hooks.

Run the following command from the root for the full preset.

```sh
bunx nx add @habitat-ai/cli@0.45.2 --no-interactive
```

`nx add` invokes `init`. Existing nonempty hooks and unrelated Nx/Codex
configuration remain consumer-owned. Run `bun run check` after initialization.
[Check the reported owner count](verify-workspace.md#verify-the-workspace-checks).
Repeating setup keeps the current Nx group aligned. If a tool conflicts,
the generator reports which package to update before writing files.
For an earlier Habitat preset or existing selections, follow
[Review a manual change or adopt the check](require-checks.md#review-a-manual-change-or-adopt-the-check).

Keep `node_modules/`, `dist/`, `.nx/` and `.habitat/cache/` out of Git.
Structure rules check Git-visible files. Unignored installation directories
can appear as unexpected children of a generated service. An ignored
directory can still contain a [second project declaration](verify-workspace.md#diagnose-a-copied-project).

The preset preserves custom flat configs. [Keep compiler output out of
ESLint](verify-workspace.md#keep-compiler-output-out-of-eslint) so parallel builds can remove
and recreate output directories. With the full preset, run
`bun run ci --skip-nx-cache` twice so the second run starts with output present.

The preset creates Bun, Nx, TypeScript, Biome and Habitat scheduler
configuration. You still choose product policy and write any `AGENTS.md`
files your project needs. The preset rejects Bun overrides and resolutions
that replace a pinned root tool, including matches through version ranges.
Rules for other parents or disjoint versions can stay in place.

To try the result, [generate Greeting and run `hello`](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.2/apps/habitat/README.md#run-a-first-command).
Skip repository creation because `nx add` already initialized this workspace.

## Align the workspace toolchain

Habitat supports one toolchain before 1.0. Use Bun
1.5.0, Nx 24.2.1 and Node.js 26.15.1 or a later 26.x release.
Select `"packageManager": "bun@1.5.0"` at the root.
If you declare `bun-types`, use `1.5.0` too. Run `bunx nx report` to
check the installed versions. Before generating a new plan, move any
pending `migrations.json` aside.

If Nx needs an upgrade, finish its
[native migration](https://nx.dev/docs/features/automate-updating-dependencies)
before planning the Habitat upgrade. When changing Nx itself, keep the
`npm` executable bundled with Node on `PATH`. Nx uses `npm view` to verify
the target version's provenance even with `NX_USE_LOCAL=true`. Use Bun
for installs.

```sh
bunx nx migrate nx@24.2.1
bun install
```

Review the manifest changes. If Nx wrote `migrations.json`, review it
and run the following command.

```sh
bunx nx migrate --run-migrations=migrations.json --agentic=false
```

Check `bunx nx report` again. Nx and its matching first-party plugins
should all resolve to 24.2.1. If plugins started on different versions,
follow [Nx's version alignment guide](https://nx.dev/docs/kb/keep-nx-versions-in-sync).
Save or remove the completed plan before generating another one.

## Add a plugin package

The preset includes `plugins/cli/topics/*`, `plugins/web/app/*`,
`plugins/server/{api,internal,mcp,local}/*`,
`plugins/async/{workflows,schedules,consumers}/*`, `plugins/agent/tools/*`
and `plugins/desktop/background/*` as individual Bun workspace patterns.
Declare the package as a `workspace:*` dependency of its app. The package
name must be unique. Existing exclusions still apply.

Bun resolves imports. Habitat checks the blueprint selected in the
package's `habitat.toml`. For a generic plugin with its own `package.json`,
select `blueprint = "plugin"` and `blueprintVersion = 2` explicitly.
Keep a specialized selection such as `plugin-cli-topic` when it applies.
