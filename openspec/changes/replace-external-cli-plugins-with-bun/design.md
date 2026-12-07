## Context

`@habitat-ai/cli` currently mounts `@oclif/plugin-plugins` as an Oclif core plugin to
supply `habitat plugins`. Inspecting `@oclif/plugin-plugins@5.4.86` shows that its
`Plugins` manager directly instantiates its own `NPM` client (`lib/npm.js`), resolves
`npm/bin/npm-cli.js` from its bundled `npm` dependency, falls back to `which('npm')` on
`PATH`, and uses `Yarn` (`lib/yarn.js`) for `yarn.lock` links. Its `plugins:preinstall`
hook cannot replace that backend. Packaging an app-private bundled core plugin inside
`@habitat-ai/cli` also failed fresh isolated `--frozen-lockfile` installs on Bun `1.3.14`
with `ENOENT`.

Separately, PR `#1061` introduces the app-private `attachAppNativeCommand(bundle, id, command)`
seam in `apps/habitat/src/harness/oclif/source-bundle.ts` to attach `version:check` into
`sourceBundle.COMMANDS` without adding it to `sourceBundle.entries` and without exporting
`attachAppNativeCommand` from `@habitat-ai/cli/host`. HAB-17 depends on `#1061` merged on
`main` (post-`0.9.0`) and reuses that exact private seam rather than introducing a parallel
root-inventory layer or a new Habitat kind.

## Goals / Non-Goals

**Goals:**

- Own the external CLI extension lifecycle privately inside `apps/habitat/src` while
  keeping Oclif (`@oclif/core`) as the native loader for discovery, parsing, dispatch,
  help, `user`/`link` plugin loading, and typed `dataDir/package.json` reads.
- Preserve all seven canonical command IDs (`plugins`, `plugins:inspect`,
  `plugins:install`, `plugins:link`, `plugins:reset`, `plugins:uninstall`,
  `plugins:update`), three aliases (`plugins:add`, `plugins:remove`, `plugins:unlink`),
  existing flags, and the native `update` hook (plus `plugins:preinstall`,
  `plugins:postinstall`, and `plugins:postuninstall` hook emissions).
- Execute every package-manager operation using the exact Bun executable running
  `bin/run.js` (`process.execPath`, verified via `process.versions.bun`), with zero
  reachability of `PATH` `npm`, bundled `npm-cli.js`, `yarn`, or `@oclif/plugin-plugins`,
  and fail closed under a non-Bun host with zero package-manager spawns.
- Preserve legacy npm-created `dataDir/package.json` (`oclif.schema: 1`) registrations,
  normalizing legacy bare-string `oclif.plugins` entries during an admitted app-writer
  operation so a later native Oclif process discovers them.
- Preserve Bun's actual native `trustedDependencies` tri-state semantics (`absent` vs
  empty `[]` vs populated) without adding an extra Habitat command, auto-approving
  scripts, or implicitly initializing/merging `trustedDependencies`.
- Keep stock Oclif `Config.load({ root })` discovery/dispatch clearly separated from
  `createOclifHost` exact root-ID and strict `===` class-identity validation across
  selected Habitat commands and the closed app-native set (`version:check` recorded after
  `#1061` lands plus the seven `plugins` IDs), with zero SDK startup for app-native
  commands and no arbitrary root bypass on `@habitat-ai/cli/host`.

**Non-Goals:**

- Shipping HAB-17 inside the `0.9.0` release.
- Creating a third published or private Habitat package, a new blueprint kind, or an
  upstream fork/patch of `@oclif/plugin-plugins`.
- Moving curated `habitat agent plugins ...` commands out of the selected
  `@habitat-ai/plugin-agent-plugins` topic or Habitat SDK runtime.
- Adding an automatic script-trust policy, an extra Habitat trust command, a custom
  extension registry, or an import sandbox.

## Architecture and Ownership

### 1. Root Oclif Inventory Composition (Reuse of `#1061` `attachAppNativeCommand`)

`apps/habitat/src/harness/oclif/source-bundle.ts` keeps two strictly separated facts on
`OclifSourceBundle`:

