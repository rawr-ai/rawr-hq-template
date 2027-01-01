# `@habitat-ai/cli`

Habitat's Oclif CLI and native Nx integration. The package owns the portable
repository preset, Habitat policy projection, and the public `habitat` command.

## Build your first command

Start in an empty directory on macOS or Linux. Put Git, Bun 1.5.0 and Node
26.15.1 on `PATH`. You'll create a local workspace, run `hello` in two
languages and teach it a third. You can do this without a global Habitat
install or a separate server.

### Create a repository

Continue only if you trust the pinned Habitat preset. Both routes skip Nx
Cloud, GitHub push and optional agent setup. Run `pwd` to check the path.

**If the path has no spaces**, let Nx create the workspace and initialize Git.

```sh
bunx --bun create-nx-workspace@24.2.1 my-workspace \
  --preset=@habitat-ai/cli@0.45.1 --packageManager=bun \
  --aiAgents=none --nxCloud=skip --interactive=false \
  --skipGitHubPush=true --trustThirdPartyPreset=true
cd my-workspace
```

**If the path contains spaces**, use this command instead. It installs the
CLI and leaves Git initialization to you. If Nx already reported
`PRESET_FAILED`, [recover the workspace](#if-a-step-fails) before continuing.

```sh
bunx --package @nx/workspace@24.2.1 nx new \
  --nxWorkspaceRoot="$PWD" --name=my-workspace \
  --preset=@habitat-ai/cli@0.45.1 --packageManager=bun \
  --nxCloud=skip --interactive=false --aiAgents=none --skipGitHubPush=true &&
  cd my-workspace && git init
```

**For either route**, run `bun pm untrusted` to locate `@getgrit/cli` if Bun
blocked its install hook. Review the [Grit install hook](#run-policy-checks-offline)
before continuing. The local initializer trusts `@getgrit/cli` in this project,
installs the policy executable and activates the Git and Codex hooks.

```sh
bunx --no-install nx generate @habitat-ai/cli:init --no-interactive
```

### Run a first command

If you [adopted Habitat in an existing workspace](#adopt-an-existing-bun-nx-repository),
start here after `nx add`. Preview the example, then generate it once. The
generator installs the workspace dependencies with Bun.

```sh
bunx nx generate @habitat-ai/cli:example --dry-run --no-interactive
bunx nx generate @habitat-ai/cli:example --no-interactive
bunx nx run @example/greeting-app:build
bun apps/greeting/dist/src/index.js hello
GREETING_LANGUAGE=ro bun apps/greeting/dist/src/index.js hello
```

Look for `Hello` and then `Bună`. The command in `plugins/cli/topics/greeting`
calls the service in `services/greeting`. Open `services/greeting/src/client.ts`.
The topic uses `greetingService`, which grants the full router through
`sealService(definition, { view: router })`. Standalone callers can use
`createClient` with their own dependencies. Both call the same implementation.

Before adding an operation, [preview which files and callers will change](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/README.md#preview-a-new-operation-and-its-callers).
The topic can gain a method even when neither the topic nor `client.ts` changes.

The service's `resourceDep(words)` asks for a dictionary. The contract in `resources/words` defines its `say()` method.
The provider in `resources/words/providers/dictionary` implements that
method. The app profile selects the provider, so you can add a language
without changing the service. You can [ship Greeting](#ship-greeting-with-bun)
or extend it below.

### Add French

In `apps/greeting/runtime/profiles/local.ts`, replace the block from
`const language` through `const provider`. Keep both imports and the
`profile` export, including `providerSelection({ provider })`.

```ts
const language = process.env.GREETING_LANGUAGE ?? "en";
if (language !== "en" && language !== "ro" && language !== "fr") {
  throw new Error(
    `Invalid GREETING_LANGUAGE ${JSON.stringify(language)}. Expected "en", "ro" or "fr".`
  );
}

const greetings = { en: "Hello", ro: "Bună", fr: "Bonjour" };
const provider = dictionary(`words.${language}`, greetings[language]);
```

```sh
bunx nx run @example/greeting-app:build
GREETING_LANGUAGE=fr bun apps/greeting/dist/src/index.js hello
bun run check
```

Expect `Bonjour`, a successful exit and, in a fresh workspace,
`Habitat verified the check graph for 5 reviewed owners.` To test the
language guard, try the same `hello` command with `GREETING_LANGUAGE=zz`.
It must exit with an invalid language error before it prints a greeting.

### If a step fails

- **`PRESET_FAILED` after workspace creation** — Nx 24.2.1 can report
  `Cannot find project` followed by part of a path containing spaces. Keep
  `my-workspace` and skip both creation commands. In that directory, check
  for `nx.json` and use `bun pm ls` to confirm the installed `nx` and
  `@habitat-ai/cli` versions match the [creation commands](#create-a-repository).
  If they match, run `git init` only if this workspace has no Git repository.
  Resume at the Grit review. If you have edited the workspace, preview
  `init` with `--dry-run` and review the changes before applying them.
- **Occupied destination or project name** — Keep your files. If the example
  already exists, rebuild it. Generation refuses conflicts before writing.
- **Dependency mismatch** — Check the reported package in the workspace and
  service manifests, including overrides and resolutions. [Upgrade the CLI
  and SDK together](#upgrade-the-cli-and-sdk) and preview again. Keep one
  oRPC version throughout the project.
- **Missing dictionary** — Check that the profile selects the provider and
  that its `provides` matches the service's `words` contract. Rebuild and
  rerun the greeting.
- **Grit setup failed** — A working command doesn't prove the policy ran.
  [Repair the trusted install](#run-policy-checks-offline) and repeat the
  policy check.

To add just a service, follow the [generated service example](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/README.md#customize-a-generated-service).
When adding a provider, [decide who owns cleanup](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/README.md#decide-who-owns-cleanup).
To expose an operation to an MCP client, [serve a service over MCP](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/README.md#serve-a-service-over-mcp).

## Ship Greeting with Bun

Build once and move the archive to another machine. This recipe uses
Bun 1.5.0 on macOS arm64, with `tar` and `shasum` for delivery. Running
Greeting needs only Bun. Leave Nx, Node, TypeScript and the checkout on
the build machine.

### Package the command

Start from a clean clone of your [Greeting workspace](#run-a-first-command)
with its committed lockfile. Run `bun install --frozen-lockfile` and
`bun run ci` at the workspace root. After both pass, use a fresh directory
outside the workspace for the release. Keep the same shell for the review.

```sh
out=$(mktemp -d "${TMPDIR:-/tmp}/greeting.XXXXXXXX") && (
  set -eu
  cd apps/greeting
  bun build dist/src/index.js dist/cli.js --target=bun --splitting \
    --external=typescript --define=__dirname:import.meta.dir --outdir="$out/dist"
  cp package.json "$out/"
  mkdir "$out/bin"
  printf '%s\n' 'import "../dist/src/index.js";' > "$out/bin/run.js"
  cd "$out"
  COPYFILE_DISABLE=1 tar -cf greeting.tar package.json bin/run.js dist
  tar -tvf greeting.tar
  printf '%s/greeting.tar\n' "$out"
)
```

Keep the [Oclif package layout](https://oclif.io/docs/command_discovery_strategies/#bundling).
The launcher finds the app root two levels above `dist/src/index.js`.
The root `package.json` points both `COMMANDS` and `FINALLY_HOOK` at
`dist/cli.js`. Building both entries together with splitting lets the host
and Oclif load the same command class.

These flags are specific to Greeting. It disables automatic transpilation,
so Oclif's optional TypeScript reader can stay external. The define removes
absolute build paths by making CommonJS directory references relative to
the emitted chunk. Oclif's engine check then reads the app's package
metadata, which has no Node engine range. Check the runtime yourself.
Requalify after changing dependencies or adding file reads or plugins.

### Review the archive before approval

Compare the listing with the intended launcher, root package, two entries
and every shared chunk reported by Bun. Reject missing or extra files,
links and unexpected paths. Extract this archive into a clean directory
with no ancestor `node_modules` and try it from outside the app.

```sh
(
  set -eu
  trial=$(mktemp -d "${TMPDIR:-/tmp}/greeting.XXXXXXXX")
  tar -xf "$out/greeting.tar" -C "$trial"
  cd "$out"
  run_greeting_trial() { bun --no-env-file --no-install "$trial/bin/run.js" hello "$@"; }
  export GREETING_LANGUAGE=en
  run_greeting_trial
  run_greeting_trial --help
  if run_greeting_trial --json; then exit 1; else test "$?" = 2; fi
  DEBUG='oclif:@example/greeting-app:hooks:finally' GREETING_LANGUAGE=ro run_greeting_trial
  shasum -a 256 greeting.tar
)
```

Expect `Hello`, usage, a rejected `--json` flag and then `Bună`. Check the
app's `hooks:finally` trace for a start at the extracted `dist/cli.js` and
one `done`. A greeting and the generic hook log can both survive a missing
app hook. Approve the SHA-256 of this exact archive with the revision,
`bun --version` and `uname -sm`. Send that approval independently of the
archive. Keep the approved bytes unchanged.

### Verify and run on the target

Compare the target's runtime and platform with the approval. In a private
directory containing only the delivered `greeting.tar`, set `APPROVED_SHA256`
from the trusted record. Stop on any mismatch. Leave the current release
in place.

```sh
(
  set -eu
  printf '%s  greeting.tar\n' "${APPROVED_SHA256:?}" | shasum -a 256 -c -
  release=$(mktemp -d "${TMPDIR:-/tmp}/greeting.XXXXXXXX")
  tar -xf greeting.tar -C "$release"
  GREETING_LANGUAGE=en bun --no-env-file --no-install "$release/bin/run.js" hello
)
```

The command prints `Hello` and exits. The application owns supervision,
activation, health checks and recovery.

To keep a local process running while commands come and go, follow
[Upgrade Greeting and restore the last working release](https://github.com/rawr-ai/rawr-hq-template/blob/main/docs/product/standalone-greeting.md).
You’ll verify the delivered files and catch a process that starts normally
but gives the wrong answer.

## Install Globally

This section is the canonical guide to installing and updating the released
CLI. Install and update it with Bun only; the npm registry serves the package.
The CLI supports macOS and Linux. Windows is not supported.

The `habitat` executable is `bin/run.js`, which starts with
`#!/usr/bin/env bun`, so `bun` must resolve on `PATH` wherever `habitat` runs.
The package declares Bun `>=1.5.0` and Node `^26.15.1` in `engines`. Bun runs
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
looks up a newer Habitat CLI release: `--version`, `--help`,
`agent plugins sync` and the rest never make that query.

Repositories that adopt Habitat pin the CLI with Bun and Nx, as described
below, rather than through the global installation. To develop the CLI from a
source checkout, run `bun apps/habitat/src/index.ts ...` from the repository
root; this does not change the global installation.

## Run policy checks offline

Install the local CLI and its dependencies while connected. Grit-backed rules
use the native executable installed by
[`@getgrit/cli@0.1.0-alpha.1743007075`](https://github.com/getgrit/gritql/releases/tag/v0.1.0-alpha.1743007075).
After the preset creates the workspace and Git is initialized, review the
Grit install hook. Run `bunx nx generate @habitat-ai/cli:init --no-interactive`
to add `@getgrit/cli` to `trustedDependencies` and install it. In an existing
workspace, `nx add` runs this initializer.

For [check-only adoption](#adopt-the-check-while-keeping-your-own-tools),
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
Replace the two placeholders with an instance and rule from `habitat resolve --json`.

```sh
./node_modules/.bin/habitat check --instance <instance> --rule <rule> --json
```

Check for `disposition.kind` equal to `evaluated`. A finding means the rule
ran and detected a violation. An unavailable package, missing executable or
mismatched binary returns `SetupFailed`. Habitat checks the installed file size
and SHA-256 before launching it. It does not invoke the downloader or search
`PATH`. Restore the pinned installation while connected and retry. Structure
checks and Nx project discovery do not require the Grit executable.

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

The CLI uses Oclif Core 5.1.18 and plugin-help 7.0.13. The SDK accepts
`@oclif/core` as an optional type peer for topic authors using `^5.1.18`.
Before running a topic in this CLI host, pin `@oclif/core` to
`5.1.18` in the consuming workspace and each participating topic, then run
`bun install` and rebuild. Mixed pins can make Bun load separate SDK instances.
The host then rejects the topic's command source during discovery. The generated
command and its test need no source changes.

If your host uses Elysia and discovery still rejects a generated command
with matching Core and SDK versions, check which TypeScript version Elysia
resolves from the app and the CLI. Different peer versions can make Bun
load the SDK twice. Follow
[the CLI and SDK upgrade steps](#upgrade-the-cli-and-sdk), then rebuild and
run the command in a fresh process.

New standalone extensions use Core 5.1.18 and Node 26.15.1 or a later
Node 26 release. Run `bun install`, `bun run build` and `bun run test` in
the extension directory.

Repeating creation fills missing files only when every existing planned file
matches the current template byte for byte. If an older file or a local edit
differs, the generator names the file and writes nothing. Generate the same
extension in an empty directory with `--destination`, compare the two
directories and apply the changes you want to keep.

## Add a command to a CLI topic

A CLI topic exports a fixed `defineCliTopicPlugin({ capability, services, commands })`
value or a function that takes app options and returns that value. Select the
value directly in the app. In the topic's `habitat.toml`, select
`blueprint = "plugin-cli-topic"` and `blueprintVersion = 3`. The SDK README
covers fixed, shared and configured declarations.

For example, move `src/commands/hello.ts` to
`src/commands/world/greetings/hello.ts`. Update the topic's import and any
relative imports in the command. Keep the command ID and its registration.
Each group can hold files, subgroups or both. Every branch must lead to a
command file. The app still discovers `hello` through the same topic.

Check names before upgrading. Group names and file stems start with a
lowercase letter and use lowercase letters, digits and single hyphens.
Rename `ListItems.ts` to `list-items.ts` and update its imports. Habitat
checks the paths in the Git inventory. The topic author registers each
descriptor and verifies it by running the command.

When changing a reviewed selection, preview the update with
`bunx nx generate @habitat-ai/cli:review-policy --dry-run`. Review the changes,
repeat without `--dry-run` and run `bun run check`.

Each command declares its own JSON support. For native Oclif output, set
`enableJsonFlag: true` and return an object. If a presenter already formats
JSON, declare `json: Flags.boolean()` in the command's `flags` instead.
Without either declaration, standard parsing rejects `--json` before startup.

If parsing fails in native JSON mode, the managed command writes one
`error` object to stdout. Read `error.message` for the diagnostic and
`error.oclif.exit` for the process status. The object also includes
`error.name`. If a parser throws an `Error` with a string code, the response
preserves it as `error.code`. A missing required argument exits with
status 2 before the app starts.

The response omits the command registry and parser context. The diagnostic
can still quote the invalid input. Programmatic callers using `host.run`
receive the original rejection without terminal output.

In the Habitat repository, preview an edit with
`habitat cli command create <topic> <name> --dry-run`. The generator edits one
exported, inferred `const` initialized by a direct SDK call with an explicit
array of command identifiers. The index may use a named SDK import alias
and export types and literal constants. Other value exports could supply a
second topic, so the generator leaves the index untouched. For those cases,
configured topics and downstream applications, write the descriptor under
`src/commands` and add it to the intended topic's `commands` array yourself.
The generator leaves app selection alone.

## Curated Agent Plugins

`habitat agent plugins check|list|package|status|sync|test|vendors update` projects
the platform lifecycle service. Use each command's native `--help` for its
closed request shape. Content repositories, immutable Git identities, provider
homes and package outputs are explicit inputs, not executable plugin discovery.

### Inspect local registrations

Run `list` from any directory. Supply one provider and its canonical absolute
home. Use `codex`, `claude` or `antigravity`. No content checkout, channel,
SSH destination or release selection is needed.

The result describes the selected home. Claude and Codex run in that home.
Antigravity runs in its dedicated `.gemini` directory. A native scope such as
`project` describes a registration. It does not establish which plugins are
enabled in the project where you invoked Habitat.

Codex requires macOS, the system `/usr/bin/sandbox-exec` write guard and an
existing canonical user home. If the guard cannot be established, the command
reports unavailable coverage without running an unguarded Codex query.

```sh
habitat agent plugins list --target "codex=$HOME/.codex"
habitat agent plugins list --target "claude=$HOME/.claude" --json
```

For example, a local result with a disabled registration and a malformed entry
might look like this.

```text
claude · local partial · remote not checked
calendar@daily  disabled  scope user  reported 1.2.3
note: ProtocolFailed
```

The first line gives the provider, local coverage and remote scope. Each
following registration shows its name, marketplace or origin, enabled state,
native scope and reported version. A disabled plugin is still registered.
A plugin from Git or npm can belong to a local marketplace.
[Codex 0.180.0](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/cli/src/plugin_cmd.rs#L555-L556)
reports `installed_version` when present and falls back to `local_version`.
That number alone cannot verify the installed bytes or tell you which
package a running session loaded.

With `--json`, read `operation` (`providers.listLocal`) and `result` even on
exit 1. Version 1 has `schemaVersion: 1`, `scope: "local"`, `remote: "not-checked"`,
`provider`, `coverage`, `marketplaces`, `registrations` and `issues`.

Habitat uses the provider executable on `PATH`. Keep the selected host, client
binary, private profile, observation time and request ID with each result on
the caller side. If two Codex homes share a host and the user switches from
A to B, show only B’s current request. A late or partial response for A must
never replace B’s result.

| Exit | Coverage | What the caller can conclude |
| --- | --- | --- |
| 0 | `complete` | An empty registrations array means no local registrations were found. |
| 1 | `partial` | Keep the rows. Other registrations may be missing, even when the array is empty. |
| 1 | `unavailable` | No usable observation was obtained. Inspect the issues. |
| 2 | Usage error | Correct the arguments before expecting a report. |

Keep separate rows for distinct scopes or duplicate observations. A row has
`name`, `marketplace`, `origin`, `scope`, `version` and `enabled`. A null value
means unknown. Only `false` means disabled. Marketplace names show discovery,
not successful coverage of each source. An issue carries a `code` and optional
identity through nullable `marketplace` and `name` fields. `ConfigurationOnly`
describes a configured choice without a matching observed registration.
`LimitExceeded` means the report may omit entries. The CLI retains whole rows
within 1 MiB, including the final newline.

Codex registrations may include a `codex` object in JSON. Keep these two
observations separate from the native `enabled` state and marketplace origin.

- `codex.preference` is `enabled` or `disabled` only when the selected home
  explicitly sets that choice for the plugin selector. `unset` means the
  settings were stable and no explicit choice was present. A missing,
  interrupted or changed observation gives `null`. Habitat compares the
  relevant marketplace and preference settings, so this check cannot attest
  to every byte of the configuration file.
- `codex.pluginSource` describes the plugin source in the marketplace.
  `local-directory` means Habitat verified that source directory exists.
  `local-missing` means it verified the directory is absent. Other sources
  report `git`, `git-subdir`, `npm` or `null` when unknown. The installed
  cache can be empty even when the marketplace directory exists and Codex
  reports a version.

When Claude Code reports the `synced` scope, `list` sets `origin` to
`claude-account` and `marketplace` to null. [Claude account plugins](https://code.claude.com/docs/en/plugins/install#plugins-from-your-claudeai-account)
appear locally as `<name>@synced`. The scope identifies the source. The
suffix alone cannot establish it. This observation does not check the
account online or authorize a marketplace update.

For Antigravity, `list` keeps `marketplace` null because the native listing
alone cannot verify a marketplace identity. An omitted or null source gives
`origin: "unknown"`. An explicit empty source gives `"unmanaged-local"`.
The full release inventory groups both cases under `"unmanaged-local"` and
uses separate evidence for marketplace identity.

### Compare or change a release

Always run the ordinary `status` or `sync` preflight for release decisions.
Local registration evidence cannot establish convergence or authorize a write.

Current-main consumes `.habitat/agent-plugin-lifecycle/channels/current-main.json`
and the selected commit's `.habitat/release-input.json`. Older `.rawr` paths are
not fallback aliases. Publishing these records in Marketplace is a separate
repository-owner adoption action; installing the CLI does not migrate them.

If a Claude Code home skipped a release, preview the group with
`agent plugins sync --dry-run --json`. Verify the last installed tag against
the user declaration and registration. Preview again with
`--selection-pin <destination-pin> --claude-from-ref <installed-tag>` to
check that specific transition on each Claude host. Use the same flags
for apply and the zero-operation repeat. Each checkout needs the local
tags for up to 16 predecessors. Habitat installs only the selected release.

When a selected Claude plugin changes, sync keeps its user registration.
Preview checks the Git marketplace, installed scope, native update support
and versioned cache destination before the group writes. An exact tree
needs no content change, even when its marketplace tag moves. A missing
plugin can be installed.

Claude can stage the selected files while refreshing the marketplace and
leave the old version active. Sync accepts that directory only if it was
absent before this refresh and its complete contents match the selection.
Sync rechecks the pinned source and user registration, runs the scoped
update, then verifies the active version and files before cleanup.

If the destination was already occupied at preview or apply, including on
retry after an interrupted refresh, or changed files reuse a version, ask the
publisher to issue the intended files under a fresh plugin patch version.
This also applies to rollbacks. Preview the new selection, apply it and
repeat to verify convergence. Leave existing cache files and registrations
intact. Review each `retire-omitted` step separately. Its list shows only
the omissions visible during preview. Sync checks again after a marketplace
change and can remove a newly visible omitted plugin. Removing the last
Claude installation can delete saved options, secrets and persistent data.

The Codex, Claude, and Antigravity targets can configure a plugin's declared
loopback HTTP MCP server in the selected host home. Installing this CLI alone
does not change host settings. Run one sync per home at a time: independent
processes do not share a ledger lock. Antigravity's native `agy` can rewrite
`mcp_config.json` with broader read permissions; do not store credentials
directly in that file.

Technical telemetry defaults to disabled. `HABITAT_TELEMETRY` accepts explicit
JSON matching the SDK's `OpenTelemetryNodeConfigSchema`, excluding
`processIdentity`, which the app supplies. When enabled, include at least one
of `traces`, `logs` or `metrics`. Each destination needs its own OTLP HTTP
URL, headers and timeout. Supply `metricExportIntervalMilliseconds` exactly
when selecting metrics. It must cover the metric export timeout. For
tracing alone, omit logs, metrics and the interval. The CLI reads this
configuration after native command admission. Help and parser refusals
acquire nothing. Receiver setup and product analytics remain separate.

Review the [SDK export policy](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/README.md#choose-what-the-node-provider-can-export).
Select literal command span and event names in `exportedNames`. To keep a
method label, include `rpc.method` in `exportedAttributePaths` and list
its declared values in `exportedAttributeValues`. Do not copy arguments or
error messages into these lists. To stop export, unset `HABITAT_TELEMETRY`
before starting a new process.

Hosts that pass an explicit trace parent must supply only
`traceId`, `spanId` and optional `sampled`. If you passed an OpenTelemetry
span context directly, [extract these fields before invoking a command](https://github.com/rawr-ai/rawr-hq-template/blob/main/packages/core/sdk/README.md#pass-a-trace-parent-to-a-native-invocation).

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

## Adopt An Existing Bun Nx Repository

Start with [the current workspace toolchain](#align-the-workspace-toolchain).
Use [check-only adoption](#adopt-the-check-while-keeping-your-own-tools)
if you already manage your toolchain and hooks. For the full preset, run

```sh
bunx nx add @habitat-ai/cli --no-interactive
```

`nx add` invokes `init`. Existing nonempty hooks and unrelated Nx/Codex
configuration remain consumer-owned. Run `bun run check` after initialization.
Repeating setup keeps the current Nx group aligned. If a tool conflicts,
the generator reports which package to update before writing files.
For an earlier Habitat preset or existing selections, follow
[Review a manual change or adopt the check](#review-a-manual-change-or-adopt-the-check).

Keep `node_modules/`, `dist/`, `.nx/` and `.habitat/cache/` out of Git.
Structure rules check Git-visible files. Unignored installation directories
can appear as unexpected children of a generated service. An ignored
directory can still contain a [second project declaration](#diagnose-a-copied-project).

The preset preserves custom flat configs. [Keep compiler output out of
ESLint](#keep-compiler-output-out-of-eslint) so parallel builds can remove
and recreate output directories. With the full preset, run
`bun run ci --skip-nx-cache` twice so the second run starts with output present.

The preset creates Bun, Nx, TypeScript, Biome and Habitat scheduler
configuration. You still choose product policy and write any `AGENTS.md`
files your project needs. The preset rejects Bun overrides and resolutions
that replace a pinned root tool, including matches through version ranges.
Rules for other parents or disjoint versions can stay in place.

### Check Effects in a generated project

Run `bun run check` or select a single project, for example
`bunx nx run @example/greeting-topic:check`. A generated service and the
greeting packages use their own `tsconfig.json` for both editor diagnostics
and the Nx target `diagnostics:effect`. That project includes `test`. The
build keeps its original source list and output paths. A nested dictionary
provider belongs to the resource's TypeScript project.

If your editor supports a custom TypeScript language server, set its
executable to the absolute path of `node_modules/.bin/effect-tsgo` in this
workspace. Pass these arguments in order.

```text
tsc@7.1.2 --lsp --stdio
```

The preset installs the [Effect compiler](https://effect.website/docs/v4/getting-started/devtools/)
and adds its plugin settings to `tsconfig.base.json`. You choose the active
server. Ordinary TypeScript still builds the packages. In a generated topic,
try the following in a test file.

```ts
import type { TelemetryResource } from "@habitat-ai/sdk/telemetry"

export function read(telemetry: TelemetryResource) {
  telemetry.readDiagnostics()
}
```

With the preset's compiler, both the Effect server and the project check
report `TS377001` on the discarded call. A custom language service may
number `floatingEffect` differently. Compare the rule and source location.
Return the Effect to the caller to clear the diagnostic in both places.
If only one reports it, verify the selected editor command, the nearest
TypeScript project's included files and any local override of `plugins`.

For an existing hand-written project, review its TypeScript inputs first.
If the workspace uses Habitat's Effect defaults, declare the target and
add it to that project's `check` dependencies. For a standard `project.json`,
the following entries under `targets` retain the shared checks with `"..."`.

```json
{
  "check": { "executor": "nx:noop", "dependsOn": ["...", "diagnostics:effect"] },
  "diagnostics:effect": {}
}
```

Keep existing local check dependencies and a separate build config if tests
should stay out of the package. If the workspace already manages Effect or
has a custom Effect check, the preset preserves that choice and reports it.
Review the existing check before adopting another.

### Add a plugin package

The preset includes `plugins/cli/topics/*`, `plugins/web/app/*`,
`plugins/server/{api,internal,mcp,local}/*`,
`plugins/async/{workflows,schedules,consumers}/*`, `plugins/agent/tools/*`
and `plugins/desktop/background/*` as individual Bun workspace patterns.
Declare the package as a `workspace:*` dependency of its app. The package
name must be unique. Existing exclusions still apply.

Bun resolves imports. Habitat checks the blueprint selected in the
package's `habitat.toml`. For a generic plugin with its own `package.json`,
select `blueprint = "plugin"` and `blueprintVersion = 2` explicitly.
Keep a specialized selection such as `plugin-cli-topic` when it applies.

### Align the workspace toolchain

Habitat supports one toolchain before 1.0. Use Bun
1.5.0, Nx 24.2.1 and Node.js 26.15.1 or a later 26.x release.
Select `"packageManager": "bun@1.5.0"` at the root.
If you declare `bun-types`, use `1.5.0` too. Run `bunx nx report` to
check the installed versions. Before generating a new plan, move any
pending `migrations.json` aside.

If Nx needs an upgrade, finish its
[native migration](https://nx.dev/docs/features/automate-updating-dependencies)
before planning the Habitat upgrade. When changing Nx itself, keep the
`npm` executable bundled with Node on `PATH`. Nx uses `npm view` to verify
the target version's provenance even with `NX_USE_LOCAL=true`. Use Bun
for installs.

```sh
bunx nx migrate nx@24.2.1
bun install
```

Review the manifest changes. If Nx wrote `migrations.json`, review it
and run the following command.

```sh
bunx nx migrate --run-migrations=migrations.json --agentic=false
```

Check `bunx nx report` again. Nx and its matching first-party plugins
should all resolve to 24.2.1. If plugins started on different versions,
follow [Nx's version alignment guide](https://nx.dev/docs/kb/keep-nx-versions-in-sync).
Save or remove the completed plan before generating another one.

### Upgrade the CLI and SDK

After [aligning the toolchain](#align-the-workspace-toolchain), use Nx to
upgrade the CLI and SDK as one package group across the workspace.
Test each process's tool list, command help and allowed operations
before rollout. If a process has a restricted inventory, also verify that a
direct call to an excluded operation fails.

Managed CLI commands accept `--json` only when declared. Check each
[command declaration](#add-a-command-to-a-cli-topic) that uses this flag.
Keep explicit flags for custom output. Set `enableJsonFlag: true` for native
Oclif output. Commands that never offered JSON need no change.

Run `bun run check` after upgrading. If it flags caching or missing inputs
on `habitat:lint`, [refresh workspace lint](#refresh-workspace-lint).
The diagnostic includes a preview for workspaces with custom CI.

For a [private application](#declare-private-application-source) with
nested modules, list their exact paths in `members`. A flat command can
keep its existing `required` list. The framework still selects the routes.

A package entry or production import that reaches a local module under
`vendor/` needs a production owner.
If the entry is unused, remove it. Otherwise move the module under a
selected project and update the [entry or import](#check-a-package-entry).
Unreferenced vendor files need no changes.

If a test builds a web handler context by hand, add
`trySetIdleTimeoutSeconds: () => false` beside `resources` to model a host
that declines the request. Habitat supplies the method at runtime. See
[Allow quiet work on one web request](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/packages/core/sdk/README.md#allow-quiet-work-on-one-web-request)
for the supported hosts and cancellation behavior.

To serve a built web app and internal RPC on one port, use the
[shared listener example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/packages/core/sdk/README.md#serve-a-built-web-app-and-internal-rpc-on-one-port).
Existing standalone hosts need no changes.

If you use a [Bun catalog](https://bun.com/docs/pm/catalogs), keep the
dependency references. In a workspace with an array of package patterns,
use `catalog:` with the root `catalog` or `catalog:build` with
`catalogs.build`. Nx updates the selected table. Check both Habitat pins
there. Use matching names even for the default table. Bun accepts
`catalog:default` for a pin in `catalog`, but Nx looks in `catalogs.default`.
Keep each default pin in just one table.

Use [`NX_USE_LOCAL=true`](https://nx.dev/docs/reference/environment-variables)
to plan and apply Habitat migrations with the workspace's installed Nx.
This works without `npm` on `PATH`. On its own, `bunx --no-install` still
lets Nx try to fetch `nx@latest`.

```sh
NX_USE_LOCAL=true bunx nx migrate @habitat-ai/cli@0.45.1
```

Before installing, check the selected SDK's dependencies and optional peers
against the manifests of every participating host, topic and service. When
the plan includes a generated pin migration, leave those pins in place for
that step. Align other SDK pins with the CLI. Keep `@orpc/contract`, `@orpc/server` and any
other direct oRPC pins on `2.0.0-beta.54`, and `typebox` on `1.4.9`. Use `4.2.2` for
`effect` and `@effect/platform-node`. Keep `@effect/opentelemetry` on `4.1.7`
for OpenTelemetry SDK 2. Use `elysia@1.4.34` or `inngest@4.28.0` where the
corresponding optional harness is used. Check overrides and resolutions too.

Generated workspaces and standalone extensions default to TypeScript
`5.9.3`. Existing Oclif hosts using Elysia can keep `5.9.3` or `6.0.3` for
command discovery. Check emitted declarations separately in a consuming
project with `skipLibCheck: false`. If you use Inngest, keep the compiler
that passes that check for your integration.

Keep any temporary TypeScript override for command discovery until you
upgrade the CLI and SDK together to a release whose CLI declares TypeScript
as a required peer. Then remove only that override and keep the workspace
compiler pin. Refresh and verify the Bun lockfile as shown below.

An upgrade can update the root CLI without scheduling a migration for
the generated packages. If all workspaces use exact Habitat registry pins
and should move together, run [Bun's recursive update](https://bun.com/docs/pm/cli/update)
from the workspace root with the version Nx selected. Review the manifest
and lockfile changes before the install below.

```sh
bun update --recursive --exact @habitat-ai/cli@0.45.1 @habitat-ai/sdk@0.45.1 --lockfile-only
```

For an Elysia host, update the peer in the host package with the CLI and
SDK. Keep the same `createElysiaHarness` configuration. Stop the old listener
before reusing its port, including during hot reload. For a rolling change,
start the new process on a different port and verify an application response
before switching traffic. A competing bind on the same address fails with
`EADDRINUSE`.

Existing HTTP apps need no socket settings. To enable
[browser WebSocket calls](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/packages/core/sdk/README.md#call-a-service-over-a-browser-websocket),
ship the selected public plugin and matching Elysia harness together.
Use `webSocket.open` if an application resource lives for one connection.
For a private listener, apply `admitHttp` before ordinary HTTP dispatch
and choose whether to publish the document. Check upgrade credentials
separately. If delivery permission can expire while a reply is encoding,
provide a synchronous `webSocket.canSend` check.
When replacing a peer, check that another connection for the same caller
can still make a call and recover an accepted result.
Verify the actual public origin, cookie admission and an HTTP response
before routing browser traffic. To roll back, withdraw the socket client,
drain the listener and restore the old app, manifest pair and lockfile.

The `0-43-6-nested-boundaries` migration adds the
[boundary directory input](#check-files-in-nested-projects) to the shared
`check:boundaries` default. It preserves additional inputs, your cache
setting and any executor defaults. If you maintain your own defaults or
replace a project's inputs, check the resolved target after applying the plan.

The `0-43-3-affected-policy` migration adds `check:policy` to `ci:affected`
when the root still has the full preset's original scheduler scripts
and excludes them from Nx target inference. It skips customized or
incomplete setups. After applying the plan, check your
[affected target list](#choose-what-to-check-on-pull-requests) to include
rules that inspect files in other projects.

The `0-29-0-generated-pins` migration advances exact 0.28.2 SDK pins in recognized
generated services and greeting packages, including the matching CLI in
the greeting app. The separate `0-43-0-greeting-service` migration upgrades
the generated greeting on `service@5`, `service@8` or `service@9`. It checks
the generated source, package pins and selection before changing the
managed client, service manifest and its reviewed policy entry. It aligns
the four example packages and adds `@orpc/client` where needed. For version
5 it also updates the service context and the CLI topic's service map.

No released generator selected `service@10`. If you selected it yourself
or the migration reports a changed file, keep your edits and
[convert the service manually](#service-policy-upgrades). Align the example
packages, review the policy and rerun the saved plan. The migration skips
the greeting once it selects `service@11`. Review other package
selections, custom ranges, catalogs and overrides yourself. [Adopt verified workspace checks](#review-a-manual-change-or-adopt-the-check)
separately after updating the packages.

```sh
bun install
bun install --frozen-lockfile
```

If Nx generated a nonempty `migrations.json`, review it and apply the
package-owned changes. Otherwise, skip this command.

```sh
NX_USE_LOCAL=true bunx nx migrate --run-migrations=migrations.json --agentic=false
```

Keep `--agentic=false` when applying the plan. Inside an AI agent, Nx 24.2.1
can otherwise start a guided run. If Nx already printed a runbook, follow
its instructions with the supplied `--run-id` to finish that run.

If you saved an unfinished Habitat plan, review the remaining steps and
resume it with the new CLI. This also works when Nx generated no new plan.
Replace `saved-migrations.json` with the name of your saved file.

```sh
NX_USE_LOCAL=true bunx nx migrate --run-migrations=saved-migrations.json --agentic=false
```

If a migration changes dependencies in child packages, run `bun install`
and then `bun install --frozen-lockfile`, even if it also updates a root
script.
Verify every participating package resolves the selected CLI or SDK before building.

If project discovery still looks stale after the frozen install, compare
`bunx nx show projects` with `NX_DAEMON=false bunx nx show projects`.
Project names can match even when the daemon still reports old inputs.
If Habitat says `Restore the required inputs`, compare the named target's
`inputs` before changing policy. For `@example/greeting-service:check:policy`,
look at `targets["check:policy"].inputs` in these two results.

```sh
bunx nx show project @example/greeting-service --json
NX_DAEMON=false bunx nx show project @example/greeting-service --json
```

If only the normal command is stale, run `bunx nx reset --only-daemon` in
that workspace and retry the check. This keeps the task cache. If both
commands show the same missing inputs, follow the reported repair guidance.

Before you rerun the full preset, pin `@types/node` to `26.6.12` in the
root `devDependencies` or in the Bun catalog that supplies that entry.
Align any conflicting `overrides` or `resolutions`, then run `bun install`.
The [checks-only refresh](#review-a-manual-change-or-adopt-the-check)
leaves your workspace’s tool versions alone.

When the new preset changes the Biome pin, [refresh workspace lint](#refresh-workspace-lint)
before you run the checks. Run
`bun run check`, build the participating services and exercise an operation
through the host. Confirm the service and the SDK facade resolve the same
`@orpc/server` and, for Effect handlers, the same extension and Effect runtime.
Commit the participating manifests and `bun.lock` together. To roll back,
restore the previous set and run the frozen install.

**Windows is not supported in 0.45.1.** Installed-package acceptance runs on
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

Habitat's inferred Nx policy targets track the host platform, architecture
and installed Grit executable, even for explicit files. Prefer those targets.
If a custom target wraps `habitat check`, run it uncached unless its inputs
also cover those inputs and the files the rule actually checks.

### Service policy upgrades

New services and the greeting example select `service@11`. The SDK now
builds managed clients from the same completed procedures their callers
can use. Upgrade custom managed services with the SDK. An older blueprint
does not restore the previous SDK constructor.

1. In `src/client.ts`, replace the managed `{ contract, construct }` with
   `{ view: router }` only if the caller should get every operation,
   including future ones. Otherwise list individual procedures inline at
   their original paths in every `sealService` call, including private ones.
   See [Give managed callers different operations](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/packages/core/sdk/README.md#give-managed-callers-different-operations).
   Keep any standalone `createClient` factory.
2. Declare `@orpc/client` at the same exact version as `@orpc/contract`
   for managed services. From versions 1–7, also remove public contract,
   schema and module DTO exports. Keep only the `./client` entry.
   In explicit topic maps, use `ServiceUse<typeof greetingService>` with
   `useService(greetingService)` and remove the old `Contract` import.
3. Set `blueprintVersion = 11` in the service's `habitat.toml`. Run
   `bunx nx generate @habitat-ai/cli:review-policy --dry-run` and
   [review each change](#review-a-manual-change-or-adopt-the-check).
   Rebuild the service and callers, then run `bunx nx run <project>:check`.
   See [Migrate a service and its consumers to version 11](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/packages/core/sdk/README.md#migrate-a-service-and-its-consumers-to-version-11)
   for the caller checks. To roll back, restore the CLI and SDK pins,
   lockfile, source, selections and reviewed policy together.

If `service_v11_client_lineage` flags the whole file, check the direct
factory in `src/client.ts`. Its body must contain only the return statement.
Move setup into a private helper called while constructing the context.
Keep the custom `createClient` options type private.
Rebuild the service and use `Parameters<typeof createClient>[0]` in the
calling package. See “Type the options for a direct caller” in the SDK README.

If the rule flags a host type, check the factory signature.
For a service-owned requirement, import the type from
`./service/model/ports/index.js`, use it directly as a parameter or callback
result and write `export type { Port }` under the same name in `src/client.ts`.
Keep independent protocol types with their owner. Remove DTO re-exports,
barrels and aliases that extract a port from the factory signature. See
“Name a capability the host supplies” in the SDK README.

Versions 7–11 allow stores without SQL migrations. Only SQL files belong
in `db/migrations/`. Versions 8–11 also check direct raw context reads in
router leaves and whole-context spreads in module projections.

From the workspace root, run `habitat resolve --json`, then
`habitat check --owner <project> --json`. Confirm that
`service_v11_client_lineage`, `service_v11_public_face`,
`service_v11_effect_bridge` and `service_v11_context_funnel` were evaluated.
A pass on the older rule does not cover the renamed bridge. Align any
direct native dependencies with the selected SDK; a single physical oRPC
and Effect installation is required. Plain handlers need no bootstrap;
Effect services use only the SDK facade in `src/service/impl.ts`.

### Refresh workspace lint

When moving from the Biome 2.5.15 preset to 2.6.12, choose the path
that matches who maintains your configuration.

**Generated configuration.** Preview the preset again. For an unchanged
2.5.15 foundation it updates the direct tool pin, `biome.json` and
`scripts/habitat/project.json`. The preset retains any extra inputs on
`habitat:lint`, such as an environment variable. If the old
`targets.lint.inputs` array contains comments, the preset stops before
writing. Move those comments just above the `"inputs"` key, leave the
entries in place and repeat the preview. Review the diff before applying it.

```sh
bunx --no-install nx generate @habitat-ai/cli:preset --packageManager=bun --dry-run
bunx --no-install nx generate @habitat-ai/cli:preset --packageManager=bun
bun install --frozen-lockfile
```

**Your configuration.** Keep your own file selection, rules and hooks.
If `biome.jsonc` governs your workspace, keep that file and move any empty
`biome.json` aside before migration. The full preset stops before creating
or filling a `biome.json` that would take precedence over `biome.jsonc`.
For a direct dev dependency, use the following commands. If you use a
catalog or override, update its selection too.

```sh
bun add --dev --exact @biomejs/biome@2.6.12
bunx --no-install biome migrate
```

Review every path in the preview. Even with `--config-path=biome.json`,
Biome can propose changes to nested configurations. If a separate project
such as `archive/` is outside your workspace checks, add `"!!archive"` to
the root [`files.includes`](https://biomejs.dev/reference/configuration/)
and repeat the preview. This excludes the directory from indexing. Keep
active projects in scope. Once the preview covers only the intended files,
apply the migration.

```sh
bunx --no-install biome migrate --write
bunx --no-install biome lint --verbose .
```

Compare the processed paths with your previous run. Biome 2.6 recognizes
more files, including Markdown. Keep your existing coverage when
[adopting the checks](#adopt-the-check-while-keeping-your-own-tools).
The generated configuration disables the new file types with overrides
so `folder.md/real.ts` still runs. Checks-only adoption leaves your
Biome configuration untouched.

**Custom CI.** If the full preset refuses your `ci` script, keep it.
Use the Biome commands above and review the processed files. Then
[adopt the checks only](#adopt-the-check-while-keeping-your-own-tools).
This path expects the 2.6.12 pin and leaves your CI script and Biome
configuration in place.

Run `bun run check` after the upgrade. Nx runs workspace lint once per full
check, even on a warm cache. Running only `nx run habitat:check` can miss
a stale lint target.

## Verify the workspace checks

Check the root `package.json` first. Earlier presets that still run
`nx run-many -t check` directly can pass after losing a required check.
[Adopt the verifier](#review-a-manual-change-or-adopt-the-check) to use
`bun scripts/habitat/check.mjs` instead.

Run `bun run check` from the workspace root. Look for both a successful
exit and `Habitat verified the check graph for N reviewed owners.` The
caller prints the count after Nx finishes successfully, even when Nx hides
successful task logs. Use `bun run check --output-style=static` to see the
individual rule results.

The generated pre-push hook runs the same command. The preset's `bun run ci`
adds builds and tests to that Nx run. Nx can reuse valid results.
Use `bun run check --skip-nx-cache` for a fresh evaluation.

Keep manifests and policy configuration visible to Nx so it can discover your
checks. Run `bun run check` to cover changes that affected selection may skip.

### Diagnose a copied project

If a build stops before compilation after you copy a project, check the
Habitat catalog from the workspace root. This works even when Nx cannot
build the project graph.

```sh
bunx --no-install habitat resolve --json
```

- `Habitat catalog resolution rejected during Nx projection` — Look in
  `issues` for `authority-duplicate-instance` (multiple manifests claim the
  same ID) or `authority-anchor-mismatch` (the directory containing the
  manifest differs from the declared anchor).
  Compare the reported `habitat.toml` paths. Habitat can find a manifest
  in a hidden directory that Git ignores, even when `git status` is clean.
- `The following projects are defined in multiple locations` — Even if
  the catalog resolves, check the paths Nx lists for a copied `project.json`.
  For example, Habitat skips manifests under `generated/`, but Nx can still
  find the copied project there.

Keep an inactive snapshot in an archive or move the unpacked copy outside
the workspace. If both projects are active, give them distinct Nx names
and Habitat instance IDs and put each manifest at its declared root.

Rerun the resolve command. In `catalog.instances`, check that each intended
`id` appears once with the expected `manifestPath`. Retry the original Nx
command.

### Check one rule while editing

If you know the rule, run it directly for a fresh result without starting Nx.

```sh
bunx --no-install habitat check --rule <ruleId> --json
bunx --no-install habitat check --instance <instanceId> --rule <ruleId> --json
```

Use the first form for a compatibility rule and the second for a blueprint
application. To reuse cached results, find the owner's Nx target in
`bunx --no-install nx show project <owner> --json` under `targets`.
For example, after you [declare the documentation tool](#declare-a-repository-tool-or-test),
run its rule alone or check all policies owned by `habitat`.

```sh
bunx --no-install nx run habitat:habitat:rule:document_tools
bunx --no-install nx run habitat:check:policy
```

**Starting from a file?** A rule in another project can cover your file.
Run `bunx --no-install habitat resolve --json` and look for candidates in
both lists using the path relative to the workspace root.

- In `catalog.compatibility.rules`, Grit requires both a matching
  `coveragePatterns` glob and a file or directory in `runner.acquisition.entries`
  that covers the path.
  Run `bunx --no-install nx run <ownerProject>:habitat:rule:<ruleId>`.
- In `catalog.applications`, check the blueprint's Grit files, directories
  and globs in `runner.acquisition.entries`.
  Run `bunx --no-install nx run <ownerProject>:habitat:application:<instanceId>:<ruleId>`.

For Grit, open `runner.pattern.absolutePath` to check for filename exclusions.
For structure rules, inspect the scopes in `runner.structure.absolutePath`
and any `runner.rootBindings` that supply their paths.

Nx inputs can be broader than rule coverage. A rule can report
`disposition.kind` of `evaluated` even when it excluded your file. Read
`status` and `findings`. Nx can replay a cached report. Add
`--skip-nx-cache --output-style=static` to the Nx command for a fresh report.

Focused checks test the current selection. Even `nx run habitat:check`
can pass after an unapproved edit. [Review intentional policy changes](#review-a-manual-change-or-adopt-the-check)
and run `bun run check` to verify the full graph against the reviewed selection,
even if you found no matching rule.

Once Nx schedules a check, an ignore rule cannot hide changes to its declared
local patterns, structure files or baselines. Editing the target of an
allowed symbolic link also invalidates checks that use that file. Independent
rules can reuse their results. When an owner's `check:policy` runs again,
it evaluates the owner's whole selection in one pass.

Grit checks track direct files and the paths and contents selected through
Git. Structure checks track
Git-visible roots and children and their live filesystem kinds. If Grit scans
a directory directly, the rule and its owner run fresh because Grit can read
nested projects that an Nx glob skips.

**Matching filenames in custom Grit rules.** On macOS and Linux, a rule with
`rootPatterns` that selects only files now sees `w/<repository path>` in
`$filename`. The checkout path no longer consumes the argument budget for
each file. Replace absolute prefixes such as `^/` with a pattern that
matches either form, such as `r"^.*/src/service/router[.]ts$"`. Findings use
repository-relative paths.

Habitat passes all selected subjects to Grit together. If a rule selects a
directory directly, the entire invocation keeps absolute paths so Git ignore
rules apply to the same files during the directory walk.

**If Grit skips a file.** Each Grit program must report every file the rule
selects explicitly, even when the rule also selects a directory. Grit still
decides which other files to visit during the walk.

If Grit omits an explicit file, both the rule and its owner fail with
`disposition.reason` set to `InvalidOutput`. This is a coverage error.
Check the path in `disposition.detail`. Restore read access or convert
the file from UTF-16 to UTF-8, then rerun the same check. If the rule now
reports a finding, Grit read the file and found a violation.

If the selection exceeds 256 subjects or 28,672 quoted UTF-16 code units,
the rule reports `SetupFailed` before evaluation. Review the rule’s scope
and use narrower patterns only when they still cover every required file.

The preset starts with an empty `scripts/habitat/required-policy.json`.
The service and greeting generators record the owners they create, each
new package's typecheck and any preset Effect diagnostics they enable.
The resource package checks its nested provider. Commit the file with
the manifests so Habitat can detect deleted owners and tasks.

### Choose what to check on pull requests

**Preset scripts.** Use `bun run ci` to verify the full reviewed graph,
including workspace lint. For faster feedback, `bun run ci:affected`
asks Nx for affected `build`, `check`, `test` and `check:policy` tasks.
For example, a rule owned by A can reject an edit in B even when A's
`check` is unaffected. Requesting `check:policy` directly lets Nx select
the policy task. If a selected check also needs it, Nx schedules it once.

Habitat declares policy paths as [Nx filesets](https://nx.dev/docs/reference/inputs).
For example, a policy covering `packages/*/src/**/*.ts` still checks those
files if a project defines a named input called
`{workspaceRoot}/packages/*/src/**/*.ts`. Other targets can keep using
that name for their own inputs.

If a local structure rule closes a literal directory, Habitat includes
that directory in both the rule and its owner's inputs. For example,
closing `packages/b/test` catches a new `test/notes/draft.md` even when
`pathCoverage` selects only TypeScript. The unexpected child is `notes`.

For an open literal directory, Habitat tracks named children in
`required` and `forbidden`. Without a usable literal name, the scope
adds no input. With one, Habitat tracks the [whole directory](https://nx.dev/docs/reference/inputs#directory-paths)
if `allowEmpty` is true or no literal child is required. A different
child can create or remove that directory. Open `.` always tracks
only the named children.

**Resolve JSON change in 0.43.8.** In `catalog.compatibility.rules`,
`runner.literalInputPaths` replaces `runner.closedDirectoryPaths`. This
optional list includes both directories and child paths. The upgrade
leaves authored coverage and approvals unchanged.

**Check a patterned scope.** With Nx's default task selection, start
from a passing revision. Make one local edit that should fail the rule.
Substitute your owner and rule ID for `tools` and `ops_layout`.

```sh
bunx nx affected -t check:policy,habitat:rule:ops_layout \
  --base=HEAD --explain=stdout
bunx nx run tools:habitat:rule:ops_layout --skip-nx-cache
```

The first command explains selection without running tasks. If it lists
`tools:check:policy` alone, a sibling rule may have selected the owner.
If `tools:habitat:rule:ops_layout` is absent and the forced run reports
the expected finding, the focused task missed the change.

For a committed change, use `--base=HEAD~1 --head=HEAD`. Compare the
whole change when a directory becomes a file. The deletion of a required
child may be what selects the rule. A probe with just the new filename
omits that deletion. For a file that still exists, you can also run
`bunx nx show target inputs tools:habitat:rule:ops_layout --check <path>`.

Cover patterned roots and children explicitly in `pathCoverage`. For
example, include both `packages/*/ops` for the root itself and
`packages/*/ops/**` for descendants. [Review the rule change](#review-a-manual-change-or-adopt-the-check)
and repeat the same edit once the revised rule passes on the original tree.

An affected run can succeed with zero tasks. It cannot tell you that
someone removed a required policy target. Use the full check for that.

By default, [Nx 24 selects tasks by their inputs](https://nx.dev/docs/features/ci-features/affected).
For example, a root TypeScript file outside any project can be an input
to `habitat:lint` alone. The dependency on lint doesn't make `check`
affected, so Nx can skip both tasks. Workspaces with `affected.legacy`
set to `true` in `nx.json` select whole projects instead. Both modes can
skip tracked paths that match `.gitignore` or `.nxignore`.

For affected tasks plus workspace lint, run both preset scripts from
the workspace root.

```sh
bun run ci:affected
bun run lint
```

**Custom CI.** Checks-only adoption leaves `ci:affected` untouched.
If you use `nx affected`, add `check:policy` to the targets you request.
Keep your other checks. To match the preset and include workspace lint,
run both commands from the root.

```sh
bunx --no-install nx affected -t build,check,test,check:policy
bunx --no-install nx run habitat:lint
```

For the full reviewed graph, run `bun scripts/habitat/check.mjs --ci`.

The separate lint step runs even if an affected task already ran lint.
Biome decides which files to read. The generated configuration honors
`.gitignore`. A file listed only in `.nxignore` can still need linting.

### Check production project locations

Run these commands from the repository root with the matching CLI and SDK
installed. The first shows what Habitat discovered. The second also checks
locations. The third evaluates the rules and locations together.

```sh
bunx --no-install habitat resolve --json
bunx --no-install habitat resolve --placement
bunx --no-install habitat check --json
```

With a protocol-2 pack, the last two commands exit nonzero on a misplaced
project. `habitat resolve --placement` prints the path, code and remedy for
each finding. Scripts that need the full catalog and `placementIssues`
array must use `habitat resolve --placement --json`. Plain `habitat resolve`
still prints the catalog as JSON without checking placement.

Both placement reports list up to 100 distinct findings in order by path,
code and message. When more remain, the plain report and `bun run check`
print the omitted count. JSON reports include `placementTruncation.omittedCount`
only in that case. Fix the listed findings and rerun the same command.

The uncached verifier checks placement once during `bun run check`, even
on a warm workspace. A check filtered by owner, instance, rule or runner
evaluates only the requested rules and can pass while placement fails.

For example, if you see `resources/words/providers/dictionary` in the
findings, check both manifests. The resource selects a shipped `resource`
version at `resources/words/habitat.toml`. Its child selects a shipped
`provider` version at `resources/words/providers/dictionary/habitat.toml`.
Restore the corresponding project definitions and run `bun run check`.
If you meant to retire the provider, remove its remaining source and
[review the selection change](#review-a-manual-change-or-adopt-the-check).
A shared file directly under `providers/` stays with the resource.

The installed SDK's `habitat-pack.json` lists the permitted roots for each
kind. For a misplaced project, move the project to a permitted root and
update its anchor. Local tooling can keep its own rules outside production
locations. Services may use `services/<name>` or
`services/<family>/<name>`. Keep a family directory free of a service
selection when it contains separate services.

A JavaScript or TypeScript file at a production location still needs an
owner when nobody imports it. For example, `apps/retired/worker.ts` can
remain after its project files disappear. Restore the app and its
`habitat.toml`, move the module into an existing app that owns the work,
or remove the leftover file. The check covers Git-visible modules in
catalog discovery, including new files before staging. Discovery skips
directories such as `build`, `dist`, `generated` and `vendor`, even if
Git tracks their contents. [Relative references](#fix-a-production-import)
and [package entries](#check-a-package-entry) have their own checks.
A compiled file alone cannot establish its source.

If the source inventory fails, restore Git access and rerun the full check
before relying on its result.

### Add a local rule

Follow the [worked example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/docs/product/extend-policy.md)
to give a tool its own blueprint or add an overlay to a service. Keep the
SDK rules intact. Use `structure.toml` for file layout and Grit for a
relationship visible in the selected source.

Give a new rule two passing examples with different local names.
Change only the relationship in a third example and make sure the rule
rejects it. Run the rule with the [installed CLI](#run-policy-checks-offline)
and confirm that it evaluated the intended file. Check resolved imports
and types with Nx and TypeScript. Use tests for behavior.

### Declare a repository tool or test

For `authority-unowned-source`, first decide what runs the file. Put a
worker in the project that owns it. Keep a project's tests in its own
test directory. Root `src/` is reserved. Moving a worker to `tools/`
or giving it a test filename still leaves it without an owner.

Use a local structure rule for a tool or test shared across the repository.
For example, suppose a documentation preview uses `tools/doc/render.mjs`
and `tools/doc/format.mjs`. In a preset workspace, include the existing
`habitat` project in `.habitat/index.json`. Preserve any other owners.

```json
{ "schemaVersion": 2, "ownerRoots": { "habitat": "scripts/habitat" } }
```

In `.habitat/overlays/repository/rules/document_tools/`, create
`baseline.json` containing `[]` and these two files.

**`structure.toml`**

```toml
schemaVersion = 3

[[scopes]]
name = "preview"
root = "tools/doc"
kind = "directory"
mode = "closed"
sourceRole = "repository"
required = ["render.mjs", "format.mjs"]
```

**`rule.json`**

```json
{
  "schemaVersion": 2,
  "id": "document_tools",
  "title": "Check documentation preview tools",
  "placement": { "niche": "repository", "blueprint": "_self", "category": "structure" },
  "operation": { "kind": "check" },
  "ownerProject": "habitat",
  "lane": "enforced",
  "forbids": "unreviewed preview inputs",
  "why": "The preview runs these two files.",
  "remediate": "Restore the tools or review a change to the scope.",
  "message": "Unexpected preview inputs.",
  "pathCoverage": [{ "kind": "exact-path", "patterns": ["tools/doc/**"] }],
  "supportFiles": { "baseline": ".habitat/overlays/repository/rules/document_tools/baseline.json" },
  "runner": {
    "name": "habitat",
    "mode": "structure",
    "files": { "structure": ".habitat/overlays/repository/rules/document_tools/structure.toml" }
  }
}
```

Run `bunx --no-install habitat check --rule document_tools`, then
[review the selection change](#review-a-manual-change-or-adopt-the-check)
and run `bun run check`. If a required file goes missing, restore it at
its Git-visible path or revise the scope and review it again.

Only literal, required direct files receive a role. For a single file,
use `kind = "file"` with its exact path as `root` and omit `required`.
Globs in `allowed` or `pathCoverage`, imports and local Grit selections
cannot enroll more files. Keep those files out of production imports,
package exports and installed commands.

The preset already accounts for its installed `scripts/habitat/check.mjs`
caller and connected `eslint.config.mjs`. Keep the caller unchanged.
Put a custom wrapper in a separate declared tool.

### Declare private application source

Use this role for source private to a native application outside Habitat’s
reserved locations. For example, the app can select its own routes through
React Router. If a Habitat web plugin controls a route, keep it in that plugin.

[Upgrade the CLI and SDK](#upgrade-the-cli-and-sdk) together. At each app
root, declare a named Nx application in `project.json` and a named package
with `"private": true` in `package.json`. The names may differ. Remove public
entries, package commands and any implicit package index. Keep the host’s
own declarations and build scripts.

Use the [local structure rule above](#declare-a-repository-tool-or-test).
Keep its checker and repository scopes. Append one scope per app to its
version 3 `structure.toml`.

**A command with a flat source directory.** Add
`extensions/command/src/**`, `extensions/command/project.json` and
`extensions/command/package.json` to the rule’s exact-path coverage.
List every direct file in `required`. This directory can contain only
the listed source files.

```toml
[[scopes]]
name = "command_source"
root = "extensions/command/src"
kind = "directory"
mode = "closed"
sourceRole = "private"
required = ["command.ts", "helper.ts"]
```

**A native app with nested modules and assets.** Add `native/guest/src/**`,
`native/guest/project.json` and `native/guest/package.json` to the same
rule’s coverage. Here the route imports a card from a sibling directory
and a stylesheet from `styles/guest.css`.

```toml
[[scopes]]
name = "guest_source"
root = "native/guest/src"
kind = "directory"
mode = "open"
sourceRole = "private"
members = ["routes/guest.$id.tsx", "features/guest/card.tsx", "vite-env.d.ts"]
```

List every Git-visible JavaScript and TypeScript module relative to
`native/guest/src`, including declarations and files nobody imports.
Keep each path under this root and within the same project and package.
`$id`, `[id]` and parentheses are literal in `members`.
Wildcards such as `*` and `?` are invalid. Leave CSS and `AGENTS.md` out of
`members`. To constrain direct children with `required`, `allowed` or
`forbidden`, use a separate scope without `sourceRole`.

**Verify a change.** When you add a helper or route, update the app’s
list and [review the overlay change](#review-a-manual-change-or-adopt-the-check).
Production imports of private modules must come from the same app.
Keep private modules out of checked package entries. Keep tools and tests
out of runtime imports.

1. In `bunx --no-install habitat resolve --json`, find the overlay by
   `ruleId` and `ownerProject` in `catalog.compatibility.rules`.
   `catalog.applications` lists blueprint applications.
2. Run `bunx --no-install habitat resolve --placement --json`. Require exit
   code zero and exactly one top-level `privateSources` row per expected
   app root, such as `native/guest`. Its `name` is the Nx project name and
   its `members` are sorted workspace-relative paths. Fail the selected
   app’s check if its row is missing, even when removing both source and
   scope makes placement pass.
3. In `bunx --no-install habitat check --json`, find the rule’s result in
   the top-level `applications` array. Run `bun run check` to confirm the
   live Nx project and the closest owner of each member.

Use the app’s native checks to verify route selection, assets and build
outputs. Check declaration files with the type checker. They can be absent
from the bundle.

When the host selects the flat command above, compare the union of the
verified build inputs with `members` from the same revision. Keep independent
per-command expectations, byte checks and load tests. An unused declared
helper must fail that comparison.
A host that excludes the command can verify placement without building
it. Use native checks for test and tool callers and for imports that
require installed resolution.

### Check an installed command

Keep the command in the package that installs it. The workspace root can
name an app launcher with `"bin": { "greet": "./apps/greeting/src/index.ts" }`.
The app package can instead register its own `"bin": "./bin/run.js"`.
Use one registration. Habitat reads the package at the repository root
and at selected projects and reserved project locations, including private
packages. With `directories.bin`, every immediate file is a command.

If `placementIssues` reports `authority-package-command`, follow the named
target from that manifest. Put the launcher in the selected app's `bin/`
or `src/` and use its real, Git-visible path. A role file such as `cli.ts`
declares what to start. The launcher starts it. For a repository tool,
remove the installed command and keep the package script or Nx target.

This checks the launcher's first file. A warm `dist/` directory cannot
establish the source of a compiled command. The full check also examines
source references as described below.

### Check a package entry

Keep repository tools in scripts or Nx targets. A private root package can
still make a tool importable with `"exports": { "./docs": "./tools/render.mjs" }`.
Remove that export. If consumers need part of the tool, move the reusable
code to an appropriate production project and expose its public module.

For `authority-package-entry`, follow the field and target in the message.
The closest project must own production code. Its top-level `test/` tree,
`tsdown.config.ts` and `vitest.config.ts` are for repository use. A resource
can export a module from its own separately selected provider. More
specific rules still apply, such as a service's single `./client` entry.

Habitat checks the root package and packages at production locations. It
checks concrete JavaScript and TypeScript source files named in `exports`
(including conditions and fallback arrays) and in string `main`, `module`,
`browser`, `types` and `typings` fields. It inspects declarations even when
the current host skips a condition.

For example, a root `package.json` with
`"exports": { "./proof": "./vendor/marker.mjs" }` makes the file importable
even if no app uses it. Habitat reports `authority-package-entry` for
`exports[./proof]`. Remove the export to leave the file unused, or move
the implementation into a selected production project and point the entry
at its public module. Run `bun run check` again with the existing cache.

Discovery skips `vendor/`. An import or re-export from production can
still trigger `authority-source-reference` for a file in `src/vendor/`.
For example, `export * from "./vendor/marker"` can load `marker.js` even
when TypeScript finds `marker.d.ts`. Move the implementation and its
declaration together. Habitat checks concrete paths even when Git ignores
the file or the path crosses a symbolic link. Export patterns match live
Git-visible files.

Keep export patterns narrow. For example, `"./*": "./*"` can expose the
package's tests. Point the pattern at `"./src/*"` if that whole subtree
is public, or list the individual modules. A `null` entry contributes no
file, but blocking one spelling can still leave the same file reachable
through an encoded name. Habitat checks all source files matched by the
declared target.

For a package built directly with `tsc`, an export can expose a private
source through its compiled path. For example, with `rootDir: "."` and
`outDir: "dist"`, a browser condition that names `./dist/test/proof.js`
can publish `test/proof.ts`. Remove the browser entry or point it to a
production module. You can keep compiling the test.

Habitat uses the explicit local compiler layout to identify the source
address, including a separate `declarationDir`. If several files could emit
the same entry and none is eligible, the message lists the candidates.
An empty or stale `dist/` makes no difference. This mapping applies to
package entries. A direct import of a live file under `vendor/` still
needs an owner. Import the public package entry instead. Run the native
build and check the installed package to verify the actual source, output
and any bundler renames.

### Fix a production import

If `apps/greeting/src/format.ts` imports `../test/example.js`, TypeScript
might resolve it to `apps/greeting/test/example.ts`. Both files belong to
the same app, but production cannot depend on test support.
`authority-source-reference` identifies the caller, the written reference
and the destination. Move the shared implementation into production and
import it from the test. If the caller only runs in tests, move it into
`test/` instead.

The full check reads each selected project's Git-visible production
JavaScript and TypeScript sources, including private helpers. It checks
relative module references that the shipped TypeScript compiler resolves
under Habitat's bundler settings, relative triple-slash paths and any
distinct source file at the exact address written in an import. A query
such as `?worker`, a fragment or a percent-encoded character can still
refer to the same file. If a JavaScript file is absent, check the TypeScript
file Bun loads for that address as well.

For a directory import such as `import "./lib"`, check both destinations.
TypeScript may find a public declaration through `lib/package.json` while
Bun follows `main` into `test/`. Point `main` at production code. If you
remove it, check which file Bun loads instead, including a possible
`lib/index.ts`. An explicit `import type` only needs the declaration.

For a private import such as `#example`, check the nearest `package.json`.
If `types` points to production but `bun` or `default` points to a fixture,
move the implementation into production or keep the import in a test.
Habitat checks local alternatives of the matching `imports` key, including
conditions the current host skips. An explicit `import type` only needs the
compiler's type destination. Unused aliases do not create dependencies.

For a name such as `@example/words`, start at the caller's nearest
`tsconfig.json`. Check `paths` and `baseUrl`, including the relative
configurations it extends. Without a `baseUrl`, a path is relative to the
configuration that declares it. If the first match is a declaration, a
value import may still load a later implementation. Keep both in production.
Restore linked or ignored configurations as ordinary Git-visible files.

Keep Nx dependency checks and typechecking enabled. Placement uses the
workspace's local configurations with Habitat's bundler settings. Import
resolution does not load configuration packages or check custom loaders,
alternate build configurations, external packages or computed paths.
Habitat does not trace imports through a build pipeline.

### Require a local task

In an existing workspace, add `requiredTargets` alongside `owners` in
`scripts/habitat/required-policy.json`. Keep the existing owners. A native
Nx project can require a task even when `owners` is empty.

```json
{
  "schemaVersion": 1,
  "owners": [],
  "requiredTargets": [
    { "project": "manager-tools", "target": "check:effect" }
  ]
}
```

Keep the team's executable `check:effect` target. Add it to the same
project's `check.dependsOn` and preserve other dependencies. The object
form keeps the name local even if a project called `check` also exists.

```json
{
  "check": {
    "executor": "nx:noop",
    "dependsOn": ["...", { "target": "check:effect" }]
  }
}
```

Use `target` for a team-defined task. Habitat verifies that Nx schedules
one finite, executable task from that project's check. Local `nx:noop`
targets can group extensions. Existing direct dependencies stay direct.
Your team owns the command's behavior and cache inputs.

For a project using Habitat's Effect compiler, use
`{ "project": "@example/words", "preset": "diagnostics:effect" }`.
This also verifies the selected configuration, compiler command, working
directory and required inputs. List each task once. Leave optional work
out of the list. Existing projects opt in explicitly.

Selection review and check-only setup preserve your requirements. To
rename a task, change its declaration, dependency and reviewed name
together. Run `bun run check` and the pre-push hook, then update any
[independent approval](#require-inherited-policy-coverage-in-ci) through
its own review. To roll back, restore the matching package pins, lockfile,
project configuration and reviewed file together.

### Review a manual change or adopt the check

Install the matching CLI and SDK first. Follow the [upgrade guide](#upgrade-the-cli-and-sdk)
or [install the pair directly](#adopt-the-check-while-keeping-your-own-tools).
Compare the initial proposal with the projects and local rules you intend
to cover. Repeat this review after changing a selection,
overlay, baseline or selected rule file. If a tracked record disappears,
restore it from Git before reviewing any change.

```sh
bunx --no-install habitat resolve --json
bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run
```

Inspect every addition, removal and changed digest. Compare each owner,
root, selected blueprint, version and rule source with the intended change.
If the selection is right, record it and inspect the diff.

```sh
bunx --no-install nx generate @habitat-ai/cli:review-policy
cat scripts/habitat/required-policy.json
```

### Adopt the check while keeping your own tools

For an existing Bun and Nx workspace, install the matching CLI and SDK
directly with Bun. For example, a new consumer can install the CLI at
the root and the SDK in the packages that import it.

```sh
bun add --dev --exact @habitat-ai/cli@0.45.1
bun add --exact @habitat-ai/sdk@0.45.1
```

If you already use the preset, [upgrade the pair](#upgrade-the-cli-and-sdk)
first. Both paths use the [selection review](#review-a-manual-change-or-adopt-the-check)
above. Keep your reviewed record and protected approval separate from
setup. Repeating setup never approves a changed selection.

1. [Align the workspace toolchain](#align-the-workspace-toolchain). Keep Nx,
   `@nx/eslint`, ESLint and Biome in the root dependencies. For the
   supplied flat config, also install `@nx/eslint-plugin` and
   `@typescript-eslint/parser`. Match the Nx versions.
2. In `package.json`, list the root scripts Nx should expose in
   `nx.includedScripts`. Leave out `check` so Nx cannot invoke its
   own scheduler. Use `[]` if there are none. Move independent work
   from a custom `check` script to its owner's `verify` target. For example,
   rename the original script to `product:check` and let `host:verify` run
   `bun run product:check` from the workspace root. Keep any existing
   verification steps. Calling `bun run check` inside `verify` would start
   the scheduler again.
3. Check every selected project and every project receiving native
   work, even if it has no Habitat selection. Where `check` is missing,
   add `"check": { "executor": "nx:noop" }` inside `targets`. Nx applies
   defaults to existing targets. Retain your required `typecheck` and
   `verify` targets. [Record the tasks that must survive deletion](#require-a-local-task)
   in the reviewed file. If a selection uses Grit, follow the [installation
   instructions](#run-policy-checks-offline) under your own trust policy.
4. Preview the wiring and resolve the reported conflicts. For example,
   move a test exclusion out of `namedInputs.default` into an input
   used only by native tasks that need the exclusion. Check references
   to other named inputs too, including project overrides. If a wildcard
   like `check:*` replaces policy inputs, give `check:policy` its own
   default with `"inputs": ["..."]` in `nx.json` to keep the inferred inputs.
   Keep any additional inputs required by your workspace.

```sh
bunx --no-install nx generate @habitat-ai/cli:init --checks-only --dry-run
bunx --no-install nx generate @habitat-ai/cli:init --checks-only
bun run check
```

The generator installs the caller and tooling project, wires the check
in Nx and upgrades recognized preset scripts. It leaves package installs,
trust settings, compiler configuration and Git hooks to you. If you used
the earlier CI example, remove its `capture` entry under
`targetDefaults["check:policy"]` in `nx.json` and replace the helper and
approval as described below.

Confirm the verified count matches your review. For Grit, check that a
selected rule actually ran. Make a native check fail deliberately,
confirm `bun run check` fails, then repair it. Repeat the preview and
expect no file changes. Chain `bun run check` into your pre-push
hook and confirm a failure stops the push. In custom CI, invoke
`bun scripts/habitat/check.mjs --ci` for builds, checks and tests in
one run. Keep the [protected comparison](#require-inherited-policy-coverage-in-ci)
when CI must detect edits to the reviewed selection itself. Commit the
caller, reviewed record and changed configuration together.

| If the check reports | What to inspect |
| --- | --- |
| Missing owner or changed selection | Restore the named manifest or local rule, or review the intentional change. |
| Missing task or edge | Inspect `bunx --no-install nx show project <owner> --json`. Keep `"..."` in project `check.dependsOn` when extending preset dependencies. |
| Inactive boundary check | Check that the owner runs `eslint .` from its root, including tests. Keep `@nx/enforce-module-boundaries` at error severity on the reported file. In custom flat config, import `requireBoundaryGraph` from `@habitat-ai/cli/nx-check` and include `requireBoundaryGraph()` in the exported array. |
| Source missing from Nx | Check the reported path against [Git and Nx ignores](#restore-a-file-missing-from-nx). A passing sibling can keep the task in the graph. |
| No workspace verification | Restore `scripts/habitat/project.json` and the preset caller. Use native `nx run` for focused work. |

#### Check files in nested projects

The preset runs `eslint .` from each checked project's root. A resource
can therefore lint a file inside a provider that Nx treats as a separate
project. In the [greeting example](#run-a-first-command), check the
resource's inputs directly.

```sh
bunx nx show target inputs @example/words:check:boundaries \
  --check resources/words/providers/dictionary/index.ts
```

To repair a missing input, keep `"..."` and append
`{ "fileset": "{workspaceRoot}/{projectRoot}/**/*" }` to
`targetDefaults["check:boundaries"].inputs` in `nx.json` if absent.
The [workspace prefix](https://nx.dev/docs/reference/inputs#token-behavior-with-nested-projects)
includes nested projects under that directory. Nx also uses this input
for affected selection when caching is off. A nested README can select
the parent even if ESLint ignores the file.

Inspect `bunx nx show project <owner> --json` to see which inputs Nx uses.
A matching [executor default](https://nx.dev/docs/reference/nx-json#target-default-priority)
for `nx:run-commands` takes priority over the named default. If it applies
to ESLint, narrow its filter or add the required inputs to the matching
ESLint entry. If a project replaces the shared inputs, restore inheritance
or preserve the required inputs explicitly.

Run `bun run check`. Keep the native ESLint plugin's
`{ "fileset": "{workspaceRoot}/eslint.config.mjs", "always": true }`.
The flag keeps the config in the cache key when Nx traces file reads.

If `eslint.config.mjs` imports local constraints, add their files to
`targetDefaults["check:boundaries"].inputs` in `nx.json`. For example,
append `"{workspaceRoot}/config/exceptions.mjs"` to the existing array.
Keep the [Nx spread token](https://nx.dev/docs/reference/nx-json#spread-token)
`"..."` and the preset inputs. An undeclared helper can change while Nx
reuses an earlier result. Set `cache: false` on that target default if
the configuration depends on inputs you cannot enumerate. Change a
constraint alone and verify the ordinary check catches the violation.

#### Restore a file missing from Nx

`bun run check` checks that Nx sees each reviewed project's JavaScript
and TypeScript source, including tests, declarations and new files Git
would add. [Nx can omit a file](https://nx.dev/docs/reference/nxignore)
from both the cache key and affected selection while the project still
runs ESLint.

For a dictionary test, inspect both the path and its project.

```sh
file=resources/words/providers/dictionary/test/tmp/keep.ts
git check-ignore -v --no-index -- "$file"
bunx nx show project provider-words-dictionary --json
bunx nx affected -t check:boundaries --files="$file" --explain=stdout
```

If Git prints no match, check `.nxignore` and compare the filename
on disk with `git ls-files`. A case-only rename can leave Git and Nx
using different spellings. Restore the tracked spelling or stage the
rename through a temporary name.

Narrow any matching ignore pattern. Adding `includeIgnored` to a task
input alone cannot restore a missing target.

#### Keep compiler output out of ESLint

Prefer `dist/` for disposable output. The preset reserves every directory
named `dist`, even under `test/`. Keep authored files elsewhere. If your
root `eslint.config.mjs` lists `"**/dist/**"` in the boundary rule's
`ignores`, move that pattern to its own entry in the exported array.

```js
{ ignores: ["**/dist/**"] },
```

Suppose the dictionary compiler writes to `test/tmp/compiler/` beside
`test/tmp/keep.ts`. If the root `.gitignore` contains `tmp`, add these
[patterns](https://git-scm.com/docs/gitignore#_pattern_format) after it.
If you used the earlier example, replace its entire three-line block.
The old `tmp/*` pattern hid every new test beside `keep.ts`.

```gitignore
!/resources/words/providers/dictionary/test/tmp/
/resources/words/providers/dictionary/test/tmp/compiler/
```

Add a [global ignore](https://eslint.org/docs/latest/use/configure/ignore)
to the root `eslint.config.mjs` array. Keep `ignores` alone in this entry.
Leave `requireBoundaryGraph()`, the boundary rule and your other settings
in place. For `out-tsc/`, use its exact output path in both files.

```js
{ ignores: ["resources/words/providers/dictionary/test/tmp/compiler/**"] },
```

With compiler output present, run these commands from the workspace root.

```sh
dir=resources/words/providers/dictionary/test/tmp
git ls-files -- "$dir/compiler/"
bunx nx affected -t check:boundaries --files="$dir/keep.ts" --explain=stdout
bun run check
bun run check --skip-nx-cache
```

Expect `git ls-files` to print nothing. Tracked or force-staged output can
still fail the full check. Look for `check:boundaries` on both
`provider-words-dictionary` and `@example/words`. For a new test, pass
its path alone to `--files` so `keep.ts` cannot mask a missed selection.
With Nx 24.2.1, an exception in a nested `.gitignore` can let the full
check pass while affected selection misses both tasks.

#### Allow optional Grit subjects

A compatibility Grit rule with deliberately optional subjects can use
`"allowNoMatch": ["no_debug"]` on its specific owner in the reviewed file.
This permits only `no-matched-acquisition-roots`. The rule and its report
remain required. Advisory findings are allowed on advisory rules.

## Require inherited policy coverage in CI

For independent approval, protect the workflow, caller, dependency pins
and approved copy of `required-policy.json` outside the candidate's control.
Use the [matching Bun example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.45.1/apps/habitat/test/fixtures/required-policy.mjs)
as `scripts/required-policy.mjs`. [Declare that file as a repository
tool](#declare-a-repository-tool-or-test) and review the selection before
approving it. A closed file scope names just the caller. Protect the
script's contents separately. Run on a clean revision with
`APPROVED_POLICY` pointing to the protected file.

```sh
bun install --frozen-lockfile
bun scripts/required-policy.mjs "$APPROVED_POLICY"
```

The example compares the two records, runs the same CI check without
cached results and confirms the revision stayed clean. Review package
pins separately. An unchanged selection can survive a package upgrade.
A focused command, a graph preview or a successful direct `habitat check`
covers less than the full workspace check. None can prove that undeclared
code has the right owner or defend against a compromised runner.
