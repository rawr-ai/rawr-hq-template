## 1. Post-0.9.0 Rebase And Root-Inventory Reuse

- [x] 1.1 Rebase onto canonical post-`0.9.0` `#1064` (including `#1061`) so
  implementation reuses `attachAppNativeCommand` in
  `apps/habitat/src/harness/oclif/source-bundle.ts` directly without shipping a parallel
  root-inventory layer or touching `0.9.0`.
- [x] 1.2 Keep `attachAppNativeCommand` app-private (unexported from
  `apps/habitat/src/host.ts`), retaining its map-key collision refusal against selected
  Habitat commands and duplicate native keys (with no invented static `command.id`
  precheck), keeping `sourceBundle.entries` strictly scoped to selected Habitat commands,
  and preserving `createOclifHost`'s complete root-ID and strict `===` class-identity
  checks.
- [x] 1.3 Extend `discoveryPackage` in `apps/habitat/src/harness/oclif/harness.ts` so
  development-mode `discoveryModule` rewriting also updates `oclif.hooks.update.target`
  when `hooks.update.identifier === "UPDATE_HOOK"`.

## 2. App-Private Native Bun Lifecycle Writer (`apps/habitat/src/external-plugins/`)

- [x] 2.1 Implement the exact-runtime Bun runner in `apps/habitat/src/external-plugins/`
  using `process.execPath` verified via `process.versions.bun`. Fail closed with a
  `CLIError` and zero package-manager spawns when any mutating lifecycle operation
  (`install`, `update`, `UPDATE_HOOK`, `uninstall` for `user` entries, `reset`, or
  `link --install` on a native Bun lockfile) is invoked under a non-Bun host (e.g. Node).
  Forward `this.config.npmRegistry` via `--registry=<url>`, honor
  `HABITAT_NPM_LOG_LEVEL` / `--silent` / `--verbose`, protect positional Bun arguments
  with leading-`-` rejection and `--` terminators (with `bun info` flags before `--`),
  and keep `npm`, `npm-cli.js`, `yarn`, and `@oclif/plugin-plugins` unreachable.
- [x] 2.2 Implement the Oclif `dataDir/package.json` (`oclif.schema: 1`) state reader and
  writer preserving preexisting npm-created `type: "user"` and `type: "link"` entries,
  normalizing legacy bare-string `oclif.plugins` entries to
  `{ name, tag: "latest", type: "user" }` on admitted writes (so a later native Oclif
  process discovers them), preserving unrelated fields, preserving prior `node_modules`
  trees unchanged across rollback, and serializing mutations safely with per-`dataDir`
  locking.
- [x] 2.3 Implement Bun native `trustedDependencies` tri-state handling (`absent` vs
  empty `[]` vs populated array) with no extra Habitat command, no auto-approval, and no
  implicit initialization or merging:
  - Preserve tri-state verbatim for both fresh and legacy `dataDir/package.json` across
    `install`, `link` registration, `update`, `UPDATE_HOOK`, `uninstall`, soft `reset`,
    and `reset --hard --reinstall` (atomically replacing `dataDir/package.json` with a
    clean seed preserving exact tri-state before replaying reinstalls; `reset --hard`
    without `--reinstall` deletes `dataDir/package.json` last and returns to `absent`).
  - Inspect `bun pm untrusted` (including nested `node_modules` leaf paths with scoped
    package names) after mutating installs/updates/reinstalls and native `plugins:link`
    frozen installs, reporting blocked lifecycle scripts with the owning project directory
    (`<dataDir>` or linked root) and explicit `bun pm trust <package-name>...` action,
    and—when that owning manifest lacks `trustedDependencies`—emitting the warning that
    `bun pm trust` creates `trustedDependencies` in that owning manifest and replaces
    Bun's built-in default-trusted list (an existing empty or populated field already
    overrides the default list).
