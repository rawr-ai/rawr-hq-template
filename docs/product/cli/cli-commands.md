# Choose a Habitat CLI command

Run `habitat --help` with the [global CLI](install-cli.md#install-globally). Inside a
workspace, run `bunx --no-install habitat --help` to use its pinned version.

| Task | Command or guide |
| --- | --- |
| Inspect the projects and rules Habitat found | [`habitat resolve --json`](source-placement.md#check-production-project-locations) |
| Run an individual rule | [`habitat check`](verify-workspace.md#check-one-rule-while-editing) |
| Install an extension that adds commands to Oclif | [`habitat plugins`](#external-oclif-extensions) |
| Expose a service through your app’s CLI | [Add a command to a CLI topic](#add-a-command-to-a-cli-topic) |
| Inspect registrations or sync a release to an agent’s home | [`habitat agent plugins`](#curated-agent-plugins) |
| Inspect a stack or plan a repository change | [`habitat dev`](#development-operations) |

## External Oclif Extensions

Oclif loads external extensions. Habitat uses Bun to manage their installation.

```sh
habitat plugins --help
```

`habitat plugins`, `plugins:inspect`, `plugins:install` (`plugins:add`),
`plugins:link`, `plugins:reset`, `plugins:uninstall` (`plugins:remove`,
`plugins:unlink`), `plugins:update`, and the native `update` hook run through
the exact Bun executable running `habitat`, preserve Oclif's per-user
`dataDir/package.json` (`oclif.schema: 1`), and honor Bun's native
`trustedDependencies` rules without auto-trusting install scripts. When Bun
blocks lifecycle scripts, review them first. If you trust the package, run
`bun pm trust <package>...` inside the reported directory. `plugins:link` auto-installs dependencies via frozen Bun install only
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
[the CLI and SDK upgrade steps](upgrade-workspace.md#upgrade-the-cli-and-sdk), then rebuild and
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
value directly in the app. Read the topic's `habitat.toml` first. Generated
Greeting selects `plugin-cli-topic` version 3. Keep your existing selection
when adding a command. See the SDK examples for
[fixed, shared and configured topics](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/select-providers.md#choose-a-service-configuration-key-in-the-app).

### Give Greeting a second command

In the generated application, open `plugins/cli/topics/greeting`. Its
`habitat.toml` selects `plugin-cli-topic@3`. To give people another way
to call the existing service, make two edits in that topic.

1. Copy `src/commands/hello.ts` to `src/commands/welcome.ts`. Rename the
   export to `welcome` and change `id` to `"welcome"`. Keep the call to
   `clients.greetings.withInvocation({}).greeting.greet({})`.
2. In `src/index.ts`, add `import { welcome } from "./commands/welcome.js";`
   and change the registration to `commands: [hello, welcome]`.

Rebuild and run both commands from the workspace root.

```sh
bunx nx run @example/greeting-app:build
GREETING_LANGUAGE=en bun apps/greeting/dist/src/index.js hello
GREETING_LANGUAGE=ro bun apps/greeting/dist/src/index.js welcome
```

Expect `Hello` and `Bună`. The topic registers two commands. Both use the
same service selected by `useService(greetingService)` in `src/services.ts`.
If you need a new operation, [preview who gains access](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#preview-a-new-operation-and-its-callers)
before you edit the service.

Calling only `greet` does not limit the other operations available to
the topic. To restrict what both commands can call, [select only the
operations the topic needs](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#give-managed-callers-different-operations).

### Group the files without renaming the command

This move works on version 3. Version 2 requires a direct `.ts` file in
`src/commands` and in each group. A `world` folder containing only the
`greetings` subgroup would fail that rule. On version 2, keep the current
layout unless you intend to upgrade.

On version 3, move `src/commands/hello.ts` to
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

Use `habitat agent plugins` to manage curated content for a host such as
Codex. Choose `check`, `list`, `package`, `status`, `sync`, `test` or
`vendors update` and read the command’s `--help` for its inputs. You supply
the content repository, immutable Git identity, provider home or package
output that the operation needs. Oclif loads executable extensions through
[`habitat plugins`](#external-oclif-extensions).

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
step for the repository owner. Installing the CLI does not migrate them.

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
does not change host settings. Run one sync per home at a time. Independent
processes do not share a ledger lock. Antigravity's native `agy` can rewrite
`mcp_config.json` with broader read permissions. Do not store credentials
directly in that file.

## Configure CLI telemetry

Technical telemetry defaults to disabled. `HABITAT_TELEMETRY` accepts explicit
JSON matching the SDK's `OpenTelemetryNodeConfigSchema`, excluding
`processIdentity`, which the app supplies. When enabled, include at least one
of `traces`, `logs` or `metrics`. Each destination needs its own OTLP HTTP
URL, headers and timeout. Supply `metricExportIntervalMilliseconds` exactly
when selecting metrics. It must cover the metric export timeout. For
tracing alone, omit logs, metrics and the interval. The CLI reads this
configuration after native command admission. Help and parser refusals
acquire nothing. Receiver setup and product analytics remain separate.

Review the [SDK export policy](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/observability.md#choose-what-the-node-provider-can-export).
Select literal command span and event names in `exportedNames`. To keep a
method label, include `rpc.method` in `exportedAttributePaths` and list
its declared values in `exportedAttributeValues`. Do not copy arguments or
error messages into these lists. To stop export, unset `HABITAT_TELEMETRY`
before starting a new process.

Hosts that pass an explicit trace parent must supply only
`traceId`, `spanId` and optional `sampled`. If you passed an OpenTelemetry
span context directly, [extract these fields before invoking a command](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/observability.md#pass-a-trace-parent-to-a-native-invocation).

## Development Operations

The four generic operations use native Git and Graphite through the selected
Effect Platform Node resources.

```sh
habitat dev repo sync-upstream
habitat dev stack doctor
habitat dev stack drain
habitat dev worktree cleanup --prefix wt- --trunk main
```

Commands target `--repository <path>` or the invoking directory. Mutators plan
by default. `--apply` executes and `--dry-run` overrides it. Optional repeated
`--scratch-file` inputs check only those files, with warning or explicit
`--scratch-mode block`. Habitat assumes no personal document layout.

Upstream sync fast-forwards the current checkout from its Git-configured upstream
or paired `--remote`/`--branch` override. It creates no integration branch and
does not maintain Graphite ancestry. Cleanup requires an explicit local trunk,
preserves current/pinned/detached/locked/trunk worktrees and defaults to merged
branches only. A failed native removal stops the remaining removals. There is no
force removal or branch deletion.

Stack drain submits the current downstack and requests one native Graphite
merge. `Requested` means the submission was accepted. Verify merge completion separately. After the
operator or workstream verifies actual merge completion, use Graphite's native
`gt sync --force --no-restack --no-interactive` once. The forced sync has native
repository-wide update/cleanup scope. Protect unrelated work before invoking it.
Habitat does not implement a polling, resubmission or automatic cleanup loop.
