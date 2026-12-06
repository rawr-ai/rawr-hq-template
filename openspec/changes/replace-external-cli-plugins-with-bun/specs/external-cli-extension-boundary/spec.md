## MODIFIED Requirements

### Requirement: Oclif owns external extension lifecycle

The `habitat plugins` command surface MUST be distributed by
`@habitat-ai/cli` through one app-private native Bun lifecycle writer owned inside
`apps/habitat/src` and attached to the root Oclif command inventory without
creating a third Habitat package or adding `@oclif/plugin-plugins`. Oclif
(`@oclif/core`) MUST remain the native runtime loader for command discovery, argv
parsing, dispatch, help, `user` and `link` plugin loading, and legacy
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

All package-manager operations for external CLI extensions MUST execute through
the exact Bun runtime running `bin/run.js` (`process.execPath` verified as Bun).
Neither real `npm` via `PATH`, nor bundled `npm-cli.js`, nor `@oclif/plugin-plugins`,
nor `yarn` may be reachable from CLI-owned external lifecycle. Mutating lifecycle
operations MUST fail closed rather than fall back to an ambient package manager if
invoked outside a verified Bun runtime. For `plugins:link` (retaining
`--[no-]install`), automatic dependency installation MUST run exact-runtime
`bun install --frozen-lockfile --no-save` only when the linked extension root
already contains a native Bun lockfile (`bun.lock` or `bun.lockb`), preserving the
linked manifest and lockfile byte-for-byte; foreign (`package-lock.json`,
`yarn.lock`, `pnpm-lock.yaml`) or absent lockfiles MUST skip automatic dependency
installation with a warning rather than invoking `npm`/`yarn` or writing a new
`bun.lock` into the linked repository.

The app-private writer MUST preserve preexisting npm-created `dataDir/package.json`
state—including `type: "user"`, `type: "link"`, and normalized legacy string
registrations—and MUST honor Bun's normal install-script trust rules without adding
an extra Habitat command or auto-approving scripts. It MUST NOT auto-trust a
requested extension or any transitive dependency. Users record explicit script
trust directly in the existing Oclif data project (`<dataDir>`) via Bun's native
action `bun pm trust --cwd=<dataDir> <package-name>...` (or running `bun pm trust`
inside `<dataDir>`, or editing `trustedDependencies` in `<dataDir>/package.json`).
When Bun blocks lifecycle scripts during `install`, `update`, `UPDATE_HOOK`, or
`reset --reinstall`, the writer MUST detect and report the blocked package(s) and
surface `<dataDir>` plus that explicit Bun trust action.

An already-explicit `trustedDependencies` array in `dataDir/package.json` MUST be
preserved verbatim across `plugins:install`, `plugins:update`, `UPDATE_HOOK`,
`plugins:uninstall`, and soft `plugins:reset` (without `--hard`).
`plugins:reset --hard` without `--reinstall` MUST delete `node_modules`,
`package.json`, `bun.lock`, `bun.lockb`, `yarn.lock`, and `package-lock.json` in
`dataDir` (clearing `trustedDependencies` along with `package.json`).
`plugins:reset --hard --reinstall` MUST snapshot the existing explicit
`trustedDependencies` array from `dataDir/package.json` before deleting those files
and MUST restore that exact preserved `trustedDependencies` array into the
recreated `dataDir/package.json` before replaying reinstalls, while keeping any
untrusted package on Bun's default blocked-script path. External-extension commands
MUST NOT parse through Habitat's admission binding or start the Habitat SDK runtime.

#### Scenario: Installed native extension lifecycle is complete

- **WHEN** the installed `@habitat-ai/cli` artifact is exercised with explicit
  disposable `HOME`, XDG data/config/cache, Bun cache, and loopback registry inputs
  serving distinct `1.0.0` and `1.1.0` extension releases, plus local file and Git
  extension fixtures and preexisting npm-created `dataDir/package.json` user and
  linked registrations
- **THEN** root `habitat plugins` listing plus native `install`, `link`,
  `inspect`, `update` (and the native `update` hook), `reset`, and `uninstall`
  routes operate through the app-private Bun lifecycle writer using the exact Bun
  runtime of `bin/run.js`
- **AND** installing `1.0.0`, invoking its command, updating to `1.1.0`, invoking
  the updated command, preserving preexisting legacy installed and linked
  registrations, resetting, and uninstalling all succeed with commands invokable
  exactly while present and undiscoverable in a new process after uninstall
- **AND** an extension or dependency with lifecycle install scripts has its scripts
  blocked by default with explicit operator reporting naming `<dataDir>` and the
  explicit Bun trust action (`bun pm trust --cwd=<dataDir> <package-name>...`),
  executes those scripts only after explicit trust is recorded in
  `dataDir/package.json` `trustedDependencies`, and retains that explicit
  `trustedDependencies` list verbatim across `update`, `uninstall`, soft `reset`,
  and `reset --hard --reinstall` while keeping untrusted packages blocked by default
  (and clearing `trustedDependencies` only on `reset --hard` without `--reinstall`)
- **AND** neither real `npm` via `PATH`, nor bundled `npm-cli.js`, nor
  `@oclif/plugin-plugins` is reachable or invoked, and Habitat SDK startup,
  lifecycle services, and provider adapters record zero calls

#### Scenario: Installed extension receipt is closed

- **WHEN** the native lifecycle round trip completes
- **THEN** its acceptance receipt records the installed Habitat CLI artifact,
  the verified Bun version (`1.3.14`), the exact external fixture packages,
  canonical command IDs, aliases, isolated state roots, and terminal native
  outcomes
- **AND** no source workspace, Nx project, release member, `@oclif/plugin-plugins`
  dependency, `npm` executable, or third Habitat package participates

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
- **THEN** Oclif external extension state remains unread and unchanged
