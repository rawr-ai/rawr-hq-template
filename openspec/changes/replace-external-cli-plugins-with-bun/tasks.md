## 1. Post-0.9.0 Rebase And Root-Inventory Reuse

- [ ] 1.1 Keep production code untouched until this OpenSpec change is approved,
  `#1061` is merged on `main` (post-`0.9.0`), and canonical `#1064` is ready, then rebase
  onto `main` so implementation reuses `attachAppNativeCommand` in
  `apps/habitat/src/harness/oclif/source-bundle.ts` directly without shipping a parallel
  root-inventory layer or touching `0.9.0`.
- [ ] 1.2 Keep `attachAppNativeCommand` app-private (unexported from
  `apps/habitat/src/host.ts`), retaining its map-key collision refusal against selected
  Habitat commands and duplicate native keys (with no invented static `command.id`
  precheck), keeping `sourceBundle.entries` strictly scoped to selected Habitat commands,
  and preserving `createOclifHost`'s complete root-ID and strict `===` class-identity
  checks.
- [ ] 1.3 Extend `discoveryPackage` in `apps/habitat/src/harness/oclif/harness.ts` so
  development-mode `discoveryModule` rewriting also updates `oclif.hooks.update.target`
  when `hooks.update.identifier === "UPDATE_HOOK"`.

## 2. App-Private Native Bun Lifecycle Writer (`apps/habitat/src/external-plugins/`)

- [ ] 2.1 Implement the exact-runtime Bun runner in `apps/habitat/src/external-plugins/`
  using `process.execPath` verified via `process.versions.bun`. Fail closed with a
  `CLIError` and zero package-manager spawns when any mutating lifecycle operation
  (`install`, `update`, `UPDATE_HOOK`, `uninstall` for `user` entries, `reset`, or
  `link --install` on a native Bun lockfile) is invoked under a non-Bun host (e.g. Node).
  Forward `this.config.npmRegistry` via `--registry=<url>`, honor
  `HABITAT_NPM_LOG_LEVEL` / `--silent` / `--verbose`, and keep `npm`, `npm-cli.js`,
  `yarn`, and `@oclif/plugin-plugins` unreachable.
- [ ] 2.2 Implement the Oclif `dataDir/package.json` (`oclif.schema: 1`) state reader and
  writer preserving preexisting npm-created `type: "user"` and `type: "link"` entries,
  normalizing legacy bare-string `oclif.plugins` entries to
  `{ name, tag: "latest", type: "user" }` on admitted writes (so a later native Oclif
  process discovers them), preserving unrelated fields, and serializing mutations safely.
- [ ] 2.3 Implement Bun native `trustedDependencies` tri-state handling (`absent` vs
  empty `[]` vs populated array) with no extra Habitat command, no auto-approval, and no
  implicit initialization or merging:
  - Preserve tri-state verbatim for both fresh and legacy `dataDir/package.json` across
    `install`, `link` registration, `update`, `UPDATE_HOOK`, `uninstall`, soft `reset`,
    and `reset --hard --reinstall` (snapshotting `absent` / `[]` / populated copy before
    `--hard` deletes `dataDir/package.json` and restoring that exact tri-state before
    replaying reinstalls; `reset --hard` without `--reinstall` deletes
    `dataDir/package.json` and returns to `absent`).
  - Inspect `bun pm untrusted` after mutating installs/updates/reinstalls and native
    `plugins:link` frozen installs, reporting blocked lifecycle scripts with the owning
    project directory (`<dataDir>` or linked root) and explicit
    `bun pm trust <package-name>...` action, and—when that owning manifest lacks
    `trustedDependencies`—emitting the warning that `bun pm trust` creates
    `trustedDependencies` in that owning manifest and replaces Bun's built-in
    default-trusted list (an existing empty or populated field already overrides the
    default list).