- `entries`: the sorted, frozen list of `{ ref, source }` records derived strictly from
  `derivation.cliCommandSources`. Only these commands wrap `HabitatCommand` with
  `readOclifBinding(this.config).invoke(...)`, lower through the Oclif `SurfaceAdapter`,
  validate in `mount()`, and trigger lazy `startApp(...)`.
- `COMMANDS`: the frozen null-prototype map exported from `apps/habitat/src/oclif.ts` for
  Oclif's `strategy: "explicit"` discovery and `oclif manifest`.

After `#1061` merges on `main`, `apps/habitat/src/oclif.ts` starts from
`createOclifSourceBundle(derivation)` and attaches only the closed app-native command set
through the existing app-private `attachAppNativeCommand` helper:

1. `version:check` (recorded after `#1061` lands)
2. `plugins`, `plugins:inspect`, `plugins:install`, `plugins:link`, `plugins:reset`,
   `plugins:uninstall`, `plugins:update`

Boundary split between stock Oclif `Config` and `createOclifHost`:

- **App-private attachment seam (`attachAppNativeCommand`)**: Remains unexported from
  `apps/habitat/src/host.ts` (`@habitat-ai/cli/host`) and enforces map-key collision
  refusal against `verified.COMMANDS` (blocking both selected-command collisions and
  duplicate native keys). Oclif assigns the runtime command ID during explicit discovery;
  no extra static `command.id` precheck is invented on `attachAppNativeCommand`.
- **Stock Oclif `Config.load({ root })`**: Owns native root/core/`user`/`link` plugin
  discovery, alias and hook discovery, parsing, and dispatch without `habitatRuntime` for
  app-native and external-extension commands, while selected Habitat commands still refuse
  without an admission binding. Stock `Config` does not perform Habitat's tamper
  validation.
- **Habitat Oclif host (`createOclifHost` in `apps/habitat/src/harness/oclif/harness.ts`)**:
  Owns exact root inventory enforcement in `loadNativeConfig()`—comparing every loaded
  root command ID against `Object.keys(bundle.COMMANDS).sort()` and verifying strict
  `(await command.load()) === bundle.COMMANDS[command.id]` equality for every root command
  before dispatch, rejecting extra, missing, or class-swapped commands with zero SDK
  startup. `mount()` and `binding.invoke()` remain strictly scoped to `bundle.entries`.
- **Development-mode manifest rewrite (`discoveryPackage`)**: Extends `harness.ts` so
  `discoveryModule` rewriting also updates `oclif.hooks.update.target` when
  `hooks.update.identifier === "UPDATE_HOOK"`.
- **Zero SDK startup for app-native commands**: External-extension commands extend
  `@oclif/core`'s `Command` directly, never read `config.options.habitatRuntime`, never
  enter `binding.invoke(...)`, never install Habitat managed signal handlers, and never
  invoke `startApp(...)`.

### 2. App-Private Native Bun Lifecycle Writer (`apps/habitat/src/external-plugins/`)

All external-extension command classes, the native `UPDATE_HOOK`, `dataDir/package.json`
state helpers, and the Bun process runner live inside `apps/habitat/src/external-plugins/`
(within the existing `app@2` `src/` scope; no new Nx project or blueprint kind).

#### Exact Bun Runtime and Non-Bun Refusal

- Resolve the package-manager executable strictly from `process.execPath` after verifying
  `typeof process.versions.bun === "string"`. Because `apps/habitat/bin/run.js` uses
  `#!/usr/bin/env bun`, this executes the exact Bun binary running the CLI.
- Any mutating lifecycle operation (`plugins:install`, `plugins:update`, `UPDATE_HOOK`,
  `plugins:uninstall` for `type: "user"`, `plugins:reset`, and `plugins:link --install`
  when a native Bun lockfile is present) invoked under a non-Bun runtime (such as Node)
  MUST fail closed with a `CLIError` and **zero package-manager spawns** (neither `bun`,
  `npm`, nor `yarn`).
- Read-only inspection (`plugins`, `plugins:inspect`) remains readable through Oclif
  config under any host runtime.
- Forward `this.config.npmRegistry` (`HABITAT_NPM_REGISTRY` / `pjson.oclif.npmRegistry`)
  to Bun via `--registry=<url>` when set, and honor `HABITAT_NPM_LOG_LEVEL`, `--silent`,
  and `--verbose` without introducing new public environment variables.

