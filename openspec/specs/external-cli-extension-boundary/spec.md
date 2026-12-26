# External CLI Extension Boundary Specification

## Purpose

Define the native Oclif boundary for genuine external CLI extensions without
sharing authority with curated agent-plugin lifecycle.
## Requirements
### Requirement: Oclif owns external extension lifecycle

The `habitat plugins` command surface MUST be distributed by
`@habitat-ai/cli` through one app-private native Bun lifecycle writer owned inside
`apps/habitat/src` and attached to the root Oclif command inventory without
creating a third Habitat package or adding `@oclif/plugin-plugins`. Oclif
(`@oclif/core`) MUST remain the native runtime loader for command discovery, argv
parsing, dispatch, help, `user` and `link` plugin loading, and typed
`dataDir/package.json` (`oclif.schema: 1`) state reads. Neither boundary may
provide another extension registry, guarded command delegates, candidate staging,
a runtime import sandbox, or shared authority with curated agent-plugin lifecycle.

The canonical native command IDs MUST be exactly `plugins`,
`plugins:inspect`, `plugins:install`, `plugins:link`, `plugins:reset`,
`plugins:uninstall`, and `plugins:update`. Native `plugins:add` (on
`plugins:install`) and `plugins:remove` and `plugins:unlink` (on
`plugins:uninstall`) MUST remain aliases and MUST NOT be reported as additional
canonical command owners. Existing command flags, arguments, and the native
`update` hook MUST be preserved, alongside native `plugins:preinstall`,
`plugins:postinstall`, and `plugins:postuninstall` hook emissions.

All CLI-owned package-manager operations for external CLI extensions MUST execute
through the exact Bun runtime of the command or hook (`process.execPath` after
verifying the process is running Bun). The CLI's minimum Bun engine version MUST
match the Bun version selected by the current Habitat preset.
Neither real `npm` via `PATH`, nor bundled `npm-cli.js`, nor `@oclif/plugin-plugins`,
nor `yarn` may be reachable from CLI-owned external lifecycle. Mutating lifecycle
operations—including `plugins:install`, `plugins:update`, the native `update`
hook, `plugins:uninstall` for `type: "user"` entries, `plugins:reset`, and
`plugins:link --install` on a native Bun lockfile—MUST fail closed with a
`CLIError` and zero package-manager spawns if invoked outside a verified Bun
runtime (such as a Node host).

For `plugins:link` (retaining `--[no-]install` with default `--install`):
- When `--install` is active and the linked extension root contains an existing
  native Bun lockfile (`bun.lock` or `bun.lockb`), the writer MUST run
  exact-runtime `bun install --frozen-lockfile --no-save` inside that linked root.
  That install applies the linked project's own manifest, trust, and script policy,
  MAY execute project-owned lifecycle scripts, preserves package-manager-owned
  manifest and lockfile bytes, and MUST report any blocked dependency scripts with
  remediation scoped to that linked root—and when the linked manifest lacks
  `trustedDependencies`, MUST warn that `bun pm trust` creates
  `trustedDependencies` in the linked manifest and replaces Bun's built-in
  default-trusted list. Habitat MUST NOT write `trustedDependencies` into the
  linked project's manifest.
- When `--install` is active and the linked extension root contains only a foreign
  lockfile (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) or no lockfile,
  the writer MUST warn, register the `type: "link"` entry in `dataDir/package.json`,
  create no `bun.lock` or `bun.lockb`, and perform zero package-manager spawns.
- When `--no-install` is passed, the writer MUST register the `type: "link"` entry
  with zero package-manager spawns, no lockfile warning, and no changes to the
  linked root.

The app-private writer MUST preserve preexisting npm-created `dataDir/package.json`
typed `type: "user"` and `type: "link"` registrations and unrelated manifest
fields. Mutating production install and update operations MUST use `--omit=dev`
(rather than `--production`, which freezes the lockfile on Bun `1.3.14`); on the
first normal Bun mutation of a preexisting npm-era `dataDir` containing
`package-lock.json`, the writer MUST allow Bun to create `bun.lock` while
retaining the original `package-lock.json` byte-for-byte alongside existing
`oclif` registrations, `trustedDependencies` tri-state, and unrelated manifest
fields, without expanding the public CLI API. Because pinned `@oclif/core`
cold loading filters typed `oclif.plugins` entries and does not discover bare
string records, the app-private writer MUST normalize legacy string records in
`oclif.plugins` to `{ name, tag: "latest", type: "user" }` during an admitted
writer operation so a subsequent native Oclif process discovers them.