- [x] 2.4 Implement all seven canonical native Oclif commands extending `@oclif/core`'s
  `Command` directly (zero Habitat admission binding or SDK startup) plus the native
  `UPDATE_HOOK`:
  - `plugins` (`--core`, `--json`)
  - `plugins:inspect` (`PLUGIN...`, default `.`, `-h`, `-v`, `--json`, `strict: false`)
  - `plugins:install` (alias `plugins:add`; `PLUGIN...`, `-f`, `-h`, `--jit`, `-s`, `-v`,
    `--json`, `strict: false`; npm name/tag/range/pin, explicit local paths `./`, `../`,
    `.`, absolute, `file:`, `file://` while bare `foo`/`@scope/foo`/`owner/repo`/`*.git`
    retain registry/GitHub/`.git` meaning regardless of CWD, Bun-supported Git forms
    including `git+https://`/`git+http://`/`git+ssh://`/`github:owner/repo`/`owner/repo`,
    and HTTP(S) remote tarballs; explicit `CLIError` rejection and unchanged rollback for
    every rejected/unsupported installer form including `git+file://`/`git://` standalone
    or in `@tag` suffixes, leading-`-` specifiers, unknown schemes, and real plain
    non-Oclif packages that Oclif loads without throwing while setting
    `Config.valid === false`; `plugins:preinstall` and `plugins:postinstall` hooks)
  - `plugins:link` (`PATH`, default `.`, `-h`, `--[no-]install`, `-v`, `strict: true`;
    when `--install` is active on an existing `bun.lock` or `bun.lockb`, run exact-runtime
    `bun install --frozen-lockfile --no-save` under the linked project's own policy,
    preserving package-manager-owned manifest/lockfile bytes, reporting blocked scripts in
    the linked root, and never writing trust into the linked manifest; warn and register
    with zero spawns and no lockfile creation on foreign or missing lockfiles; skip
    cleanly on `--no-install`)
  - `plugins:reset` (`--hard`, `--reinstall`, `strict: true`; both soft `--reinstall` and
    `--hard --reinstall` preflight saved unsupported sources in `url`, `tag`, or manifest
    `dependencies` and refuse before mutating/deleting any data files or invoking Bun;
    `--hard` removes `node_modules`, `bun.lock`, `bun.lockb`, `yarn.lock`, and
    `package-lock.json` sequentially before unlinking `package.json` or atomically
    replacing it with the trust-preserving seed on `--reinstall`, and relinks linked
    plugins with `install: false`, leaving linked roots unchanged)
  - `plugins:uninstall` (aliases `plugins:unlink`, `plugins:remove`; `PLUGIN...`, `-h`,
    `-v`, `strict: false`; zero Bun spawns for `link` entries; preserves
    `trustedDependencies` tri-state; emits `plugins:postuninstall`)
  - `plugins:update` (`-h`, `-v`, `strict: true`; resolves registry `latest`/dist-tag and
    semver-range updates while keeping exact version pins unchanged; refuses nonzero with
    precise `CLIError` and untouched state when an unsupported `git+file://` or `git://`
    entry remains in manifest `dependencies`; warns and preserves registration-only
    unsupported sources while advancing eligible entries; honors `aliases` and
    `jitPlugins`)
  - `UPDATE_HOOK` wired to `oclif.hooks.update` in `apps/habitat/package.json` (warns with
    the same blocking dependency/remediation and returns exit 0 when an unsupported entry
    remains in manifest `dependencies`, keeping `dataDir` and `node_modules`
    byte-identical with zero network attempts)
- [x] 2.5 Wire all seven external-extension commands alongside `version:check` in
  `apps/habitat/src/oclif.ts` via `attachAppNativeCommand`, export `UPDATE_HOOK`, remove
  `@oclif/plugin-plugins` from `apps/habitat/package.json` `dependencies` and
  `oclif.plugins`, and verify `tsdown.config.ts` and `oclif manifest` emit the exact
  two-source root inventory with no third Habitat package and no new Bun runtime floor
  beyond `>=1.3.14` (verified on Bun `1.3.14`).

## 3. Packaged End-To-End And Regression Qualification

- [x] 3.1 Add unit and projection tests (`apps/habitat/test/oclif/projection.test.ts` and
  `apps/habitat/test/oclif/external-plugins.test.ts`, scoped to disposable fixture
  `HABITAT_DATA_DIR`) separating stock `Config.load({ root })` discovery/dispatch from
  `createOclifHost` root enforcement: exact two-source root IDs, same-root strict `===`
  class-identity check (control + single-class mutation rejection),
  `attachAppNativeCommand` map-key collision refusal, `sourceBundle.entries` exclusion,
  zero public `@habitat-ai/cli/host` bypass, zero SDK startup, non-Bun mutator refusal
  with zero spawns (including `UPDATE_HOOK`), specifier CWD collision controls, nested
  `bun pm untrusted` leaf parsing, leading-`-` and `@tag` unsupported-scheme rejection,
  and legacy string normalization plus `trustedDependencies` tri-state preservation.
