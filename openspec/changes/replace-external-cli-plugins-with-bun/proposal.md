## Why

`@habitat-ai/cli` currently distributes `habitat plugins` through `@oclif/plugin-plugins`.
That vendor plugin bundles `npm`, directly spawns its bundled `npm-cli.js` (falling back
to `npm` on `PATH`), exposes no supported lifecycle backend hook, and links `npm`/`npx`
into hoisted consumer `node_modules/.bin`. Packaging a private bundled core plugin inside
`@habitat-ai/cli` also failed fresh isolated `--frozen-lockfile` installs on Bun `1.3.14`
with `ENOENT`.

Habitat needs external CLI extensions to execute package-manager lifecycle operations
through the exact Bun runtime running `bin/run.js`, preserve Bun's native install-script
trust rules, and remove `@oclif/plugin-plugins` and `npm` reachability without adding a
third Habitat package, changing Oclif's native loader role, or coupling external
extensions to Habitat SDK runtime startup.

## What Changes

- Amend `external-cli-extension-boundary` to admit one app-private native Bun lifecycle
  writer inside `@habitat-ai/cli` (`apps/habitat/src`) for the existing Oclif
  `dataDir/package.json` (`oclif.schema: 1`) while retaining Oclif as the native loader
  for discovery, argv parsing, dispatch, help, `user`/`link` plugin loading, and typed
  state reads.
- Retain all seven canonical command IDs (`plugins`, `plugins:inspect`, `plugins:install`,
  `plugins:link`, `plugins:reset`, `plugins:uninstall`, `plugins:update`), three aliases
  (`plugins:add`, `plugins:remove`, `plugins:unlink`), existing flags, and the native
  `update` hook, while removing `@oclif/plugin-plugins` and all `npm`/`yarn` reachability
  from CLI-owned external lifecycle.
- Preserve Bun's native `trustedDependencies` tri-state semantics (`absent` vs empty `[]`
  vs populated) across `install`, `link` registration, `update`, `update` hook,
  `uninstall`, soft `reset`, and `reset --hard --reinstall` without adding an extra
  Habitat command, implicitly initializing or merging the list, or auto-approving scripts;
  report blocked lifecycle scripts with the explicit Bun trust action in the owning project
  directory (`bun pm trust <package-name>...` in `<dataDir>` or the linked extension root)
  and, when the owning manifest lacks `trustedDependencies`, warn that `bun pm trust`
  creates `trustedDependencies` and replaces Bun's built-in default-trusted list.
- Narrow `plugins:link` default `--install` to run exact-runtime
  `bun install --frozen-lockfile --no-save` only when an existing native Bun lockfile
  (`bun.lock` or `bun.lockb`) is present, skipping with a warning on foreign or missing
  lockfiles and retaining `--no-install`.
- Update the vendor supplier wording in `agent-plugin-command-lifecycle` only where needed
  to keep external and curated plugin channels cleanly separated.
- Amend `app-runtime-realization` narrowly to admit the closed app-native command set
  (`version:check` alongside the seven external-extension IDs) through the existing
  app-private `attachAppNativeCommand` seam in
  `apps/habitat/src/harness/oclif/source-bundle.ts` (implementation sequenced after `#1061`
  merges on `main`), keeping stock `Config` discovery/dispatch distinct from
  `createOclifHost` exact root-ID and strict class-identity validation, static collision
  and export-closure controls distinct from runtime tamper rejection, zero SDK startup for
  app-native commands, and selected SDK ownership of the curated channel.
- Keep HAB-17 independent of the published `0.9.0` release cohort; implementation lands
  post-`0.9.0` atop canonical `#1064` (including `#1061`), leaving `0.9.0` untouched.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `external-cli-extension-boundary`: Admit one app-private native Bun lifecycle writer in
  `@habitat-ai/cli` over the existing Oclif `dataDir` schema with exact-runtime Bun
  execution, Bun's native tri-state `trustedDependencies` semantics, native-lockfile link
  policy, and removal of `@oclif/plugin-plugins` and `npm` reachability.
- `agent-plugin-command-lifecycle`: Replace the `@oclif/plugin-plugins` vendor wording in
  the channel-separation discovery scenario with `@habitat-ai/cli`'s app-private native
  external-extension surface.
- `app-runtime-realization`: Narrowly admit the closed app-native command set
  (`version:check` after `#1061` lands plus the seven `plugins` IDs) alongside selected
  Habitat commands through app-private `attachAppNativeCommand`, keeping stock `Config`
  discovery/dispatch distinct from `createOclifHost` exact root-ID and strict class
  validation, zero arbitrary root bypass, zero SDK startup for app-native commands, and
  selected SDK ownership of the curated channel.

## Impact

- `@habitat-ai/cli` (`apps/habitat/src` and `apps/habitat/package.json`) removes
  `@oclif/plugin-plugins` (and its transitive `npm`/`yarn` closure) and owns the private
  native Bun lifecycle commands and `update` hook inside the existing `app@2` blueprint
  scope (`apps/habitat/src`).
- `@habitat-ai/cli/host` public exports remain unchanged (`FINALLY_HOOK`, `createOclifHost`,
  `createOclifSourceBundle`, `writeJsonResult`); `attachAppNativeCommand` remains
  app-private and never opens an arbitrary root bypass for downstream apps.
- Implementation depends on `#1061` merged on `main` (post-`0.9.0`). No third Habitat
  package, no new Habitat blueprint kind, no upstream vendor patch/fork, and no new Bun
  runtime floor beyond the existing `engines.bun: ">=1.3.14"` (verified on Bun `1.3.14`).
- Affected tests (`native-oclif-extension-roundtrip.test.ts`, `installed-package.test.ts`,
  `projection.test.ts`, `external-plugins.test.ts`) and CLI docs (`apps/habitat/AGENTS.md`,
  `apps/habitat/README.md`) reflect this change on the post-`0.9.0` implementation branch.
