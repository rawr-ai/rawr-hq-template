# `@habitat-ai/cli`

Habitat's Oclif CLI and native Nx integration. The package owns the portable
repository preset, Habitat policy projection, and the public `habitat` command.

## Install Globally

This section is the canonical guide to installing and updating the released
CLI. Install and update it with Bun only; the npm registry serves the package.
The CLI supports macOS and Linux. Windows is not supported.

The `habitat` executable is `bin/run.js`, which starts with
`#!/usr/bin/env bun`, so `bun` must resolve on `PATH` wherever `habitat` runs.
The package declares Bun `>=1.3.14` and Node `^24.18.1` in `engines`. Bun runs
the CLI. Node belongs to the package's Nx toolchain: `node` must be on `PATH`
when you install or update, because Bun runs the postinstall script of the
`nx` dependency with Node.

1. Install or update the latest stable global CLI release (`--no-cache`
   refreshes package metadata instead of reusing an aged Bun manifest cache):

   ```sh
   bun add --global @habitat-ai/cli@latest --no-cache
   ```

2. Find Bun's global bin directory, which holds the `habitat` link:

   ```sh
   bun pm bin -g
   ```

3. Put that directory, and the directory that holds `bun`, on `PATH` in a
   startup file that every shell reads. For zsh, use `~/.zshenv`: commands run
   as `ssh host habitat ...` start a non-interactive shell that does not read
   `~/.zprofile` or `~/.zshrc`. For bash, use `~/.bash_profile` and the top of
   `~/.bashrc`, before any line that returns early for non-interactive shells.
   Replace each placeholder with the directory itself:

   ```sh
   export PATH="<bun pm bin -g output>:<directory of bun>:$PATH"
   ```

4. From a new terminal, confirm both executables resolve:

   ```sh
   command -v bun habitat
   habitat --version
   ```

   If you run Habitat on a remote machine, verify a non-interactive SSH session
   as well:

   ```sh
   ssh <host> 'command -v bun habitat && habitat --version'
   ```

Starting in `0.9.0`, check whether a newer stable release is available with:

```sh
habitat version check
```

Earlier global installs do not include `habitat version check`; update them
first with `bun add --global @habitat-ai/cli@latest --no-cache`. The check
reads the `latest` dist-tag from the registry that Bun is configured to use,
and changes nothing. When a newer stable release exists, it prints the
installed and latest versions along with the global CLI update command
`bun add --global @habitat-ai/cli@latest --no-cache`. It exits with status 1
only when the registry cannot be read or when the installed or registry version
data is unusable. Add `--json` for machine-readable output. No other command
looks up a newer Habitat CLI release: `--version`, `--help`,
`agent plugins sync` and the rest never make that query.

Repositories that adopt Habitat pin the CLI with Bun and Nx, as described
below, rather than through the global installation. To develop the CLI from a
source checkout, run `bun apps/habitat/src/index.ts ...` from the repository
root; this does not change the global installation.

## External Oclif Extensions

The CLI provides external extension management through an app-private Bun-backed
Oclif surface while retaining Oclif as the native extension loader:

```sh
habitat plugins --help
```

`habitat plugins`, `plugins:inspect`, `plugins:install` (`plugins:add`),
`plugins:link`, `plugins:reset`, `plugins:uninstall` (`plugins:remove`,
`plugins:unlink`), `plugins:update`, and the native `update` hook run through
the exact Bun executable running `habitat`, preserve Oclif's per-user
`dataDir/package.json` (`oclif.schema: 1`), and honor Bun's native
`trustedDependencies` rules without auto-trusting install scripts. When Bun
blocks lifecycle scripts, run `bun pm trust <package>...` inside the reported
directory. `plugins:link` auto-installs dependencies via frozen Bun install only
when a native `bun.lock` or `bun.lockb` exists in the linked directory, and
retains `--no-install`.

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

Fresh repositories use Bun 1.5.0 and Nx 23.3.0. Bun 1.4 and later create
version 2 lockfiles that Nx 23.1.1 cannot read. Existing workspaces on Nx
23.1.1 can keep their version 1 lockfiles. Upgrade Nx before regenerating
a lockfile with a newer Bun version.

Nx invokes the package's Bun-only `preset` generator while creating the workspace:

```sh
bunx create-nx-workspace@23.3.0 my-workspace \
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

**Windows is not supported in 0.11.2.** Installed-package acceptance runs on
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