- [x] 3.2 Upgrade `apps/habitat/test/native-oclif-extension-roundtrip.test.ts` (using Bun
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
    oracles: prove `git+file://`/`git://` (standalone and `@tag` suffix), unknown schemes,
    leading-`-` specifiers, and real plain non-Oclif packages (`Config.valid === false`)
    fail with precise `CLIError`, restore prior `dataDir` state and `node_modules`
    unchanged (including locked postinstall UUID nonce survival), and never fall back;
    prove real manifest-dependency unsupported sources (`git+file://` and `git://`) cause
    `plugins:update` to fail nonzero and `UPDATE_HOOK` to warn and exit 0 with
    byte-identical state and zero network attempts (with eligible advancement after
    uninstall remediation); prove registration-only unsupported sources (`url` and `tag`)
    warn/preserve while eligible entries advance; prove both soft `reset --reinstall` and
    `reset --hard --reinstall` refuse before mutating or deleting any files or invoking
    Bun (while normal `reset`, `reset --hard`, and `uninstall` succeed)
  - Separate `plugins:link` normative oracles: (a) native `bun.lock` frozen install
    preserving manager-owned manifest/lockfile bytes and linked-root policy/remediation
    (including the creation/default-list replacement warning when the linked manifest
    lacks `trustedDependencies`) without writing trust into linked manifest, (b) native
    `bun.lockb` frozen install with the same invariants, (c) foreign (`package-lock.json`,
    `yarn.lock`, `pnpm-lock.yaml`) and missing lockfile warn + register with zero lock
    creation and zero manager spawns, (d) `--no-install` leaving linked root untouched
    with zero spawns, and (e) `reset --hard --reinstall` relinking with `install: false`
    and proving linked root unchanged
  - Deterministic cross-process lock contention oracle (trusted gated non-Oclif install
    holding lock while packaged `plugins:link` emits live lock-wait status, then releasing
    gate so invalid install rolls back and link registration survives)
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
    populated) on fresh and legacy data projects, including a nested `node_modules`
    hoisted-collision fixture proving leaf scoped package reporting and explicit
    `bun pm trust` remediation
  - File, Git, SSH/SCP, GitHub/GitLab/Bitbucket, and alias input qualification: verify
    real packaged Bun `1.3.14` install, invocation, unchanged `--force` reinstall, and
    cold-cache `reset --hard --reinstall` across loopback `git+http`, per-child Git
    `url.insteadOf` (`git+https://`, canonicalized `gitlab:` -> `git+https://gitlab.com/...git`,
    canonicalized `bitbucket:` -> `git+https://bitbucket.org/...git`), synthetic
    `GIT_SSH_COMMAND` (`git+ssh://`, `ssh://`, single-label and dotted SCP
    `git@host:owner/repo[.git]` with unrelated `git` dependency non-collision), loopback
    `GITHUB_API_URL` (`https://github.com/o/r`, `github:o/r`, `o/r`, `alias@github:o/r`,
    `alias@https://github.com/o/r`), loopback HTTP tarballs and HTTP/file/npm aliases,
    and explicit local relative (`./`, `../`), absolute, and `file:`/`file://` inputs;
    verify preflight rejection without mutation for nested `npm:` `git+file://`/`git://`
    forms, non-realizable Git/GitLab/Bitbucket package-name aliases, numeric IPv4 SCP,
    and leading-`-` Git `#ref` fragments, plus warn-preserve legacy update behavior for
    uninstallable saved URL/tag records
  - Exact Bun runtime verification (`process.execPath` of `bin/run.js`) plus hard negative
    guards proving neither `PATH` `npm`, nor bundled `npm-cli.js`, nor
    `@oclif/plugin-plugins` is reachable or invoked, and zero Habitat SDK / provider calls
- [x] 3.3 Update `apps/habitat/test/installed-package.test.ts`, `apps/habitat/AGENTS.md`,
  and `apps/habitat/README.md` to reflect the exact root manifest inventory
  (`version:check` + seven `plugins` IDs + selected Habitat topics) and Bun-owned external
  extension lifecycle.
- [ ] 3.4 Run owning-project targets (`@habitat-ai/cli:typecheck`, `@habitat-ai/cli:test`,
  `@habitat-ai/cli:build`, `@habitat-ai/cli:manifest`,
  `@habitat-ai/cli:acceptance:oclif-native-plugins`,
  `@habitat-ai/cli:acceptance:oclif-native-runtime`,
  `@habitat-ai/cli:acceptance:oclif-installed-package`), strict pinned OpenSpec
  validation, and full `bun run check` on the frozen candidate commit (verified Bun
  `1.3.14`). Completed by the exact committed-HEAD gate receipt outside this commit.

## Deferred

The following bounded follow-ups remain out of scope for this change and are tracked for
future hardening:

- Interruption and crash-recovery cleanup (stale backup/lock artifacts left after abrupt
  process termination)
- Malformed `dataDir/package.json` or `trustedDependencies` shape handling
- `plugins --json` output shape parity beyond canonical command contract coverage
- Verbose registry URL echo formatting
- Lock-wait status emission under a Node host
- Success-vs-link and stale-RMW concurrency oracles
- Versioned / `x.tgz` bare-name collision coverage
- Cosmetic scoped Git/GitHub registration shape
