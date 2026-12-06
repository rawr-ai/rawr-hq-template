## 1. Rebase And Root-Inventory Reuse

- [ ] 1.1 After the `0.9.0` release cohort lands, rebase this HAB-17 branch onto the
  released `main` containing HAB-14 `#1061` (`1413eebe5f28bb93c52fdcfd4f67c86c90dcef02`)
  so implementation reuses `attachAppNativeCommand` in
  `apps/habitat/src/harness/oclif/source-bundle.ts` directly without creating a parallel
  root-inventory layer or touching `0.9.0`.
- [ ] 1.2 Confirm `attachAppNativeCommand` remains app-private (never exported from
  `apps/habitat/src/host.ts`), enforces ID collision refusal against both selected
  Habitat commands and duplicate native IDs, validates `command.id === id`, and keeps
  `sourceBundle.entries` strictly scoped to selected Habitat commands.
- [ ] 1.3 Extend `discoveryPackage` in `apps/habitat/src/harness/oclif/harness.ts` so
  development-mode `discoveryModule` rewriting also updates `oclif.hooks.update.target`
  when `hooks.update.identifier === "UPDATE_HOOK"`.

## 2. App-Private Native Bun Lifecycle Writer (`apps/habitat/src/external-plugins/`)

- [ ] 2.1 Implement the exact-runtime Bun runner in `apps/habitat/src/external-plugins/`
  using `process.execPath` verified via `process.versions.bun` (failing closed with a
  `CLIError` if invoked outside Bun), forwarding `this.config.npmRegistry` via
  `--registry=<url>` and respecting `HABITAT_NPM_LOG_LEVEL` / `--silent` / `--verbose`,
  with zero references to `npm`, `npm-cli.js`, `yarn`, or `@oclif/plugin-plugins`.
- [ ] 2.2 Implement the Oclif `dataDir/package.json` (`oclif.schema: 1`) state reader and
  writer preserving preexisting npm-created `type: "user"`, `type: "link"`, and normalized
  legacy string entries, preserving `trustedDependencies` and unrelated package fields on
  every write, and serializing mutations safely.
- [ ] 2.3 Implement install-script trust handling honoring Bun's default trust rules
  with no extra Habitat command and no auto-approval: never auto-trust requested
  extensions or transitive dependencies; preserve already-explicit
  `trustedDependencies` verbatim across `install`, `update`, `UPDATE_HOOK`, `uninstall`,
  soft `reset`, and `reset --hard --reinstall` (snapshotting `trustedDependencies`
  before `--hard` deletes `dataDir/package.json` and restoring it before replaying
  reinstalls, while `reset --hard` without `--reinstall` deletes `dataDir/package.json`
  and clears trust); inspect `bun pm untrusted` after mutating operations and report
  blocked lifecycle scripts with `<dataDir>` and the explicit Bun trust action
  `bun pm trust --cwd=<dataDir> <package-name>...`.
- [ ] 2.4 Implement all seven canonical native Oclif commands extending `@oclif/core`'s
  `Command` directly (zero Habitat admission binding or SDK startup) plus the native
  `UPDATE_HOOK`:
  - `plugins` (`--core`, `--json`)
  - `plugins:inspect` (`PLUGIN...`, default `.`, `-h`, `-v`, `--json`, `strict: false`)
  - `plugins:install` (alias `plugins:add`; `PLUGIN...`, `-f`, `-h`, `--jit`, `-s`, `-v`,
    `--json`, `strict: false`; registry specifiers, `file:` / `file://` tarballs and
    directories, Git URLs, GitHub shorthands; `plugins:preinstall` and
    `plugins:postinstall` hooks; rollback on failure)
  - `plugins:link` (`PATH`, default `.`, `-h`, `--[no-]install`, `-v`, `strict: true`;
    when `--install` is active, run exact-runtime `bun install --frozen-lockfile --no-save`
    only if a native Bun lockfile `bun.lock`/`bun.lockb` exists, preserving manifest and
    lockfile byte-for-byte; skip and warn on foreign or missing lockfiles without writing
    a new `bun.lock` or invoking `npm`/`yarn`)
  - `plugins:reset` (`--hard`, `--reinstall`, `strict: true`; `--hard` removes `bun.lock`
    and `bun.lockb` alongside legacy lockfiles, `node_modules`, and `package.json`;
    `--hard --reinstall` snapshots and restores existing `trustedDependencies` before
    replaying reinstalls while keeping untrusted packages blocked by default)
  - `plugins:uninstall` (aliases `plugins:unlink`, `plugins:remove`; `PLUGIN...`, `-h`,
    `-v`, `strict: false`; `plugins:postuninstall` hook)
  - `plugins:update` (`-h`, `-v`, `strict: true`; resolves registry tag/range updates and
    URL/Git updates, honoring `aliases` and `jitPlugins`)
  - `UPDATE_HOOK` wired to `oclif.hooks.update` in `apps/habitat/package.json`
