## Context

`@habitat-ai/cli` currently mounts `@oclif/plugin-plugins` as an Oclif core plugin to
supply `habitat plugins`. Inspecting `@oclif/plugin-plugins@5.4.86` shows that its
`Plugins` manager directly instantiates its own `NPM` client (`lib/npm.js`), resolves
`npm/bin/npm-cli.js` from its bundled `npm` dependency, falls back to `which('npm')` on
`PATH`, and uses `Yarn` (`lib/yarn.js`) for `yarn.lock` links. Its `plugins:preinstall`
hook cannot replace that backend. In addition, packaging an app-private bundled core
plugin inside `@habitat-ai/cli` failed fresh isolated `--frozen-lockfile` installs on Bun
`1.3.14` with `ENOENT`.

Separately, HAB-14 candidate `1413eebe5f28bb93c52fdcfd4f67c86c90dcef02` already introduced
an app-private `attachAppNativeCommand(bundle, id, command)` seam in
`apps/habitat/src/harness/oclif/source-bundle.ts` to attach `version:check` into
`sourceBundle.COMMANDS` without adding it to `sourceBundle.entries` and without exporting
`attachAppNativeCommand` from `@habitat-ai/cli/host`. HAB-17 reuses that exact mechanism
after `0.9.0` lands rather than inventing a parallel root-inventory layer or a new Habitat
kind.

## Goals / Non-Goals

**Goals:**

- Own the external CLI extension lifecycle privately inside `apps/habitat/src` while
  keeping Oclif (`@oclif/core`) as the native loader for discovery, parsing, dispatch,
  help, `user`/`link` plugin loading, and legacy state reads.
- Preserve all seven canonical command IDs (`plugins`, `plugins:inspect`,
  `plugins:install`, `plugins:link`, `plugins:reset`, `plugins:uninstall`,
  `plugins:update`), three aliases (`plugins:add`, `plugins:remove`, `plugins:unlink`),
  existing flags, and the native `update` hook (plus `plugins:preinstall`,
  `plugins:postinstall`, and `plugins:postuninstall` hook emissions).
- Execute every package-manager operation using the exact Bun executable running
  `bin/run.js` (`process.execPath`, verified via `process.versions.bun`), with zero
  reachability of `PATH` `npm`, bundled `npm-cli.js`, `yarn`, or `@oclif/plugin-plugins`.
- Preserve legacy npm-created `dataDir/package.json` (`oclif.schema: 1`) containing
  installed (`type: "user"` or legacy string) and linked (`type: "link"`) entries.
- Enforce Bun's default install-script trust model: never auto-trust extensions or
  transitive dependencies, preserve `trustedDependencies` in `dataDir/package.json`, and
  report blocked lifecycle scripts.
- Preserve exact root command ID and strict class-identity (`===`) validation in the Oclif
  harness across selected Habitat commands and the closed app-native command set
  (`version:check` plus the seven `plugins` IDs), with zero SDK startup for app-native
  commands and no arbitrary root bypass on `@habitat-ai/cli/host`.

**Non-Goals:**

- Shipping HAB-17 inside the `0.9.0` release.
- Creating a third published or private Habitat package, a new blueprint kind, or an
  upstream fork/patch of `@oclif/plugin-plugins`.
- Moving curated `habitat agent plugins ...` commands out of the selected
  `@habitat-ai/plugin-agent-plugins` topic or Habitat SDK runtime.
- Adding an automatic script-trust policy, custom extension registry, or import sandbox.

## Architecture and Ownership

### 1. Root Oclif Inventory Composition (Reuse of HAB-14 `attachAppNativeCommand`)

`apps/habitat/src/harness/oclif/source-bundle.ts` keeps two strictly separated facts on
`OclifSourceBundle`:

- `entries`: the sorted, frozen list of `{ ref, source }` records derived strictly from
  `derivation.cliCommandSources`. Only these commands wrap `HabitatCommand` with
  `readOclifBinding(this.config).invoke(...)`, lower through the Oclif `SurfaceAdapter`,
  validate in `mount()`, and trigger lazy `startApp(...)`.
- `COMMANDS`: the frozen null-prototype map exported from `apps/habitat/src/oclif.ts` for
  Oclif's `strategy: "explicit"` discovery and `oclif manifest`.