- [ ] 2.4 Implement all seven canonical native Oclif commands extending `@oclif/core`'s
  `Command` directly (zero Habitat admission binding or SDK startup) plus the native
  `UPDATE_HOOK` (each an implementation gate):
  - `plugins` (`--core`, `--json`)
  - `plugins:inspect` (`PLUGIN...`, default `.`, `-h`, `-v`, `--json`, `strict: false`)
  - `plugins:install` (alias `plugins:add`; `PLUGIN...`, `-f`, `-h`, `--jit`, `-s`, `-v`,
    `--json`, `strict: false`; npm name/tag/range/pin, existing bare local paths, valid
    `file:`/`file://` packages, Bun-supported Git forms including `git+https`/`git+http`/
    GitHub `owner/repo`, and HTTP(S) remote tarballs; explicit `CLIError` rejection and
    rollback for `git+file://`/`git://` and for real plain non-Oclif packages where
    `Config.valid === false`; `plugins:preinstall` and `plugins:postinstall` hooks)
  - `plugins:link` (`PATH`, default `.`, `-h`, `--[no-]install`, `-v`, `strict: true`;
    when `--install` is active on an existing `bun.lock` or `bun.lockb`, run exact-runtime
    `bun install --frozen-lockfile --no-save` under the linked project's own policy,
    preserving package-manager-owned manifest/lockfile bytes, reporting blocked scripts in
    the linked root, and never writing trust into the linked manifest; warn and register
    with zero spawns and no lockfile creation on foreign or missing lockfiles; skip
    cleanly on `--no-install`)
  - `plugins:reset` (`--hard`, `--reinstall`, `strict: true`; `--hard` removes `bun.lock`
    and `bun.lockb` alongside legacy lockfiles, `node_modules`, and `package.json`;
    `--hard --reinstall` preflights saved sources and refuses before deleting any data
    files or invoking Bun if any saved entry uses an unsupported source, restores
    `trustedDependencies` tri-state before replaying user installs, and relinks linked
    plugins with `install: false`, leaving linked roots unchanged)
  - `plugins:uninstall` (aliases `plugins:unlink`, `plugins:remove`; `PLUGIN...`, `-h`,
    `-v`, `strict: false`; zero Bun spawns for `link` entries; preserves
    `trustedDependencies` tri-state; emits `plugins:postuninstall`)
  - `plugins:update` (`-h`, `-v`, `strict: true`; resolves registry `latest`/dist-tag and
    semver-range updates while keeping exact version pins unchanged; warns and preserves
    saved unsupported sources while updating eligible entries; honors `aliases` and
    `jitPlugins`)
  - `UPDATE_HOOK` wired to `oclif.hooks.update` in `apps/habitat/package.json`
- [ ] 2.5 Wire all seven external-extension commands alongside `version:check` in
  `apps/habitat/src/oclif.ts` via `attachAppNativeCommand`, export `UPDATE_HOOK`, remove
  `@oclif/plugin-plugins` from `apps/habitat/package.json` `dependencies` and
  `oclif.plugins`, and verify `tsdown.config.ts` and `oclif manifest` emit the exact
  two-source root inventory with no third Habitat package and no new Bun runtime floor
  beyond `>=1.3.14` (verified on Bun `1.3.14`).

## 3. Packaged End-To-End And Regression Qualification

- [ ] 3.1 Add unit and projection tests (`apps/habitat/test/oclif/projection.test.ts` and
  owner-local external-plugin tests) separating stock `Config.load({ root })`
  discovery/dispatch from `createOclifHost` root enforcement: exact two-source root IDs,
  same-root strict `===` class-identity check (control + single-class mutation rejection),
  `attachAppNativeCommand` map-key collision refusal, `sourceBundle.entries` exclusion,
  zero public `@habitat-ai/cli/host` bypass, zero SDK startup, non-Bun mutator refusal
  with zero spawns (including `UPDATE_HOOK`), and legacy string normalization plus
  `trustedDependencies` tri-state preservation.
