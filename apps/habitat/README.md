# `@habitat-ai/cli`

Build a TypeScript application with Bun and Nx. The Habitat CLI generates
the projects, shows which rules apply to them and checks changes across
the workspace. Start with `hello` and change its language in one file.

| I want to… | Start here |
| --- | --- |
| Create an app | [Build your first command](#build-your-first-command) with the local CLI. No global install required. |
| Use an existing Bun and Nx workspace | [Adopt the preset](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/adopt-workspace.md#adopt-an-existing-bun-nx-repository) or [keep your tools and add checks](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/require-checks.md#adopt-the-check-while-keeping-your-own-tools). |
| Run `habitat` from any directory | [Install globally](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/install-cli.md#install-globally) with Bun. Workspaces keep their own pinned CLI. |
| Check a change | [Verify the workspace](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/verify-workspace.md#verify-the-workspace-checks) or [diagnose a production import](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/source-placement.md#fix-a-production-import). |
| Update one service blueprint | [Select service version 12 for one owner](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/upgrade-services.md#select-service-version-12-for-one-owner). |
| Update a workspace | [Upgrade the CLI and SDK together](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/upgrade-workspace.md#upgrade-the-cli-and-sdk). |

For command help, use `bunx --no-install habitat --help` in a workspace
with the CLI installed. [External Oclif extensions](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/cli-commands.md#external-oclif-extensions)
use `habitat plugins`. [Curated agent plugins](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/cli-commands.md#curated-agent-plugins)
use `habitat agent plugins`. [Development operations](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/cli-commands.md#development-operations)
use `habitat dev`.

The installed CLI includes its task guides in `dist/guides/`.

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
  --preset=@habitat-ai/cli@0.49.0 --packageManager=bun \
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
  --preset=@habitat-ai/cli@0.49.0 --packageManager=bun \
  --nxCloud=skip --interactive=false --aiAgents=none --skipGitHubPush=true &&
  cd my-workspace && git init
```

**For either route**, run `bun pm untrusted` to locate `@getgrit/cli` if Bun
blocked its install hook. Review the [Grit install hook](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/install-cli.md#run-policy-checks-offline)
before continuing. The local initializer trusts `@getgrit/cli` in this project,
installs the policy executable and activates the Git and Codex hooks.

```sh
bunx --no-install nx generate @habitat-ai/cli:init --no-interactive
```

### Run a first command

If you [adopted Habitat in an existing workspace](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/adopt-workspace.md#adopt-an-existing-bun-nx-repository),
start here after `nx add`. Preview the example, then generate it once. The
generator installs the workspace dependencies with Bun.

```sh
bunx nx generate @habitat-ai/cli:example --dry-run --no-interactive
bunx nx generate @habitat-ai/cli:example --no-interactive
bunx nx run @example/greeting-app:build
bun apps/greeting/dist/src/index.js hello
GREETING_LANGUAGE=ro bun apps/greeting/dist/src/index.js hello
```

Look for `Hello` and then `Bună`. Follow that second greeting through the
generated files.

| Open this file | What to look for |
| --- | --- |
| `plugins/cli/topics/greeting/src/commands/hello.ts` | The command calls `greeting.greet({})` and prints `result.message`. |
| `services/greeting/src/client.ts` | The service requests `words` with `resourceDep(words)`. |
| `resources/words/providers/dictionary/index.ts` | The dictionary implements the `say()` method defined by the `words` contract in `resources/words`. |
| `apps/greeting/runtime/profiles/local.ts` | The profile reads `GREETING_LANGUAGE` and selects a dictionary that returns the chosen word. |

The topic uses `greetingService`, which exposes the full router through
`sealService(definition, { view: router })`. Standalone callers can use
`createClient` with their own dependencies.
Both callers use the same service implementation. If you add a service
operation, [preview which callers gain it](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#preview-a-new-operation-and-its-callers).
The topic can gain a method even when neither the topic nor `client.ts` changes.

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

Only the profile changed. The command still calls `greet`, and the service
still asks the dictionary for a word. [Trace the call and startup](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/understand-habitat.md)
or [ship Greeting with Bun](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/ship-greeting.md#ship-greeting-with-bun).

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
  and SDK together](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/upgrade-workspace.md#upgrade-the-cli-and-sdk) and preview again. Keep one
  oRPC version throughout the project.
- **Missing dictionary** — Check that the profile selects the provider and
  that its `provides` matches the service's `words` contract. Rebuild and
  rerun the greeting.
- **Grit setup failed** — A working command doesn't prove the policy ran.
  [Repair the trusted install](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/install-cli.md#run-policy-checks-offline) and repeat the
  policy check.

### Where to go next

[Give Greeting a second command](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/cli/cli-commands.md#give-greeting-a-second-command) to try another caller of the same service.
The installed CLI includes this example in `dist/guides/cli-commands.md`.

To add just a service, follow the [generated service example](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/author-service.md#customize-a-generated-service).
When adding a provider, [decide who owns cleanup](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/lifecycle.md#decide-who-owns-cleanup).
To expose an operation to an MCP client, [serve a service over MCP](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/sdk/mcp.md#serve-a-service-over-mcp).

[Browse the product guides](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/docs/product/README.md) for more examples and [open the SDK guide](https://github.com/rawr-ai/rawr-hq-template/blob/habitat-cli-v0.49.0/packages/core/sdk/README.md) for the TypeScript APIs.