Registry updates (`plugins:update` and the native `update` hook) MUST resolve
newer matching versions for dist-tag (`latest`) and semver-range (`^1.0.0`)
`type: "user"` registrations after `1.1.0` is served and `latest` moves to
`1.1.0` following an initial `1.0.0`-only install, while preserving exact version
pins (`1.0.0` stays pinned at `1.0.0`). Usable existing Bun-accepted installer
forms MUST remain supported unless this specification explicitly rejects them:

- Registry package names (including scoped names), tags, ranges, exact pins, and
  named `npm:` registry aliases.
- Explicit local paths (`./`, `../`, `.`, absolute paths, `file:`, and `file://`),
  and named `file:` aliases. Explicit local paths can contain literal `#-`.
- Direct Git transports (`git+https://`, `git+http://`, `git+ssh://`, and
  `ssh://`) and SCP-style `git@host:owner/repo` with an optional `.git` suffix.
  SCP-style hosts may be single-label or dotted and MUST begin with a nondigit.
- GitHub URLs and the `github:owner/repo` and `owner/repo` shorthands,
  including valid GitHub ref fragments containing `@`. Named GitHub aliases
  accept `name@github:owner/repo` and `name@https://github.com/owner/repo`.
- Direct GitLab and Bitbucket shorthands. Normalize `gitlab:group/repo` to
  `git+https://gitlab.com/group/repo.git` and `bitbucket:owner/repo` to
  `git+https://bitbucket.org/owner/repo.git` before launch.
- Direct HTTP(S) tarballs and named HTTP(S) tarball aliases.

Bare registry names and two-component GitHub shorthands MUST retain their
classification regardless of matching entries in the caller's working directory.
New relative local install sources MUST resolve from the caller's working
directory. Replaying saved relative local URLs MUST resolve from `dataDir`.
Ambiguous bare `.git` spellings such as `example.git` and
`host.example/group/repo.git` MUST fail with guidance to supply a qualified Git
URL or explicit local path. Home-relative and non-shorthand multi-segment
local spellings also require an explicit local path.

A rejected source MUST fail with a precise `CLIError` before registration. Reject
`git+file://` and `git://` standalone, after a package prefix (including malformed
prefixes), and within nested `npm:` aliases. Reject package-name aliases of
`git+https://`, `git+http://`, `git+ssh://`, `ssh://`, HTTP(S) URLs ending in
`.git`, GitLab or Bitbucket shorthands, and SCP-style remotes. An SCP-shaped
input must have a valid user or package prefix. Refuse SCP hosts beginning
with a digit and suggest an explicit `ssh://` URL.

Protect Bun's positional package arguments with `--`. Reject option-like
specifiers and tags, and reject Git refs when any `#`-delimited fragment segment
starts with `-` after trimming. Apply ref validation to new sources, nested aliases,
saved URLs and tags, and manifest dependencies. In saved tags and dependency
values, exempt only a raw explicit local path or `file:` value. A substring which
resembles a local path cannot exempt a source. Preserve literal characters in
explicit local paths.

Unknown schemes, malformed specifiers, packages whose resolved saved name would
be rejected on replay (option-like leading `-`, whitespace, `#`, or `:`), and
installed packages which native Oclif reports as `Config.valid === false` also
MUST fail with a precise `CLIError`. Preserve prior `dataDir` project state,
trust, extension registrations, and `node_modules` unchanged, restoring the
prior state if installation already mutated it. The writer MUST NOT fall back to
another package manager.

Both `plugins:update` and the native `update` hook MUST validate the freshly
installed package manifests and dependency identities before committing the
update, preserving the caller's Oclif root plugin and exit codes during
validation. If the update fails after mutation, including when a package fails
native Oclif validation or an unaliased source changes package identity, both
routes MUST restore the prior manifest, registrations, trust, lockfiles, and
`node_modules` and report the failure. If restoration itself fails, the error
MUST report that failure and identify the retained backup when one exists.