#### Legacy `dataDir/package.json` Compatibility and String Normalization

- Read `join(config.dataDir, "package.json")`, preserving unrelated top-level fields and
  preserving the exact tri-state of `trustedDependencies`.
- Pinned `@oclif/core` cold loading (`PluginLoader.loadUserPlugins`) filters only typed
  `{ type: "user" | "link" }` objects in `oclif.plugins`; stock `Config.load({ root })`
  does **not** discover bare string entries.
- When an authorized writer operation reads and writes `dataDir/package.json`, it
  normalizes legacy string entries in `oclif.plugins` to
  `{ name, tag: "latest", type: "user" }` and deduplicates entries under Oclif's
  `schema: 1` contract so subsequent native Oclif processes discover them normally.
- On the first normal mutating Bun operation (`--omit=dev`, matching the retired npm
  wrapper's `--omit dev` path; Bun `1.3.14` `--production` implies `--frozen-lockfile` and
  fails mutating `bun add`) against a preexisting npm-era `dataDir` containing
  `package-lock.json`, Bun creates `bun.lock`, preserves the original `package-lock.json`
  byte-for-byte, and preserves `oclif` registrations, explicit `trustedDependencies`, and
  unrelated manifest fields. Implementation must include a focused native end-to-end case
  for this preexisting legacy `dataDir` path without expanding the public API.

#### Bun Native `trustedDependencies` Tri-State Semantics

Pinned Bun `1.3.14` (`Lockfile.hasTrustedDependency` in Bun `v1.3.14`
`src/install/lockfile.zig`,
`https://github.com/oven-sh/bun/blob/bun-v1.3.14/src/install/lockfile.zig`) has three
distinct manifest states in `package.json`:

1. **`trustedDependencies` absent**: Bun's built-in default-trusted package list applies
   only to Bun npm-tag resolutions (packages resolved by package name from an npm
   registry, including a configured registry such as a custom `--registry` or
   `HABITAT_NPM_REGISTRY` loopback registry). Non-registry resolutions (file/tarball/Git)
   and unlisted npm-registry packages do not run lifecycle scripts.
2. **`trustedDependencies` present and empty (`[]`)**: Replaces Bun's built-in
   default-trusted list with an empty allowlist; no dependency lifecycle scripts run,
   even for packages on Bun's built-in list.
3. **`trustedDependencies` present and populated (`[...]`)**: Replaces Bun's built-in
   default-trusted list with the explicit array; only listed package names are trusted.

Operator implication to surface in blocked-script warnings for **both** `<dataDir>` and
linked-root ownership when the owning manifest lacks `trustedDependencies`: running the
first explicit `bun pm trust <package-name>...` in an owning project without
`trustedDependencies` creates `trustedDependencies` in that project's `package.json` with
only the newly trusted name(s). Because an explicit array replaces Bun's built-in
default-trusted list, previously default-trusted npm-registry packages may subsequently
require explicit approval if installed or updated later (an existing empty `[]` or
populated `trustedDependencies` field already overrides the default list).

Writer invariants across both fresh and legacy npm-created `dataDir/package.json`:

- **Never implicitly initialize or merge `trustedDependencies`**: Do not synthesize `[]`
  when absent, do not merge with Bun's built-in list, and never pass `--trust` implicitly.
- **No extra Habitat command and no auto-approval**: Users explicitly trust scripts that
  Bun blocks directly inside the owning project directory—running
  `bun pm trust <package-name>...` in `<dataDir>` (or editing `<dataDir>/package.json`)
  for installed extensions, or in the linked plugin directory for linked dependencies.