`apps/habitat/src/oclif.ts` starts from `createOclifSourceBundle(derivation)` and attaches
only the closed app-native command set through app-private `attachAppNativeCommand`:

1. `version:check` (already admitted by HAB-14)
2. `plugins`, `plugins:inspect`, `plugins:install`, `plugins:link`, `plugins:reset`,
   `plugins:uninstall`, `plugins:update`

Hardening invariants on that seam:

- `attachAppNativeCommand` remains unexported from `apps/habitat/src/host.ts`
  (`@habitat-ai/cli/host`). Downstream apps cannot inject arbitrary root commands through
  the public host API.
- `attachAppNativeCommand` rejects any ID already present in `verified.COMMANDS` (blocking
  both selected-command collisions and duplicate native registrations) and verifies
  `command.id === id` so manifest IDs and map keys cannot diverge.
- `apps/habitat/src/harness/oclif/harness.ts` continues to verify in `loadNativeConfig()`
  that `rootPlugin.commands.map((c) => c.id).sort()` equals `Object.keys(bundle.COMMANDS).sort()`
  and that `(await command.load()) === bundle.COMMANDS[command.id]` for every loaded root
  command.
- `apps/habitat/src/harness/oclif/harness.ts` `discoveryPackage()` also rewrites
  `oclif.hooks.update.target` alongside `oclif.commands.target` and
  `oclif.hooks.finally.target` when `discoveryModule` is active in development mode.
- Every external-extension command class extends `@oclif/core`'s `Command` directly (not
  `SelectedCommand`), never reads `config.options.habitatRuntime`, never enters
  `binding.invoke(...)`, never installs Habitat managed signal handlers, and never starts
  the Habitat SDK runtime. Plain `Config.load({ root })` readers and the absolute packed
  `habitat` binary both discover and dispatch them identically.

### 2. App-Private Native Bun Lifecycle Writer (`apps/habitat/src/external-plugins/`)

All external-extension command classes, the native `UPDATE_HOOK`, state-file helpers, and
the Bun process runner live inside `apps/habitat/src/external-plugins/` (within the
existing `app@2` `src/` scope; no new Nx project or blueprint kind):

- **Exact Bun runtime selection**: Resolve the package-manager executable strictly from
  `process.execPath` after verifying `typeof process.versions.bun === "string"`. Because
  `apps/habitat/bin/run.js` uses `#!/usr/bin/env bun`, this executes the exact Bun binary
  running the CLI. If a mutating lifecycle command is invoked under a non-Bun host (e.g.,
  Node), fail closed with a clear `CLIError` instead of falling back to `PATH` `npm` or
  an ambient package manager.
- **Registry and environment plumbing**: Read `this.config.npmRegistry` (which Oclif
  resolves from `HABITAT_NPM_REGISTRY` / `pjson.oclif.npmRegistry`) and pass
  `--registry=<url>` explicitly to Bun commands when set. Honor `HABITAT_NPM_LOG_LEVEL`
  and `--silent` / `--verbose` flags for Bun output suppression/verbosity.
- **Legacy `dataDir/package.json` compatibility**:
  - Read `join(config.dataDir, "package.json")`, preserving all existing top-level fields
    including `trustedDependencies` and `dependencies`.
  - Normalize legacy string entries in `oclif.plugins` to
    `{ name, tag: "latest", type: "user" }` and deduplicate by `name` (or `type === "link"`
    plus resolved `root`), matching Oclif's existing `schema: 1` contract so Oclif's native
    `PluginLoader.loadUserPlugins` loads both legacy and newly written entries unchanged.
  - Perform atomic/serialized writes to `dataDir/package.json` without clobbering
    `trustedDependencies`.
