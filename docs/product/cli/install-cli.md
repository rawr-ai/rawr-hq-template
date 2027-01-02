# Install Globally

Install the CLI globally if you want to run `habitat` from any directory.
Use Bun to install and update it from the npm registry on macOS or Linux.
Windows is unsupported.

To [create a workspace](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.46.0/apps/habitat/README.md#build-your-first-command) or [adopt Habitat](adopt-workspace.md#adopt-an-existing-bun-nx-repository),
use the project’s pinned CLI. If a local check reports a missing Grit
executable, [repair the workspace install](#run-policy-checks-offline).

The `habitat` executable is `bin/run.js`, which starts with
`#!/usr/bin/env bun`, so `bun` must resolve on `PATH` wherever `habitat` runs.
The package declares Bun `>=1.5.0` and Node `^26.15.1` in `engines`. Bun runs
the CLI. The Nx toolchain needs `node` on `PATH`
when you install or update because Bun runs the postinstall script of the
`nx` dependency with Node.

1. Install or update the latest stable global CLI release. `--no-cache`
   refreshes package metadata even if Bun has a cached manifest.

   ```sh
   bun add --global @habitat-ai/cli@latest --no-cache
   ```

2. Find Bun's global bin directory, which holds the `habitat` link.

   ```sh
   bun pm bin -g
   ```

3. Put that directory, and the directory that holds `bun`, on `PATH` in a
   startup file that every shell reads. For zsh, use `~/.zshenv`. Commands run
   as `ssh host habitat ...` start a non-interactive shell that does not read
   `~/.zprofile` or `~/.zshrc`. For bash, use `~/.bash_profile` and the top of
   `~/.bashrc`, before any line that returns early for non-interactive shells.
   Replace each placeholder with the directory itself.

   ```sh
   export PATH="<bun pm bin -g output>:<directory of bun>:$PATH"
   ```

4. From a new terminal, confirm both executables resolve.

   ```sh
   command -v bun habitat
   habitat --version
   ```

   If you run Habitat on a remote machine, verify a non-interactive SSH session
   as well.

   ```sh
   ssh <host> 'command -v bun habitat && habitat --version'
   ```

Check for a newer stable release with `habitat version check`.

```sh
habitat version check
```

The check reads the `latest` dist-tag from the registry that Bun is configured to use,
and changes nothing. When a newer stable release exists, it prints the
installed and latest versions along with the global CLI update command
`bun add --global @habitat-ai/cli@latest --no-cache`. It exits with status 1
only when the registry cannot be read or when the installed or registry version
data is unusable. Add `--json` for machine-readable output. No other command
looks up a newer Habitat CLI release. This includes `--version`, `--help`
and `agent plugins sync`.

For CLI development in the Habitat source checkout, run
`bun apps/habitat/src/index.ts ...` from the repository root. This leaves
the global installation unchanged.

## Run policy checks offline

Install the local CLI and its dependencies while connected. Grit-backed rules
use the native executable installed by
[`@getgrit/cli@0.1.0-alpha.1743007075`](https://github.com/getgrit/gritql/releases/tag/v0.1.0-alpha.1743007075).
After the preset creates the workspace and Git is initialized, review the
Grit install hook. Run `bunx nx generate @habitat-ai/cli:init --no-interactive`
to add `@getgrit/cli` to `trustedDependencies` and install it. In an existing
workspace, `nx add` runs this initializer.

For [check-only adoption](require-checks.md#adopt-the-check-while-keeping-your-own-tools),
skip full initialization. If a selected rule uses Grit, review the hook
and inspect `bun pm untrusted`. If your policy permits the blocked hook,
use [Bun's trust command](https://bun.com/docs/pm/cli/pm) to run
`bun pm trust @getgrit/cli`. Keep existing trust entries.
[An explicit trust list replaces Bun's defaults](https://github.com/oven-sh/bun/blob/bun-v1.5.0/docs/pm/lifecycle.mdx).
When adding the first list, review which other packages need hooks and include
only those you trust. Commit `package.json` and `bun.lock`.

In a clean checkout on the target OS and architecture, run
`bun install --frozen-lockfile` with install scripts enabled.

If the install succeeds but the binary is missing, check whether Bun skipped
install scripts even for trusted packages.

- Check the command for `--ignore-scripts` and the environment for
  `NPM_CONFIG_IGNORE_SCRIPTS=true` or `npm_config_ignore_scripts=true`.
- Inspect [`install.ignoreScripts`](https://bun.com/docs/runtime/bunfig#install-ignorescripts)
  in project and user Bun settings and [`ignore-scripts`](https://bun.com/docs/pm/npmrc#ignore-scripts-skip-lifecycle-scripts)
  in the project and user `.npmrc` files.

`bun pm untrusted` alone cannot tell you whether the hook ran.
A [frozen retry](https://bun.com/docs/pm/lifecycle) can skip a package
already present in `node_modules`.

If you intend to allow scripts for this install, review the root hooks and
all trusted packages first. For a one-time repair of the generated workspace,
copy its `bunfig.toml` outside the checkout and set `ignoreScripts = false`
in the copy's existing `[install]` section. Use that copy for one connected
install, then discard it. Choose one of the following commands.

```sh
# In a fresh checkout
bun install --frozen-lockfile --config=/path/to/reviewed-bunfig.toml

# To repair an incomplete tree in place, reinstall the entire dependency graph
bun install --frozen-lockfile --force --config=/path/to/reviewed-bunfig.toml
```

For a project that explicitly permits these scripts on every install,
review the same setting in the project's `bunfig.toml`. This can override
the user's default for that project. If the command or its environment
disables scripts, Bun still skips the hook. Check both before retrying.

Before disconnecting, run a Grit rule that selects at least one tracked file.
Replace the two placeholders with an instance and rule from `bunx --no-install habitat resolve --json`.

```sh
./node_modules/.bin/habitat check --instance <instance> --rule <rule> --json
```

Check for `disposition.kind` equal to `evaluated`. A finding means the rule
ran and detected a violation. An unavailable package, missing executable or
mismatched binary returns `SetupFailed`. Habitat checks the installed file size
and SHA-256 before launching it. It does not invoke the downloader or search
`PATH`. Restore the pinned installation while connected and retry. Structure
checks and Nx project discovery do not require the Grit executable.

On macOS, a restricted runner can start Grit and still return
`ExecutionFailed`. Check `disposition.detail`. If it reports exit 101 in
`dynamic_store.rs`, Grit stopped before it could evaluate the rule. Run the
same check with the same source and lockfile on an authorized host or in CI.
Confirm that each expected rule reports `evaluated`. An empty findings list
alone tells you nothing about a failed check.

Before reusing a Grit result, Nx checks the installed executable for the
current platform and architecture. A missing, changed or non-executable file
forces a fresh check, even with a warm cache. Restore the pinned executable
and rerun the same command. Clearing the Nx cache is unnecessary.

Nx graph previews list policy targets without reading policy subjects. Before
running tasks, the Habitat Nx plugin reads the inferred policy inputs in one
batch. Each focused rule and owner keeps its own cache key. A Git membership
change can invalidate a check even when a file's bytes stay the same. If an
input cannot be observed, the affected check runs fresh. For an explicit
`nx run` with no dependencies, the plugin reads only that target's inputs.
Nx does not pass the task graph to the hook, so other commands can incur a
single workspace read even if no policy runs. The plugin reserves `HABITAT/`, `HABITAT_NX_BATCH_*`
and `HABITAT_NX_INVOCATION` for these inputs.

After editing a Bun patch, run `bun install --frozen-lockfile` before
checking. Habitat observes the declared patch bytes and the installed rules
that each check uses. Scheduled checks include patches and `bunfig.toml` even
when Git ignores them. Nx can skip ignored files when selecting affected
tasks. Run `bun run check` for those changes.

With Bun's isolated linker, registry packages and Nx's default dependency
selection, changing an edge between workspaces can leave an unrelated
policy result reusable. A rule that reads the changed manifest or the full
lockfile still runs. Habitat keeps the whole lockfile when affected selection
needs it and runs checks fresh if the evaluator can load local code that
the lockfile cannot identify.

Policy checks run fresh if the plugin sees a different set of inputs from
the scheduled graph or detects a Git directory, index or config file
override. They also run fresh if any enabled task sync generator in the
workspace can apply edits after observation. This conservative rule applies
even when the command skips sync. Other targets keep their own cache keys.

For staged checks, run from a clean export of the exact staged bytes with
`GIT_WORK_TREE` pointing to that export, `GIT_DIR` pointing to the repository's
absolute Git directory and `GIT_INDEX_FILE` pointing to a private index for the
same tree. Keep generated or untracked files outside the export. Changing only
the index still leaves the working files visible. A directory without Git
inventory cannot establish which files were evaluated.
