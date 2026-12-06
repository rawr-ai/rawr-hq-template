# `@habitat-ai/cli`

Habitat's Oclif CLI and native Nx integration. The package owns the portable
repository preset, Habitat policy projection, and the public `habitat` command.

## Install Globally

Bun is the only supported package manager for Habitat. The public npm registry
serves package metadata and tarballs only; do not install or update Habitat
with other package managers.

### Prerequisites

- macOS or Linux (Windows is not supported in 0.8.1).
- Bun `>=1.3.14` (package manager and `#!/usr/bin/env bun` CLI runtime).
- Node `^24.18.1` (required by underlying tooling).

### Install

```sh
bun add --global @habitat-ai/cli@latest
```

### Configure `PATH` (including ordinary SSH)

Ensure Bun's bin directory (`${BUN_INSTALL:-$HOME/.bun}/bin`) is on `PATH` so
both `bun` and the globally installed `habitat` executable resolve in fresh
terminals and ordinary SSH sessions:

```sh
export PATH="${BUN_INSTALL:-$HOME/.bun}/bin:$PATH"
```

Place this export in startup files loaded by non-interactive and login SSH
shells (for zsh on macOS, `~/.zshenv` or `~/.zprofile`; for bash,
`~/.bash_profile` and above any interactive-only guard in `~/.bashrc`).

### Verify from a fresh shell

Open a new terminal (or run a fresh login shell / SSH command) and confirm:

```sh
command -v bun habitat
habitat --version
habitat --help
```

### Check for Updates

Run an explicit, read-only release check against the configured package
registry:

```sh
habitat version check
```

Add `--json` for machine-readable output. When a newer stable release exists on
the `latest` dist-tag, `habitat version check` prints the installed and latest
stable versions along with `bun add --global @habitat-ai/cli@latest`. It never
installs or modifies packages automatically. Ordinary commands (`--version`,
`--help`, `resolve`, `check`, `agent plugins ...`, `dev ...`) stay offline and
do not query the registry.

### Update

Update the global installation with the same command:

```sh
bun add --global @habitat-ai/cli@latest
```

For repository-local adoption and upgrades, use the Bun/Nx commands below rather
than the global installer. For platform development in a source checkout, run
the explicit source entrypoint (`bun apps/habitat/src/index.ts ...`) instead of
replacing the globally installed release.

## External Oclif Extensions

The CLI composes Oclif's native extension lifecycle without wrapping or
reimplementing it:

```sh
habitat plugins --help
```

`@oclif/plugin-plugins` owns listing, installation, linking, inspection,
updates, reset, uninstallation, aliases, and its native per-user state.

## Curated Agent Plugins

`habitat agent plugins check|package|status|sync|test|vendors update` projects
the platform lifecycle service. Use each command's native `--help` for its
closed request shape. Content repositories, immutable Git identities, provider
homes and package outputs are explicit inputs, not executable plugin discovery.

Current-main consumes `.habitat/agent-plugin-lifecycle/channels/current-main.json`
and the selected commit's `.habitat/release-input.json`. Older `.rawr` paths are
not fallback aliases. Publishing these records in Marketplace is a separate
repository-owner adoption action; installing the CLI does not migrate them.

The Codex, Claude, and Antigravity targets can configure a plugin's declared
loopback HTTP MCP server in the selected host home. Installing this CLI alone
does not change host settings. Run one sync per home at a time: independent
processes do not share a ledger lock. Antigravity's native `agy` can rewrite
`mcp_config.json` with broader read permissions; do not store credentials
directly in that file.

Technical telemetry defaults to disabled. `HABITAT_TELEMETRY` accepts explicit
JSON matching the SDK's `OpenTelemetryNodeConfigSchema`, excluding
`processIdentity`, which the app supplies. Enabled configuration specifies all
three OTLP HTTP signal URLs, headers, timeouts and export settings. It is read
only after native command admission; help and parser refusals acquire nothing.
Telemetry configures transport, not a HyperDX/ClickHouse backend or product
analytics pipeline.

## Development Operations

The four generic operations use native Git and Graphite through the selected
Effect Platform Node resources:

```sh
habitat dev repo sync-upstream
habitat dev stack doctor
habitat dev stack drain
habitat dev worktree cleanup --prefix wt- --trunk main
```

Commands target `--repository <path>` or the invoking directory. Mutators plan
by default; `--apply` executes and `--dry-run` overrides it. Optional repeated
`--scratch-file` inputs check only those files, with warning or explicit
`--scratch-mode block`; Habitat assumes no personal document layout.

Upstream sync fast-forwards the current checkout from its Git-configured upstream
or paired `--remote`/`--branch` override. It creates no integration branch and
does not maintain Graphite ancestry. Cleanup requires an explicit local trunk,
preserves current/pinned/detached/locked/trunk worktrees and defaults to merged
branches only. A failed native removal stops the remaining removals; there is no
force removal or branch deletion.

