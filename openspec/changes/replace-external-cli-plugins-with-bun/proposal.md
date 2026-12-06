## Why

`@habitat-ai/cli` currently distributes `habitat plugins` through `@oclif/plugin-plugins`.
That vendor plugin bundles `npm`, directly spawns its bundled `npm-cli.js` (falling back
to `npm` on `PATH`), exposes no supported lifecycle backend hook, and links `npm`/`npx`
into hoisted consumer `node_modules/.bin`. Packaging a private bundled core plugin inside
`@habitat-ai/cli` also failed fresh isolated `--frozen-lockfile` installs on Bun `1.3.14`
with `ENOENT`.

Habitat needs external CLI extensions to execute package-manager lifecycle operations
through the exact Bun runtime running `bin/run.js`, honor Bun's normal install-script
trust rules, and eliminate `@oclif/plugin-plugins` and `npm` reachability without adding a
third Habitat package, changing Oclif's native loader role, or coupling external
extensions to Habitat SDK runtime startup.

## What Changes

- Amend `external-cli-extension-boundary` to admit one app-private native Bun lifecycle
  writer inside `@habitat-ai/cli` (`apps/habitat/src`) for the existing Oclif
  `dataDir/package.json` (`oclif.schema: 1`) while retaining Oclif as the native loader
  for discovery, argv parsing, dispatch, help, `user`/`link` plugin loading, and legacy
  state reads.
- Retain all seven canonical command IDs (`plugins`, `plugins:inspect`, `plugins:install`,
  `plugins:link`, `plugins:reset`, `plugins:uninstall`, `plugins:update`), three aliases
  (`plugins:add`, `plugins:remove`, `plugins:unlink`), existing flags, and the native
  `update` hook, while removing `@oclif/plugin-plugins` and all `npm`/`yarn` reachability
  from CLI-owned external lifecycle.
- Honor Bun's normal install-script trust rules: do not add an extra Habitat trust
  command or auto-trust requested extensions or their transitive dependencies, preserve
  already-explicit `trustedDependencies` in `dataDir/package.json` across `install`,
  `update`, `uninstall`, soft `reset`, and `reset --hard --reinstall`, and report blocked
  lifecycle scripts with the explicit Bun trust action in the existing Oclif data project
  (`bun pm trust --cwd=<dataDir> <package-name>...` or running `bun pm trust` inside
  `<dataDir>`).
- Update the vendor supplier wording in `agent-plugin-command-lifecycle` only where needed
  to keep external and curated plugin channels cleanly separated.
- Amend `app-runtime-realization` narrowly so exact root Oclif command inventory compares
  every loaded root command ID and class identity across two explicitly admitted sources:
  selected Habitat commands (`createOclifSourceBundle`) and the closed app-native command
  set attached via the app-private `attachAppNativeCommand` seam introduced in HAB-14
  (`1413eebe5f28bb93c52fdcfd4f67c86c90dcef02`), preserving `version:check` alongside the
  seven external-extension IDs with no arbitrary root command bypass and zero SDK startup.
- Keep HAB-17 independent of the `0.9.0` release cohort; rebase implementation onto the
  post-`0.9.0` / HAB-14 baseline so `attachAppNativeCommand` is reused directly rather than
  introducing a parallel inventory layer.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `external-cli-extension-boundary`: Admit one app-private native Bun lifecycle writer in
  `@habitat-ai/cli` over the existing Oclif `dataDir` schema with Bun's default trust
  rules and exact-runtime Bun execution, removing `@oclif/plugin-plugins` and `npm`
  reachability.
- `agent-plugin-command-lifecycle`: Replace the `@oclif/plugin-plugins` vendor wording in
  the channel-separation discovery scenario with `@habitat-ai/cli`'s app-private native
  external-extension surface.
- `app-runtime-realization`: Narrowly admit the closed app-native command set (`version:check`
  and the seven `plugins` IDs) alongside selected Habitat commands through app-private
  `attachAppNativeCommand` while preserving exact root ID/class validation, zero arbitrary
  root bypass, zero SDK startup for app-native commands, and selected SDK ownership of the
  curated channel.

## Impact

- `@habitat-ai/cli` (`apps/habitat/src` and `apps/habitat/package.json`) removes
  `@oclif/plugin-plugins` (and its transitive `npm`/`yarn` closure) and owns the private
  native Bun lifecycle commands and `update` hook inside the existing `app@2` blueprint
  scope (`apps/habitat/src`).
- `@habitat-ai/cli/host` public exports remain unchanged (`FINALLY_HOOK`, `createOclifHost`,
  `createOclifSourceBundle`, `writeJsonResult`); `attachAppNativeCommand` remains
  app-private and never opens an arbitrary root bypass for downstream apps.
- No third Habitat package, no new Habitat blueprint kind, no upstream vendor patch/fork,
  and no new Bun runtime floor beyond the existing `engines.bun: ">=1.3.14"` (verified on
  Bun `1.3.14`).
- Affected tests (`native-oclif-extension-roundtrip.test.ts`, `installed-package.test.ts`,
  `projection.test.ts`) and CLI docs update when implementation lands after `0.9.0`.