- **Operation mapping**:
  - `plugins` (`--core`, `--json`): Pure Oclif `config.getPluginsList()` + `jitPlugins`
    projection; zero Bun subprocesses and zero SDK startup.
  - `plugins:inspect` (`PLUGIN...`, default `.`, `-h`, `-v`, `--json`): Pure Oclif plugin
    and `node_modules` dependency inspection; zero SDK startup.
  - `plugins:install` (alias `plugins:add`; `PLUGIN...`, `-f`, `-h`, `--jit`, `-s`, `-v`,
    `--json`): Parse npm specifiers (`pkg`, `@scope/pkg`, `pkg@version|tag`), local file
    paths/`file:`/`file://` URLs (converting `file://` URLs to local paths where needed by
    Bun), Git URLs, and GitHub `org/repo` shorthands; emit `plugins:preinstall`; execute
    `bun add --production` (plus `--force` / `--registry` / log flags) in `dataDir`; load
    and validate the installed plugin via `Config.load({ devPlugins: false, userPlugins: false, name, root })`;
    record the Oclif `type: "user"` entry (`tag` or `url`); check `bun pm untrusted` to
    surface any blocked install scripts; emit `plugins:postinstall`. Roll back cleanly on
    failure without corrupting preexisting entries.
  - `plugins:update` (`-h`, `-v`) and `UPDATE_HOOK`: Update installed `type: "user"`
    extensions (including Oclif `aliases` migration and `jitPlugins` tag rules) using exact
    Bun (`bun add` / `bun update` with `--production` and registry flags) in `dataDir` so
    tag/range updates (e.g., `1.0.0 -> 1.1.0`) resolve truthfully, then surface any blocked
    install scripts via `bun pm untrusted`.
  - `plugins:uninstall` (aliases `plugins:unlink`, `plugins:remove`; `PLUGIN...`, `-h`,
    `-v`): For `type: "user"`, run `bun remove <name>` in `dataDir` and remove the
    `oclif.plugins` entry; for `type: "link"`, remove the `oclif.plugins` entry without
    invoking Bun; preserve any existing `trustedDependencies` list in `dataDir/package.json`
    verbatim (Habitat does not silently strip user-authored trust entries); emit
    `plugins:postuninstall`.
  - `plugins:link` (`PATH`, default `.`, `-h`, `--[no-]install`, `-v`): Validate the target
    with `Config.load(resolve(path))`; when `--install` is active (default `true`), check
    for an existing native Bun lockfile (`bun.lock` or `bun.lockb`) in the linked plugin
    root:
    - If an existing Bun lockfile is present, run exact-runtime
      `bun install --frozen-lockfile --no-save` in the linked root (which on Bun `1.3.14`
      installs dependencies while preserving `package.json` and the Bun lockfile
      byte-for-byte under Bun's default trust rules, without auto-trust).
    - If only a foreign lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) or
      no lockfile exists, skip automatic installation and warn the developer to install
      dependencies manually—never invoking `npm` or `yarn`, and avoiding Bun `1.3.14`'s
      automatic migration that writes an unwanted `bun.lock` into foreign repositories
      even under `--no-save` / `--frozen-lockfile --no-save`
      (verified in `/tmp/hab17-link-1.3.14-lock-migration.wuvbr3/receipt.txt`).
    - Retain `--no-install` to link without attempting dependency installation.
    - Write the `type: "link"` entry in `dataDir/package.json`.
  - `plugins:reset` (`--hard`, `--reinstall`): Remove all user/link entries sequentially.
    - Soft `plugins:reset` (without `--hard`) preserves `dataDir/package.json` and its
      existing `trustedDependencies` list verbatim.
    - `plugins:reset --hard` (without `--reinstall`) deletes `node_modules`,
      `package.json`, `bun.lock`, `bun.lockb`, `yarn.lock`, and `package-lock.json` in
      `dataDir`, intentionally clearing `dataDir/package.json` (including
      `trustedDependencies`) so a later fresh install begins under default blocked-script
      rules.
    - `plugins:reset --hard --reinstall` snapshots any existing explicit
      `trustedDependencies` array from `dataDir/package.json` **before** deleting
      `node_modules`, `package.json`, and lockfiles, seeds the recreated
      `dataDir/package.json` with that exact preserved `trustedDependencies` array before
      replaying reinstalls, and replays user installs and link registrations through Bun
      without auto-trusting anything new. Previously trusted packages therefore keep their
      explicit trust across the hard reinstall, while untrusted packages still hit Bun's
      default blocked-script path and are reported.