- **Preservation matrix across every lifecycle route**:
  - `plugins:install` (`plugins:add`): Preserves existing `trustedDependencies` tri-state
    (`absent` / `[]` / `[...]`) verbatim; never auto-trusts the requested extension or
    transitive dependencies; inspects `bun pm untrusted` after install and reports blocked
    scripts with `<dataDir>` and the explicit `bun pm trust` remediation.
  - `plugins:link` registration: Updates only `oclif.plugins` in `dataDir/package.json`,
    preserving `dataDir/package.json`'s `trustedDependencies` tri-state verbatim, and
    never writes trust into the linked project's `package.json`.
  - `plugins:update` and `UPDATE_HOOK`: Preserves `trustedDependencies` tri-state
    verbatim across updates; explicitly trusted packages remain trusted across version
    upgrades while untrusted packages/new dependencies with scripts remain blocked and are
    reported.
  - `plugins:uninstall` (`plugins:unlink`, `plugins:remove`): Removes only the
    uninstalled extension from `dependencies`, `oclif.plugins`, and (for `user`)
    `node_modules`, preserving `trustedDependencies` tri-state verbatim.
  - `plugins:reset` (soft, without `--hard`): Removes installed/linked entries without
    deleting `dataDir/package.json`, preserving `trustedDependencies` tri-state verbatim.
  - `plugins:reset --hard` (without `--reinstall`): Deletes `node_modules`,
    `package.json`, `bun.lock`, `bun.lockb`, `yarn.lock`, and `package-lock.json` in
    `dataDir`, intentionally clearing `dataDir/package.json` (returning the project to the
    absent state on next install).
  - `plugins:reset --hard --reinstall`: Snapshots the exact tri-state of
    `trustedDependencies` (`absent` vs `[]` vs exact array copy) from `dataDir/package.json`
    **before** deleting `node_modules`, `package.json`, and lockfiles; seeds the recreated
    `dataDir/package.json` with that exact tri-state **before** replaying user reinstalls
    (omitting the key if it was absent, writing `[]` if it was empty, writing the exact
    array if populated); replays user installs without auto-trusting anything new; and
    relinks linked plugins with dependency installation **disabled** (`install: false`).

#### Command and Hook Surface

The seven lifecycle commands and `UPDATE_HOOK` are implemented and verified inside
`apps/habitat/src/external-plugins/`:

- `plugins` (`--core`, `--json`): Pure Oclif `config.getPluginsList()` + `jitPlugins`
  projection; zero Bun subprocesses and zero SDK startup.