Stack drain submits the current downstack and requests one native Graphite
merge. `Requested` means accepted submission, not completed merging. After the
operator or workstream verifies actual merge completion, use Graphite's native
`gt sync --force --no-restack --no-interactive` once. The forced sync has native
repository-wide update/cleanup scope; protect unrelated work before invoking it.
Habitat does not implement a polling, resubmission or automatic cleanup loop.

## Create A Repository

Nx invokes the package's Bun-only `preset` generator while creating the workspace:

```sh
bunx create-nx-workspace@23.1.1 my-workspace \
  --preset=@habitat-ai/cli \
  --packageManager=bun
```

Nx initializes Git after the preset returns. Activate the repository hooks once
that boundary exists:

```sh
cd my-workspace
bunx nx generate @habitat-ai/cli:init --no-interactive
```

The preset creates generic Bun, Nx, TypeScript, Biome, and Habitat scheduler
configuration. It does not copy blueprints, select product policy, or author the
repository's `AGENTS.md` hierarchy.

## Adopt An Existing Bun Nx Repository

```sh
bunx nx add @habitat-ai/cli --no-interactive
```

`nx add` invokes `init`. Existing nonempty hooks and unrelated Nx/Codex
configuration remain consumer-owned. A Bun repository may additionally invoke the
`preset` generator to adopt the portable repository spine.

Later package releases use ordinary Nx migrations:

```sh
bunx nx migrate @habitat-ai/cli@latest
bun install
```

The first command updates the fixed CLI/SDK pair and writes any applicable
Habitat migrations. If Nx generated a nonempty migration plan, review it and
apply those package-owned repository changes:

```sh
bunx nx migrate --run-migrations=migrations.json
```

A package-only upgrade may correctly generate no migration file. Do not replay
an older plan or synthesize one. No consumer copies or independently maintains
the preset wiring.

**Windows is not supported in 0.9.0.** Installed-package acceptance runs on
Linux in CI and separately on macOS; Windows is not tested in CI. In earlier
hosted Windows
runs, the package-manager install inside `create-nx-workspace` and the install
of the new pair during an upgrade intermittently stalled past their deadlines,
with the cause not identified. The Windows policy behaviour described below is
kept in the CLI but is no longer tested.

**Windows policy checks:** Habitat can check explicit files with Grit on
Windows. If a selected Grit rule scans a directory, the CLI reports
`cannot evaluate on Windows`, marks the application as an error, and exits
nonzero from `habitat check`. This includes rules whose patterns might work
on Windows in isolation. Run the same selection on macOS or Linux to obtain
a verdict. The distinction is the input to Grit: a catalog rule that resolves
a directory or glob to an explicit file list still gets checked. The bundled
service v1 and resource v1 policies include direct directory scans; a new
preset does not select them automatically. Native structure checks are
unaffected. Codex agent-stop runs structure checks, not Grit.

Windows also limits the length of a native command line. A large explicit
file list may not fit; that check returns an error, not a partial result.
Run the full selection on macOS or Linux rather than dropping files.

Habitat's inferred Nx policy targets distinguish host platforms when they
run Grit, even for explicit files. Custom cacheable targets that wrap `habitat check`
must do the same or run uncached; a cached POSIX pass is not a Windows result.

**Existing services on the beta.51 oRPC cohort:** updating the CLI/SDK pair
does not change which service policy a repository selected. For the bundled
service blueprint, change the service's own `habitat.toml` from version 3
to 5, or from 4 to 6, preserving its existing base policy. Do not infer the
selection from the installed package version. From the workspace root, run
`habitat resolve --json`, then `habitat check --owner <project> --json`.
Look for the evaluated `service_v5_effect_bridge` or `service_v6_effect_bridge`
rule. A pass on the older rule does not cover the renamed bridge. Align any
direct native dependencies with the selected SDK; a single physical oRPC
and Effect installation is required. Plain handlers need no bootstrap;
Effect services use only the SDK facade in `src/service/impl.ts`.

Habitat `0.5.3` used Nx `23.1.0`, whose provenance reader predates npm 12. When
that exact historical pair is upgraded under npm 12, pin the migration CLI and
scope Nx's documented compatibility flag to both migration commands. The first
command generates the migration; the install materializes the released pair;
the final command applies the repository changes:

```sh
NX_MIGRATE_CLI_VERSION=23.1.1 NX_SKIP_PROVENANCE_CHECK=true \
  bunx nx migrate @habitat-ai/cli@0.6.0
bun install
NX_MIGRATE_CLI_VERSION=23.1.1 NX_SKIP_PROVENANCE_CHECK=true \
  bunx nx migrate --run-migrations=migrations.json --no-interactive
```

Only the historical Nx `23.1.0` upgrade needs that compatibility scope. Nx
`23.1.1` and later verify provenance normally.