- **Install-script trust rules (exact matrix)**:
  - Never add an extra Habitat command (no `habitat plugins trust`) and never pass
    `--trust` implicitly during `plugins:install`, `plugins:update`, `UPDATE_HOOK`, or
    `plugins:reset --reinstall`.
  - User-visible explicit trust action in the existing Oclif data project (`<dataDir>`,
    resolved from `this.config.dataDir`): run
    `bun pm trust --cwd=<dataDir> <package-name>...` (verified on Bun `1.3.14`; note `=`
    is required because Bun `1.3.14` treats a space-separated argument as a package name),
    run `bun pm trust <package-name>...` with working directory `<dataDir>`, or explicitly
    edit `trustedDependencies` in `<dataDir>/package.json`.
  - Exact `trustedDependencies` preservation matrix:
    - `install`: preserves preexisting `trustedDependencies` verbatim; blocks and reports
      untrusted scripts; does not auto-approve.
    - `update` / `UPDATE_HOOK`: preserves existing `trustedDependencies` verbatim;
      previously trusted packages stay trusted across version bumps while newly introduced
      untrusted dependencies with scripts stay blocked and are reported.
    - `uninstall`: preserves existing `trustedDependencies` verbatim while removing the
      uninstalled package from `dependencies`, `oclif.plugins`, and (for `user`)
      `node_modules`.
    - `reset` (soft): preserves `dataDir/package.json` and `trustedDependencies`.
    - `reset --hard` (without `--reinstall`): deletes `dataDir/package.json`, clearing
      `trustedDependencies` along with `node_modules` and lockfiles.
    - `reset --hard --reinstall`: snapshots `trustedDependencies` before deleting
      `dataDir/package.json`, restores that exact array before replaying reinstalls, and
      keeps untrusted packages blocked by default.
  - After mutating Bun installs/updates/reinstalls, inspect `bun pm untrusted` in
    `dataDir` and emit a clear warning listing blocked packages plus the exact `<dataDir>`
    path and explicit `bun pm trust --cwd=<dataDir> <package-name>...` remediation.

### 3. Verified Bun Version and Runtime Floor

- Verified Bun version: `1.3.14` (`bun --version` -> `1.3.14`).
- `apps/habitat/package.json` already declares `"packageManager": "bun@1.3.14"` and
  `"engines": { "bun": ">=1.3.14", "node": "^24.18.1" }`, and `apps/habitat/bin/run.js`
  already uses `#!/usr/bin/env bun`.
- All required Bun subcommands (`bun add`, `bun update`, `bun remove`, `bun info`,
  `bun pm pack`, `bun pm untrusted`, `bun pm trust`, `--linker=isolated`,
  `--frozen-lockfile`) exist and passed proof verification on Bun `1.3.14`.
- **No new runtime floor is added.**

## Public Input and State Decisions Requiring Review

Before implementing the full backend, Director and Designer should confirm these concrete
surface/state details:

1. **Explicit script-trust UX (no new CLI command or flag)**:
   - *Admitted direction (zero public input change)*: Retain the exact seven command IDs
     and existing flags unchanged; add no extra Habitat trust command and no auto-approval.
     Users explicitly trust packages in the existing Oclif data project via
     `bun pm trust --cwd=<dataDir> <package-name>...` (or `bun pm trust <package-name>...`
     run inside `<dataDir>`, or editing `trustedDependencies` in `<dataDir>/package.json`),
     while `habitat plugins install`/`update`/`reset --reinstall` reports blocked scripts
     and prints that exact `<dataDir>` remediation.
   - *Decision required only if expanded later*: Adding a `--trust` flag to
     `plugins:install` or an eighth command would change the public CLI input surface and
     requires a separate explicit owner decision.
2. **`dataDir` state files (`bun.lock`, `trustedDependencies`) and `plugins:reset`**:
   - Bun persists `bun.lock` in `dataDir` and honors `trustedDependencies` in
     `dataDir/package.json`.
   - `update`, `uninstall`, soft `reset`, and `reset --hard --reinstall` preserve
     already-explicit `trustedDependencies` (snapshot before `--hard` deletion, restore
     before `--reinstall` replay). `reset --hard` without `--reinstall` deletes
     `dataDir/package.json`, `node_modules`, `bun.lock`, `bun.lockb`, `yarn.lock`, and
     `package-lock.json` (clearing `trustedDependencies`).
   - Confirm whether `uninstall` should keep `trustedDependencies` untouched (proposed:
     never silently mutate user-authored trust entries) versus pruning the uninstalled
     package name from `trustedDependencies`.