- `plugins:inspect` (`PLUGIN...`, default `.`, `-h`, `-v`, `--json`, `strict: false`):
  Pure Oclif plugin and `node_modules` dependency inspection; zero SDK startup.
  - `plugins:install` (alias `plugins:add`; `PLUGIN...`, `-f`, `-h`, `--jit`, `-s`, `-v`,
    `--json`, `strict: false`): Preserves usable existing Bun-accepted forms backed by
    real packaged Bun `1.3.14` install and cold-cache replay proofs: npm
    `name`/`@scope/name` with `tag`/`range`/`exact pin`, npm alias tags
    (`alias@npm:other`, `@scope/alias@npm:other`), explicit local paths (`./`, `../`, `.`,
    absolute paths, `file:`, `file://`, and explicit `name@file:...`/`@scope/name@file:...`,
    including literal filenames containing `#-`; bare package-like names such as `foo`,
    `@scope/foo`, `owner/repo` regardless of suffix and including `#ref` fragments with
    `@`, and `*.git` retain registry/GitHub/`.git` meaning regardless of CWD), direct
    Bun-supported remote URL and Git forms (`git+https://`, `git+http://`, `git+ssh://`,
    `ssh://`, `http://`, `https://`, SCP-like `git@host:owner/repo` with or without `.git`
    for single-label and dotted hostnames, `github:owner/repo`, `owner/repo`,
    canonicalized `gitlab:group/repo` -> `git+https://gitlab.com/group/repo.git`,
    canonicalized `bitbucket:owner/repo` -> `git+https://bitbucket.org/owner/repo.git`,
    and `*.git`), HTTP(S) remote tarballs, and Bun-realizable package-name aliases
    (`name@http(s)://...` tarballs, `name@https://github.com/owner/repo`, and
    `name@github:owner/repo`). Plain SCP and `ssh://` unchanged reinstalls resolve by
    exact dependency source matching (never guessing the SSH username before `@` as an
    alias and never matching a textual prefix across distinct repository paths). Every
    rejected or unsupported installer form—specifically `git+file://` and `git://`
    (standalone, in `@tag`/`@version` suffixes, or inside `npm:` alias targets including
    nested `@version`), package-name aliases of Git transport URLs (`name@git+https://`,
    `name@git+http://`, `name@git+ssh://`, `name@ssh://`, `name@http(s)://.../*.git`) and
    of GitLab/Bitbucket shorthands (`name@gitlab:...`, `name@bitbucket:...`), numeric IPv4
    SCP hosts (`git@127.0.0.1:owner/repo`, guiding to `ssh://`), leading-`-` specifiers,
    leading-`-` tags (diagnosed specifically before slash/Git heuristics, including inside
    `npm:` alias targets), leading-`-` Git `#ref` fragments (`#-...` across new inputs,
    saved sources, and nested alias targets while preserving explicit local filenames),
    home-relative `~/...` paths, non-shorthand multi-segment paths such as
    `dir/sub/x.tgz` (guiding to explicit `./`), unknown URL schemes, malformed specifiers,
    or a real plain package without an `oclif` manifest that Bun installs and Oclif loads
    without throwing while setting `Config.valid === false`—fails with a precise
    `CLIError`, restores prior `dataDir` state, `trustedDependencies`, registrations, and
    `node_modules` unchanged, and never falls back to another package manager. Positional
    Bun arguments and Git ref fragments are protected by leading-`-` rejection and `--`
    terminators (with `bun info` flags placed before `--`).
    Emits `plugins:preinstall`; runs exact-runtime Bun install (`bun add --omit=dev` with
    registry/force/log flags; never `--production`, which freezes the lockfile on Bun
    `1.3.14`) in `dataDir`; loads the installed package via
    `Config.load({ devPlugins: false, userPlugins: false, name, pjson, root })` (passing
    freshly read `package.json` to bypass `@oclif/core`'s production JSON cache) and
    enforces `loaded.valid === true` before registration; writes the `type: "user"`
    registration; parses `bun pm untrusted` (using a bounded `/node_modules/` marker on
    the slash-prefixed path token so nested scopes containing `node_modules` and legal
    `@scope/node_modules` leaf names parse cleanly) and reports blocked scripts with
    `<dataDir>`, explicit `bun pm trust`, and—when `<dataDir>/package.json` lacks
    `trustedDependencies`—the creation/default-list replacement warning; emits
    `plugins:postinstall`; rolls back on failure without corrupting preexisting entries.
  - `plugins:update` (`-h`, `-v`, `strict: true`) and `UPDATE_HOOK`: Updates installed
    `type: "user"` extensions (honoring `aliases` and `jitPlugins`) via exact-runtime Bun
    (`--omit=dev` add + `bun update --omit=dev --no-cache` for non-exact-semver ranges) in
    `dataDir`, using `url`-first active-source precedence (raw nonempty `url` is active
    and preserves any stored inactive `tag` byte-for-byte; absent/empty `url` falls
    through to `tag`). Staged registry acceptance starts with only `1.0.0` served,
    installs separate cases via a dist-tag (`latest`), a semver range (`^1.0.0`), and an
    exact pin (`1.0.0`), then serves `1.1.0` and moves `latest` to `1.1.0` before both
    tag and range checks (since Bun favors `latest` when it satisfies `^1.0.0`): dist-tag
    and `^1.0.0` advance to `1.1.0`, while pinned `1.0.0` stays at `1.0.0`. For existing
    saved unsupported sources (`git+file://` or `git://`): shared manifest-dependency
    preflight checks all blocking `dataDir/package.json` `dependencies` together before
    snapshotting, alias migration, or Bun launch, preserving `dataDir` and `node_modules`
    byte-identical with zero network attempts—naming all blocking dependencies and
    schemes (never raw URLs) and advising an actionable remediation without advising soft
    `plugins:reset` without `--reinstall` (`habitat plugins uninstall <name>` for a single
    `type: "user"` registered blocker, one `bun remove -- <all blocking names>` inside
    `dataDir` for unregistered-only blockers, or an explicit required sequence of one
    `bun remove -- <all blocking names>` inside `dataDir` followed by exact named
    `habitat plugins uninstall <name>` commands for every former `type: "user"`
    registration in a multi-blocker/mixed set). `plugins:update` throws that `CLIError`
    (exiting nonzero), whereas `UPDATE_HOOK` emits a `Warning:` with the same blocking
    dependencies/remediation and returns cleanly (exit 0) so the surrounding command
    continues. When an unsupported active source is registration-only and not in
    `dependencies`, both `plugins:update` and `UPDATE_HOOK` warn, preserve that
    registration/working installation, and advance eligible entries. Also preserves
    `trustedDependencies` tri-state and reports blocked scripts (including nested
    `node_modules` leaf packages and the creation/default-list replacement warning when
    `<dataDir>/package.json` lacks `trustedDependencies`).
  - `plugins:uninstall` (aliases `plugins:unlink`, `plugins:remove`; `PLUGIN...`, `-h`,
    `-v`, `strict: false`): Runs exact-runtime Bun removal (`bun remove -- <name>`) in
    `dataDir` for `type: "user"` entries (zero Bun spawns for `type: "link"`), removes
    the `oclif.plugins` entry while preserving `trustedDependencies` tri-state, and emits
    `plugins:postuninstall`.
  - `plugins:link` (`PATH`, default `.`, `-h`, `--[no-]install`, `-v`, `strict: true`):
    Validates the linked target with `Config.load({ root: resolve(path), pjson })`.
    - When `--install` is active (default `true`):
      - If `bun.lock` or `bun.lockb` exists in the linked root, runs exact-runtime
        `bun install --frozen-lockfile --no-save` in that linked root. This applies the
        linked project's own manifest/trust/script policy, may execute project-owned
        lifecycle scripts, preserves package-manager-owned manifest and lockfile bytes
        (not claiming immutability against project-owned scripts), and reports any blocked
        dependency scripts with remediation in that linked root—and when the linked
        manifest lacks `trustedDependencies`, warning that `bun pm trust` creates
        `trustedDependencies` in the linked manifest and replaces Bun's built-in
        default-trusted list. Habitat never writes `trustedDependencies` into the linked
        manifest.
    - If only a foreign lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) or
      no lockfile exists, skips automatic dependency installation with a warning, performs
      zero package-manager spawns, and creates no `bun.lock`/`bun.lockb`.
  - When `--no-install` is passed, skips dependency installation with zero package-manager
    spawns and no lockfile warning, leaving the linked root untouched.
  - Registers `{ name, root, type: "link" }` in `dataDir/package.json`.
  - `plugins:reset` (`--hard`, `--reinstall`, `strict: true`): Both soft
    `plugins:reset --reinstall` and `plugins:reset --hard --reinstall` run the shared
    manifest-dependency preflight first and then preflight active saved registration
    sources (`url`-first; absent/empty `url` falls through to `tag`), refusing with a
    `CLIError` before mutating or deleting any data files or invoking Bun (while normal
    `plugins:reset`, `plugins:reset --hard` without `--reinstall`, and `plugins:uninstall`
    remain available). Soft reset uninstalls user and link entries sequentially preserving
    `dataDir/package.json` and `trustedDependencies` tri-state; `--hard` removes
    `node_modules`, `bun.lock`, `bun.lockb`, `yarn.lock`, `package-lock.json` sequentially
    before unlinking `package.json` (plain `--hard`) or atomically replacing
    `package.json` with a clean seed preserving exact `trustedDependencies` tri-state
    (`--hard --reinstall`), replays user installs with fresh registry metadata (replaying
    active `url` and preserving both raw active `url` and optional raw inactive `tag`
    byte-for-byte regardless of parse kind, without persisting a parsed `tag` when `tag`
    was absent), and relinks linked plugins with dependency installation disabled
    (`install: false`) so linked roots remain completely unchanged.