- [ ] 3.2 Upgrade `apps/habitat/test/native-oclif-extension-roundtrip.test.ts` (using Bun
  for local packs and installs, with disposable `HOME`, XDG, and Bun cache roots) to
  qualify packaged end-to-end:
  - Cold and fresh isolated `--frozen-lockfile` installs of packed `@habitat-ai/cli` +
    `@habitat-ai/sdk` with zero third Habitat package and zero `@oclif/plugin-plugins` or
    `npm`/`npx` binaries in `node_modules/.bin`
  - Stock `Config.load({ root })` and absolute packed `bin/run.js` discovery/dispatch for
    all seven commands, three aliases, `version:check`, `UPDATE_HOOK`, and preexisting
    typed `user` and `link` extensions
  - Staged loopback registry `1.0.0` → `1.1.0` qualification: begin serving **only**
    `1.0.0`, install separate cases via dist-tag (`latest`), semver range (`^1.0.0`), and
    exact pin (`1.0.0`), verify all invoke `1.0.0`, then serve `1.1.0` and move `latest`
    to `1.1.0` before both tag and range updates (`plugins:update` and `UPDATE_HOOK`):
    dist-tag and `^1.0.0` advance to and invoke `1.1.0`, while pinned `1.0.0` stays at
    `1.0.0`; plus `inspect`, soft `reset`, `reset --hard`, `reset --hard --reinstall`,
    and `uninstall` (undiscoverable in a fresh process)
  - Rejected installer-form, plain non-Oclif package, and saved-unsupported-source
    oracles: prove `git+file://`/`git://` fail with precise `CLIError`, full `dataDir`
    restoration, and zero fallback; prove a real plain package without `oclif` (which Bun
    installs but Oclif loads with `Config.valid === false`) refuses before registration
    and rolls back `dataDir` state and `node_modules`; prove saved unsupported sources
    warn and remain preserved during `update`/`UPDATE_HOOK` while eligible entries update,
    and block `reset --hard --reinstall` before deleting any files or invoking Bun (while
    normal `reset --hard` and `uninstall` succeed)
  - Separate `plugins:link` normative oracles: (a) native `bun.lock` frozen install
    preserving manager-owned manifest/lockfile bytes and linked-root policy/remediation
    (including the creation/default-list replacement warning when the linked manifest
    lacks `trustedDependencies`) without writing trust into linked manifest, (b) native
    `bun.lockb` frozen install with the same invariants, (c) foreign (`package-lock.json`,
    `yarn.lock`, `pnpm-lock.yaml`) and missing lockfile warn + register with zero lock
    creation and zero manager spawns, (d) `--no-install` leaving linked root untouched
    with zero spawns, and (e) `reset --hard --reinstall` relinking with `install: false`
    and proving linked root unchanged
  - Non-Bun (Node) host refusal oracle across mutating commands and `UPDATE_HOOK` with
    zero package-manager spawns
  - Legacy npm-era `dataDir` end-to-end case (without expanding public API): start from a
    preexisting npm-created `dataDir` with `package-lock.json`, unrelated manifest fields,
    explicit `trustedDependencies`, and `oclif.plugins` registrations (including bare
    string entries); prove the first normal mutating Bun operation (`--omit=dev`, not
    `--production`) creates `bun.lock`, preserves `package-lock.json` byte-for-byte,
    retains registrations, trust, and unrelated fields, and normalizes bare string
    entries for discovery in a new native Oclif process
  - Bun native `trustedDependencies` tri-state qualification (`absent` vs `[]` vs
    populated) on fresh and legacy data projects: built-in-list npm-registry control
    (including via configured registry) with and without an explicit array, plus unlisted
    script-bearing fixtures proving default blocked scripts (with owning-root remediation
    in both `<dataDir>` and linked roots, and the creation/default-list replacement
    warning emitted when the owning manifest lacks `trustedDependencies` rather than when
    an empty or populated field already exists), explicit `bun pm trust` in `<dataDir>`,
    preservation across `install`, `link` registration, `update`, `UPDATE_HOOK`,
    `uninstall`, soft `reset`, and `reset --hard --reinstall` (trusted scripts run while
    an untrusted sibling stays blocked), and clearing on `reset --hard` without
    `--reinstall`
  - File, Git, and remote tarball input qualification: qualify argv mapping for external
    secure forms (`git+https`, `https://...tgz`, GitHub `owner/repo`) and actual fetch
    with representative loopback `git+http` and loopback HTTP tarball fixtures, plus
    existing bare local paths and valid `file:`/`file://` tarball and directory inputs on
    Bun `1.3.14`
  - Exact Bun runtime verification (`process.execPath` of `bin/run.js`) plus hard negative
    guards proving neither `PATH` `npm`, nor bundled `npm-cli.js`, nor
    `@oclif/plugin-plugins` is reachable or invoked, and zero Habitat SDK / provider calls
- [ ] 3.3 Update `apps/habitat/test/installed-package.test.ts`, `apps/habitat/AGENTS.md`,
  and `apps/habitat/README.md` to reflect the exact root manifest inventory
  (`version:check` + seven `plugins` IDs + selected Habitat topics) and Bun-owned external
  extension lifecycle.
- [ ] 3.4 Run owning-project targets (`@habitat-ai/cli:typecheck`, `@habitat-ai/cli:test`,
  `@habitat-ai/cli:build`, `@habitat-ai/cli:manifest`,
  `@habitat-ai/cli:acceptance:oclif-native-plugins`,
  `@habitat-ai/cli:acceptance:oclif-native-runtime`,
  `@habitat-ai/cli:acceptance:oclif-installed-package`) and full `bun run check`, record
  the verified Bun version (`1.3.14`), and submit for Director/Designer review.