For saved `type: "user"` registrations during `plugins:update`, the native
`update` hook, and `plugins:reset [--hard] --reinstall`, active-source precedence
MUST be `url`-first. Before constructing a `name@tag` argument, validate the
stored name as an npm package name (disallowing `~` to match Bun `1.3.14`'s
package-name boundary). A URL-backed registration may retain
a legacy name with capital letters. Reject URL-backed names that resemble
options or contain whitespace, `#`, or `:`. Update and its hook MUST warn and
skip an invalid record while advancing eligible entries. Either reinstall
mode MUST refuse an invalid record before mutation.

- When `url` is a raw nonempty string (`url.length > 0`), `url` is the sole
  active source (trimmed only inside specifier parsing so whitespace-only stored
  values warn/refuse rather than falling through). Any stored inactive `tag` MUST
  be ignored for source selection, and BOTH the raw active `url` and optional
  raw inactive `tag` MUST be preserved byte-for-byte across successful `update`,
  `update` hook, and `reset [--hard] --reinstall` replays regardless of how the
  saved `url` parses (`npm`, `file`, or `repo`, including `alias@npm:...`; when
  an inactive `tag` was absent, no parsed `tag` may be persisted in its place).
  A nonempty unsupported `url` follows unsupported-source handling regardless of
  `tag`.
- When `url` is absent or empty (`""`), source selection MUST fall through to the
  stored `tag`. An empty tag, a tag with leading or trailing whitespace, an
  option-like tag, or an SCP-style source stored as a package tag is invalid for
  replay.

For existing blocked dependencies and unsupported saved sources:
- When one or more unsupported sources remain in `dataDir/package.json`
  `dependencies`, shared preflight MUST check all blocking dependencies together.
  This includes unsupported Git transports and Git refs with option-like
  segments. A raw npm-era `github:`, `gitlab:`, or `bitbucket:` dependency is a
  blocker when replaying an HTTP(S) (including `www.` or case-variant host/path)
  or SCP source of its corresponding registered plugin would conflict with the
  legacy dependency for that key. Matching aliased `github:` shorthands, raw
  unregistered dependencies, and working SSH-backed registrations remain
  eligible for normal updates. Bun may persist the registered SSH locator in
  place of the legacy shorthand in `dependencies`. Fresh installs use
  canonical URLs.
  Preflight runs before registration checks, snapshots, alias migration,
  deletion, or Bun launch, leaving `dataDir` and the installed
  tree byte-identical with zero network attempts. Diagnostics MUST name every
  blocking dependency and source class while omitting raw URLs and credentials.
  The diagnostic MUST give an actionable remediation without advising soft `plugins:reset`
  without `--reinstall`: `habitat plugins uninstall <name>` for a single blocker
  with a `type: "user"` registration; one `bun remove -- <all blocking names>`
  inside `dataDir` when no blocker has a `type: "user"` registration; or an
  explicit required sequence of one `bun remove -- <all blocking names>` inside
  `dataDir` followed by exact named `habitat plugins uninstall <name>` commands
  for every former `type: "user"` registration in the blocking set when multiple
  blockers include registered `type: "user"` entries. `plugins:update` and
  `plugins:reset [--hard] --reinstall` MUST fail nonzero with that `CLIError`,
  while the native `update` hook MUST emit a `Warning:` containing the same
  blocking dependencies and remediation and return cleanly (exit 0) so the
  surrounding command continues.
- When an unsupported active source (`url`, or `tag` when `url` is absent/empty)
  exists only in an `oclif.plugins` registration and not in
  `dataDir/package.json` `dependencies`, both `plugins:update` and the native
  `update` hook MUST warn, preserve that registration and any working
  installation untouched, and update all other eligible entries.
- Both soft `plugins:reset --reinstall` and `plugins:reset --hard --reinstall`
  MUST preflight manifest `dependencies` first and then saved active registration
  sources, refusing with a `CLIError` before mutating or deleting any `dataDir`
  files or invoking Bun, while normal `plugins:reset`, `plugins:reset --hard`
  (without `--reinstall`), and `plugins:uninstall` remain available.

The app-private writer MUST preserve Bun's native `trustedDependencies` tri-state
semantics (`absent` vs empty `[]` vs populated array) for both fresh and legacy
`dataDir/package.json` without adding an extra Habitat command, auto-approving
scripts, or implicitly initializing or merging `trustedDependencies`
(matching `Lockfile.hasTrustedDependency` in Bun `v1.3.14`
`src/install/lockfile.zig`):
- When `trustedDependencies` is absent, Bun applies its built-in default-trusted
  list to eligible npm-tag resolutions, including from a configured registry.
  Non-registry resolutions and unlisted registry packages with lifecycle scripts
  remain blocked.