### 3. Verified Bun Version and Runtime Floor

- Verified Bun version for the bounded root-inventory packaging proof: `1.3.14`.
- `apps/habitat/package.json` already declares `"packageManager": "bun@1.3.14"` and
  `"engines": { "bun": ">=1.3.14", "node": "^24.18.1" }`, and `apps/habitat/bin/run.js`
  already uses `#!/usr/bin/env bun`.
- **No new runtime floor is added.**

## Closed Design Decisions

The following choices are settled for this specification:

1. **Ownership and seam**: External extension lifecycle is owned privately in
   `apps/habitat/src` (no third Habitat package, no new blueprint kind) and reuses
   `#1061`'s app-private `attachAppNativeCommand` seam after `#1061` merges on `main`.
2. **Script-trust posture**: Follow Bun's native tri-state `trustedDependencies` rules
   with no extra Habitat command, no implicit `--trust`, and no implicit initialization or
   merging; preserve tri-state across `install`, `link` registration, `update`,
   `UPDATE_HOOK`, `uninstall`, soft `reset`, and `reset --hard --reinstall`; clear only on
   `reset --hard` without `--reinstall`.
3. **`plugins:link` lockfile policy**: Retain `--[no-]install`; run exact-runtime
   `bun install --frozen-lockfile --no-save` only on an existing native `bun.lock` or
   `bun.lockb` (applying the linked project's own policy and never writing trust to the
   linked manifest); warn and register with zero spawns on foreign or missing lockfiles;
   relink with `install: false` during `reset --hard --reinstall`.