- [ ] 2.5 Wire all seven external-extension commands alongside `version:check` in
  `apps/habitat/src/oclif.ts` via `attachAppNativeCommand`, export `UPDATE_HOOK`, remove
  `@oclif/plugin-plugins` from `apps/habitat/package.json` `dependencies` and
  `oclif.plugins`, and verify `tsdown.config.ts` and `oclif manifest` emit the exact
  two-source root inventory with no third Habitat package and no new Bun runtime floor
  beyond `>=1.3.14` (verified on Bun `1.3.14`).

## 3. Packaged End-To-End And Regression Proof

- [ ] 3.1 Add unit and projection tests (`apps/habitat/test/oclif/projection.test.ts` and
  owner-local external-plugin tests) proving exact two-source root inventory, strict `===`
  class identity validation, collision refusal, extra/swapped root command rejection,
  `sourceBundle.entries` exclusion, zero public `@habitat-ai/cli/host` bypass, zero SDK
  startup, and legacy `dataDir/package.json` + `trustedDependencies` preservation.
- [ ] 3.2 Upgrade `apps/habitat/test/native-oclif-extension-roundtrip.test.ts` (using Bun
  for local packs and installs, with disposable `HOME`, XDG, and Bun cache roots) to prove
  packaged end-to-end:
  - Cold and fresh isolated `--frozen-lockfile` installs of packed `@habitat-ai/cli` +
    `@habitat-ai/sdk` with zero third Habitat package and zero `@oclif/plugin-plugins` or
    `npm`/`npx` binaries in `node_modules/.bin`
  - Standard `Config.load({ root })` and absolute packed `bin/run.js` discovery/dispatch
    for the seven commands, three aliases, `version:check`, `UPDATE_HOOK`, and preexisting
    installed + linked extensions
  - Distinct loopback registry `1.0.0` and `1.1.0` extension packages: install `1.0.0`,
    load/invoke command, `plugins:update` (and `UPDATE_HOOK`) resolution to `1.1.0`,
    invoke `1.1.0`, `plugins:inspect`, `plugins:reset` (soft, `--reinstall`, `--hard`),
    and `plugins:uninstall` (undiscoverable in a fresh process)
  - Preexisting npm-created legacy `dataDir/package.json` with installed (`user` and
    legacy string) and `link` entries preserved across reads and updates
  - Local file tarball / directory (`file:` and `file://`), local Git repository
    extension installs, and `plugins:link` lockfile behavior (native Bun lockfile installs
    via `bun install --frozen-lockfile --no-save` preserving manifest/lock bytes; foreign
    `package-lock.json` / missing lockfile skips with warning and creates no `bun.lock`;
    `--no-install` skips cleanly)
  - Extension (and transitive dependency) requiring install scripts: blocked by default
    with reported blocked-script output naming `<dataDir>` and
    `bun pm trust --cwd=<dataDir> <package-name>...`; executes scripts only after
    explicit trust in `dataDir/package.json` `trustedDependencies`; preserves explicit
    `trustedDependencies` across `update`, `uninstall`, soft `reset`, and
    `reset --hard --reinstall` (proving trusted scripts run on hard reinstall while a
    sibling untrusted package still hits the default blocked-script path); clears
    `trustedDependencies` on `reset --hard` without `--reinstall`
  - Exact Bun runtime verification (exact `process.execPath` of `bin/run.js`), plus hard
    negative guards proving neither real `npm` via `PATH`, nor bundled `npm-cli.js`, nor
    `@oclif/plugin-plugins` is reachable or invoked, and zero Habitat SDK / provider calls
- [ ] 3.3 Update `apps/habitat/test/installed-package.test.ts`, `apps/habitat/AGENTS.md`,
  and `apps/habitat/README.md` to reflect the exact root manifest inventory (`version:check`
  + seven `plugins` IDs + selected Habitat topics) and Bun-owned external extension
  lifecycle.
- [ ] 3.4 Run owning-project targets (`@habitat-ai/cli:typecheck`, `@habitat-ai/cli:test`,
  `@habitat-ai/cli:build`, `@habitat-ai/cli:manifest`,
  `@habitat-ai/cli:acceptance:oclif-native-plugins`,
  `@habitat-ai/cli:acceptance:oclif-native-runtime`,
  `@habitat-ai/cli:acceptance:oclif-installed-package`) and full `bun run check`, record
  the verified Bun version (`1.3.14`), and submit for Director/Designer review.