- When `trustedDependencies` is present (including empty `[]` or populated), that
  explicit array replaces Bun's built-in default-trusted list.
- Users explicitly trust scripts that Bun blocks directly in the owning project
  directory (`bun pm trust <package-name>...` in `<dataDir>` for installed
  extensions, or in the linked extension root for linked dependencies). Whenever
  Bun blocks lifecycle scripts in either `<dataDir>` or a linked root, the writer
  MUST report the blocked package(s), the owning directory, and the explicit
  `bun pm trust <package-name>...` action; when that owning project's
  `package.json` lacks `trustedDependencies`, the warning MUST also state that
  `bun pm trust` creates `trustedDependencies` in that owning project's
  `package.json` and replaces Bun's built-in default-trusted list (so previously
  default-trusted npm-registry packages may later require explicit approval; an
  existing empty `[]` or populated `trustedDependencies` field already overrides
  the default list).
- Existing `trustedDependencies` tri-state (`absent` vs `[]` vs exact populated
  array) MUST be preserved verbatim across `plugins:install`, `plugins:link`
  registration, `plugins:update`, the native `update` hook, `plugins:uninstall`,
  and soft `plugins:reset` (without `--hard`).
- `plugins:reset --hard` without `--reinstall` MUST delete `node_modules`,
  `package.json`, `bun.lock`, `bun.lockb`, `yarn.lock`, and `package-lock.json` in
  `dataDir`, returning the data project to the absent state on later install.
- `plugins:reset --hard --reinstall` MUST snapshot the existing
  `trustedDependencies` tri-state (`absent`, `[]`, or populated copy) before
  deleting the installed tree and lockfiles. The writer MUST atomically replace
  `dataDir/package.json` with a manifest that restores that exact tri-state
  before replaying user reinstalls without auto-trusting anything new. It MUST
  relink linked extensions with dependency installation disabled
  (`install: false`) leaving each linked root unchanged.

External-extension commands and the native `update` hook MUST NOT parse through
Habitat's admission binding or start the Habitat SDK runtime.

#### Scenario: Installed native extension lifecycle is complete

- **WHEN** the installed `@habitat-ai/cli` artifact is exercised with explicit
  disposable `HOME`, XDG data/config/cache, Bun cache, and a staged loopback
  registry that first serves only `1.0.0` (installing separate cases via dist-tag
  `latest`, semver range `^1.0.0`, and exact pin `1.0.0`) and then serves `1.1.0`
  and moves `latest` to `1.1.0` before both tag and range updates, plus explicit
  local relative (`./`, `../`), absolute, and `file:`/`file://` inputs,
  representative loopback `git+http` and HTTP tarball fixtures, and preexisting
  npm-created `dataDir/package.json` user and linked registrations
- **THEN** root `habitat plugins` listing plus native `install`, `link`,
  `inspect`, `update`, `reset`, and `uninstall` routes operate through the
  app-private Bun lifecycle writer using the exact Bun runtime of `bin/run.js`
- **AND** the dist-tag and `^1.0.0` installations invoke `1.0.0`, advance to `1.1.0`
  on update, and invoke `1.1.0`, while the exact `1.0.0` pin stays at `1.0.0` on
  update; preexisting legacy installed and linked registrations are preserved; and
  reset and uninstall leave commands invokable exactly while present and
  undiscoverable in a new process after uninstall
- **AND** neither real `npm` via `PATH`, nor bundled `npm-cli.js`, nor
  `@oclif/plugin-plugins` is reachable or invoked, and Habitat SDK startup,
  lifecycle services, and provider adapters record zero calls

#### Scenario: Rejected installer form or invalid non-Oclif package rolls back cleanly

- **WHEN** `habitat plugins install` receives any rejected or unsupported
  installer form (for example, `git+file://` or `git://` standalone or in a
  `name@<spec>`/`@scope/name@<spec>` suffix, an unknown URL scheme, a leading-`-`
  specifier, or a real plain package without an `oclif` manifest that Bun
  installs and Oclif loads without throwing while setting `Config.valid === false`)
- **THEN** installation fails with a precise `CLIError` before registration
- **AND** the previous `dataDir` project state, `trustedDependencies` tri-state,
  preexisting extension registrations, and `node_modules` are restored unchanged
  with zero fallback to `npm`, `yarn`, or another package manager