4. **Non-Bun host posture**: Mutating lifecycle operations fail closed with a `CLIError`
   and zero package-manager spawns if invoked outside a verified Bun runtime; read-only
   `plugins` and `plugins:inspect` remain readable under stock Oclif config.
5. **Core plugin metadata and env surface**: Remove `@oclif/plugin-plugins` from
   `dependencies`, `oclif.plugins`, and core plugin listing; expose the seven canonical
   commands in `@habitat-ai/cli/oclif.manifest.json` (`pluginName: "@habitat-ai/cli"`);
   keep existing `HABITAT_NPM_REGISTRY` / `NPM_CONFIG_REGISTRY` and `HABITAT_NPM_LOG_LEVEL`
   without adding new env vars.

## Verified Qualification Summary

- **File and Git input forms**: Usable existing forms stay preserved without silent
  narrowing: npm name/tag/range/pin, explicit local paths (`./`, `../`, `.`, absolute
  paths, `file:`, `file://` packages), Bun-supported Git (`git+https://`, `git+http://`,
  `git+ssh://`, `https://...`, common GitHub `owner/repo` and `github:owner/repo`
  spellings, `*.git`), and HTTP(S) remote tarballs. Bare `foo`, `@scope/foo`,
  `owner/repo`, and `*.git` keep registry/GitHub/`.git` meaning regardless of CWD. Argv
  mapping is qualified for external secure forms, and actual fetch is verified with
  representative loopback `git+http` and loopback HTTP tarball fixtures; every rejected
  or unsupported installer form (including `git+file://` and `git://` standalone or in a
  `@tag` suffix, unknown schemes, leading-`-` inputs, and real plain non-Oclif packages
  that Oclif loads without throwing while setting `Config.valid === false`) fails with a
  precise `CLIError`, restores prior `dataDir` state and `node_modules` unchanged, and
  never falls back to another package manager.
- **Legacy `package-lock.json` first-write case in `dataDir`**: Verified end-to-end on a
  preexisting npm-era `dataDir` containing `package-lock.json`, proving the first normal
  Bun mutation (`--omit=dev`) creates `bun.lock`, preserves `package-lock.json`
  byte-for-byte, and retains `oclif` registrations, explicit `trustedDependencies`, and
  unrelated manifest fields without expanding the public API.
- **Bun lifecycle command execution**: Exact `bun add`, `bun update`, `bun remove`,
  `bun info`, `bun pm untrusted` (including nested `node_modules` leaf paths), and
  `bun pm trust` behaviors for staged `1.0.0` → `1.1.0` registry dist-tags, semver ranges
  (`^1.0.0`), exact pins (`1.0.0`), built-in-list npm-resolution controls (including
  configured registry), and unlisted script fixtures are verified against Bun `1.3.14`.

## Risks / Trade-offs

- **First explicit `bun pm trust` replaces Bun's built-in list**: Because Bun `1.3.14`
  replaces its built-in default-trusted list as soon as `trustedDependencies` exists in
  `dataDir/package.json`, operator warnings and docs must clearly note that trusting one
  blocked package creates an explicit allowlist so future default-trusted registry
  packages may also require explicit approval.
- **Hoisted-linker `npm` guard precision**: Single-package Bun fixtures default to the
  hoisted linker. Acceptance must confirm `@oclif/plugin-plugins` is absent, no `npm` or
  `npx` shim exists in consumer `node_modules/.bin`, failing `npm`/`npx` guards precede
  system `PATH` entries, and `npm-cli.js` is absent from the installed closure.
- **Post-`0.9.0` sequencing**: Implementation landed on a separate branch rebased onto
  canonical `#1064` (including `#1061`), leaving the published `0.9.0` release cohort
  untouched.