3. **`plugins:link` with default `--install` (explicit review choice — changes prior `npm`/`yarn` auto-install behavior)**:
   - Legacy `@oclif/plugin-plugins` ran `yarn` on `yarn.lock`, ran `npm` on
     `package-lock.json`, and warned on `pnpm-lock.yaml` or missing lockfiles. Under
     HAB-17, neither `npm` nor `yarn` may be invoked.
   - Empirical Bun `1.3.14` evidence
     (`/tmp/hab17-link-1.3.14-lock-migration.wuvbr3/receipt.txt`) shows that running
     `bun install --no-save` or `bun install --frozen-lockfile --no-save` against a
     foreign `package-lock.json` directory migrates the lockfile and writes a new
     `bun.lock` into the developer's repository, whereas running
     `bun install --frozen-lockfile --no-save` against an existing native Bun lockfile
     installs cleanly and preserves `package.json` and the Bun lockfile byte-for-byte.
   - *Proposed review choice*: Retain `--[no-]install` (default `true`); auto-install via
     exact-runtime `bun install --frozen-lockfile --no-save` **only** when an existing
     native Bun lockfile (`bun.lock` or `bun.lockb`) is present in the linked plugin root,
     and skip + warn (without mutating the linked checkout) for foreign (`package-lock.json`,
     `yarn.lock`, `pnpm-lock.yaml`) or missing lockfiles. Confirm this behavioral change
     relative to legacy `npm`/`yarn` auto-install.
4. **Core plugin metadata (`habitat plugins --core` / `--json` and `oclif.manifest.json`)**:
   - Removing `@oclif/plugin-plugins` removes it from `config.getPluginsList()` (so it no
     longer appears under `habitat plugins --core` / `--json`) and moves the seven
     canonical commands into `@habitat-ai/cli/oclif.manifest.json` with
     `pluginName: "@habitat-ai/cli"`. Confirm this observable metadata change is accepted.
5. **Non-Bun host invocation of mutating commands**:
   - `plugins` and `plugins:inspect` can remain readable under any Oclif config host,
     whereas mutating lifecycle commands (`install`, `update`, `uninstall`, `reset`,
     `link --install`) require a verified Bun runtime (`process.versions.bun`) and fail
     closed with a `CLIError` under Node rather than falling back to `PATH`. Confirm this
     fail-closed posture.
6. **Registry environment variables**:
   - Keeping Oclif's existing `HABITAT_NPM_REGISTRY` / `NPM_CONFIG_REGISTRY` (forwarded as
     `--registry=<url>` to Bun) and `HABITAT_NPM_LOG_LEVEL` avoids introducing new public
     env vars. Confirm whether any Bun-specific alias is omitted intentionally.

## Risks / Trade-offs

- **Bun `file://` URL handling vs `file:` paths**: Legacy callers (including existing
  acceptance tests) pass `pathToFileURL(tarball).href` (`file:///...tgz`) to
  `plugins:install`. The writer must verify exact Bun `1.3.14` normalization for `file://`
  tarballs, `file:` directories, and Git URLs, and persist Oclif `url` metadata so
  `plugins:update` and `plugins:reset --reinstall` remain faithful.
- **Hoisted-linker `npm` guard precision**: Single-package Bun fixtures default to the
  hoisted linker. Acceptance must remove `@oclif/plugin-plugins` AND verify that no `npm`
  or `npx` shim exists in consumer `node_modules/.bin`, in addition to placing failing
  `npm`/`npx` guards ahead of any system `PATH` entries and checking that `npm-cli.js` is
  absent from the installed closure.
- **Rebase sequencing after `0.9.0`**: Implementing directly on `2156f141e4ce` would
  duplicate `attachAppNativeCommand` from HAB-14 (`1413eebe5f28bb93c52fdcfd4f67c86c90dcef02`).
  Keeping this branch spec-only until `0.9.0` / HAB-14 merges prevents merge conflicts and
  ensures exact single-seam reuse.