#### Scenario: Saved unsupported source handles manifest-dependency refusal, url-first precedence, registration-only preservation, and reinstall preflight

- **WHEN** an existing `dataDir/package.json` contains one or more real installed
  legacy packages (or an unregistered dependency) whose unsupported source
  (for example, a raw npm-era hosted shorthand conflicting with its registered
  HTTPS, `www.`, or SCP replay) remains in `dataDir/package.json` `dependencies` alongside an
  eligible extension
- **THEN** `habitat plugins update` and `habitat plugins reset [--hard] --reinstall`
  refuse nonzero with a precise `CLIError` naming every blocking dependency and
  source class without exposing raw URLs, along with actionable remediation (`habitat plugins
  uninstall <name>` for a single `type: "user"` registered blocker, one
  `bun remove -- <all blocking names>` in `dataDir` for unregistered-only
  blockers, or combined `bun remove -- <all blocking names>` followed by exact
  named `habitat plugins uninstall <name>` commands for every former
  `type: "user"` registration in a multi-blocker/mixed set, never advising soft
  reset without `--reinstall`), while the native `update` hook emits a
  `Warning:` with the same blocking dependencies and remediation and returns
  cleanly (exit 0) so the surrounding command continues
- **AND** in every entry point, `dataDir` manifest, lockfile, registrations, and
  `node_modules` remain byte-identical with zero network attempts; running the
  exact advertised remediation unblocks `habitat plugins update` so eligible
  entries advance normally without reinstalling removed blockers
- **AND** when a `type: "user"` registration has a nonempty supported `url`
  (including an `alias@npm:...` URL that parses as `npm`) alongside an optional
  unsupported inactive `tag`, `update`, the native `update` hook, and
  `reset --hard --reinstall` replay the active `url` and preserve the raw active
  `url` and optional raw inactive `tag` byte-for-byte (never persisting a parsed
  `tag` when `tag` was absent); when `url` is empty (`""`) or absent, source
  selection falls through to `tag`, where registration-only unsupported sources
  warn and preserve untouched in `update`/`update` hook while eligible entries
  advance, and refuse preflight without mutation in `reset [--hard] --reinstall`
- **AND** normal `habitat plugins reset`, `habitat plugins reset --hard` (without
  `--reinstall`), and `habitat plugins uninstall` remain available

#### Scenario: Native update hook updates user extensions through Bun

- **WHEN** Oclif invokes the root `update` hook on an installed `@habitat-ai/cli`
  data directory containing `type: "user"` extensions (dist-tag/range and exact pin)
  under Bun
- **THEN** the `update` hook updates eligible user extensions through the exact
  Bun runtime, preserves exact pins and `trustedDependencies` tri-state, reports
  any blocked scripts, and triggers zero Habitat SDK startup
- **AND** invoking the `update` hook or a lifecycle operation that requires
  Bun under a non-Bun host fails closed with a `CLIError` and zero
  package-manager spawns

#### Scenario: An invalid update restores the previous installation

- **WHEN** `plugins:update` or the native `update` hook fetches a version that
  fails Oclif validation or an unaliased Git source that resolves to a renamed
  package
- **THEN** the operation reports a failure and restores the prior data
  manifest, registrations, trust, lockfiles, and installed tree
- **AND** the previously installed commands remain invokable and validation
  preserves the caller's Oclif configuration

#### Scenario: Bun native trustedDependencies tri-state is preserved across lifecycle routes

- **WHEN** fresh and legacy `dataDir/package.json` states are exercised across
  `absent`, empty `[]`, and populated `trustedDependencies` using both a
  built-in-list npm-registry control served from a configured registry at its
  canonical tarball path and unlisted script-bearing fixtures
- **THEN** when `trustedDependencies` is absent, only the built-in-list
  npm-registry control runs scripts while unlisted fixtures and non-registry
  resolutions are blocked and reported with `<dataDir>` remediation and the
  warning that `bun pm trust` creates `trustedDependencies` and replaces Bun's
  built-in default-trusted list
- **AND** when `trustedDependencies` is present (empty `[]` or populated after
  explicit `bun pm trust` in `<dataDir>`), the explicit array replaces Bun's
  built-in list, blocked-script warnings still report the blocked package(s) and
  `<dataDir>` remediation without claiming `bun pm trust` will create a new list,
  and the field never initializes or merges implicitly and is preserved verbatim
  across `install`, `link` registration, `update`, `update` hook, `uninstall`,
  soft `reset`, and `reset --hard --reinstall`
- **AND** `reset --hard --reinstall` keeps previously trusted packages executing
  scripts while an untrusted sibling remains on the default blocked-script path
  and every linked root remains unchanged, whereas `reset --hard` without
  `--reinstall` clears `dataDir/package.json`

#### Scenario: Link command honors native Bun lockfiles and protects foreign roots

- **WHEN** `habitat plugins link` runs with default `--install` against (a) a
  linked root with `bun.lock`, (b) a linked root with `bun.lockb`, (c) a linked
  root with a foreign (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`) or
  missing lockfile, and (d) `--no-install`
- **THEN** cases (a) and (b) execute exact-runtime
  `bun install --frozen-lockfile --no-save` under the linked project's own policy,
  preserve package-manager-owned manifest and lockfile bytes, report any blocked
  scripts with linked-root remediation (and, when the linked manifest lacks
  `trustedDependencies`, the warning that `bun pm trust` creates
  `trustedDependencies` and replaces Bun's built-in default-trusted list), and
  never write `trustedDependencies` into the linked manifest
- **AND** case (c) warns, registers the `type: "link"` entry, creates no `bun.lock`
  or `bun.lockb`, and performs zero package-manager spawns
- **AND** case (d) registers the `type: "link"` entry with zero package-manager
  spawns, no lockfile warning, and no changes to the linked root

#### Scenario: Legacy string oclif.plugins entries and npm-era dataDir survive first Bun mutation

- **WHEN** a preexisting npm-era `dataDir` contains `package-lock.json`,
  unrelated `package.json` fields, explicit `trustedDependencies` tri-state, and
  legacy `oclif.plugins` entries (including bare string records) and an admitted
  mutating Bun operation (`--omit=dev`) runs
- **THEN** Bun creates `bun.lock`, preserves the original `package-lock.json`
  byte-for-byte, preserves unrelated manifest fields and `trustedDependencies`
  tri-state, and normalizes legacy bare string entries to typed
  `{ name, tag: "latest", type: "user" }` records
- **AND** a subsequent native Oclif process discovers the preserved and
  normalized extensions through stock `Config` loading

#### Scenario: Installed extension receipt is closed

- **WHEN** the native lifecycle round trip completes
- **THEN** its acceptance receipt records the installed Habitat CLI artifact,
  the Bun runtime version used and the `@oclif/core` version resolved by that
  artifact, the exact external fixture packages, canonical command IDs, aliases,
  isolated state roots, and terminal native outcomes
- **AND** installed discovery and dispatch run from the isolated consumer
  without the source workspace or Nx, and the installed lifecycle introduces
  no additional release member, `@oclif/plugin-plugins` dependency, `npm`
  executable, or third Habitat package

#### Scenario: Native recovery is requested

- **WHEN** an operator invokes `habitat plugins uninstall`, `habitat plugins reset`,
  or `habitat plugins reset --hard` for a missing or broken extension entry
- **THEN** `@habitat-ai/cli` repairs or clears the Oclif `dataDir` state (including
  Bun lockfiles on `--hard`) without reading a private release store or source
  checkout
- **AND** an unsupported corruption mode surfaces a native CLI error and MUST NOT
  activate an application-owned recovery bootstrap or start the Habitat SDK runtime

### Requirement: External and curated plugin channels are disjoint

`habitat plugins` MUST manage only external Oclif extensions through the
app-private native Bun lifecycle writer and native Oclif loader composed inside
`@habitat-ai/cli`. `habitat agent plugins` MUST manage only curated
provider-native agent plugins through the Habitat agent-plugin topic and lifecycle
service. Neither command family may import the other's state writer or forward to
the other family.

#### Scenario: Command channels are enumerated

- **WHEN** Oclif command, topic, alias, and help discovery are inspected
- **THEN** external extension mechanics appear only under `habitat plugins`
- **AND** curated lifecycle commands appear only under
  `habitat agent plugins`

#### Scenario: Curated sync executes

- **WHEN** a valid `habitat agent plugins sync` request is dispatched
- **THEN** the curated topic and lifecycle service neither read nor mutate
  Oclif external extension state
- **AND** stock Oclif discovery retains its native extension state reads
