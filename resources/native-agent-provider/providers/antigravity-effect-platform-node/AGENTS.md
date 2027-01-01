# Antigravity Native Agent Provider Router

## Purpose

- Translate the neutral native-agent-provider session into Antigravity's
  installed `agy plugin` and `agy mcp` command surfaces and deterministic staged
  marketplace bundles.

## Scope

- Applies to
  `resources/native-agent-provider/providers/antigravity-effect-platform-node/**`.
- This provider realizes the native-agent-provider contract through
  Antigravity's native `agy` commands, `<geminiRoot>/config/marketplaces`
  staging, and `<geminiRoot>/config/mcp_config.json` user-scope MCP inspection.

## Boundaries

- Treat `agy plugin list --json`, staged marketplace catalogs,
  `<geminiRoot>/config/.habitat-plugin-ledger.json` (verified against canonical
  whole-tree SHA-256 digests of installed plugin directories, ignoring `.in_use`
  runtime markers), `<geminiRoot>/config/mcp_config.json`, and
  `<geminiRoot>/config/.habitat-host-mcp-ledger.json` as live provider state;
  never write sidecars or provenance files inside installed plugin directories or
  outside `<geminiRoot>/config/`.
- Consume the shared pure bundle projection (`../../antigravity-projection.ts`)
  at the neutral resource root, and own `agy` command arguments, home/cwd and
  ancestor-`.agents` isolation, `agy plugin validate --strict --json`
  admission, `.habitat-plugin-ledger.json` write-before-install maintenance and
  non-blocking crash-temp sweeping (removing dead-PID `.tmp-*` files, non-PID
  `.tmp-*` files older than 10 minutes, and empty `.tmp-*` directories while
  preserving live-PID in-flight `.tmp-*` / `.staging-*` entries and non-empty
  `.tmp-*` directories and skipping symlinks, `ledger.ts`), `.habitat-host-mcp-ledger.json`
  write-ahead/rollback ownership and `agy mcp add` upsert-hazard protection
  (`mcp.ts`), under-lock unmanaged-slot protection, protocol decoding, and
  serialized native mutations only.
- Report canonical provider observations and typed failures through the parent
  contract, skipping `<geminiRoot>/config/mcp_config.json` reads during
  `inventory` unless `observeMcpServers` or relevant `managedMcpServers` apply.

## Behavior

- For `listLocalPlugins`, use only `agy plugin list --json` under the existing
  home and working directory isolation. Return `Uninitialized` for a missing
  Gemini directory without creating it. Report native origins and leave
  marketplace identity null. A missing or null source remains unknown in this
  report. Only an explicit empty source indicates an unmanaged local origin.
  Full inventory retains its existing unmanaged fallback and ownership checks.
  This read skips staging, ledger attribution, installed tree hashing and MCP
  inspection.
- The provider resolves the ordinary `agy` command for one explicit home
  (supporting both `<user>/.gemini` live targets and `<disposable>/antigravity`
  disposable homes), stages and strictly validates projected plugin bundles per
  marketplace, decodes live marketplace, plugin, and user-scope MCP inventory,
  sweeps crash-temp ledger artifacts on serialized mutations, executes bounded
  native plugin and `agy mcp` mutations, and reports the observed native result.

## Concepts

- An **Antigravity home** scopes native state (`<geminiRoot>/config`).
  **Staged marketplaces** hold projected, `agy plugin validate --strict`-clean
  bundles under `<geminiRoot>/config/marketplaces/<identity>`, **host MCP
  entries** live in `<geminiRoot>/config/mcp_config.json` paired with
  `<geminiRoot>/config/.habitat-host-mcp-ledger.json`, while installed plugins
  live pure and sidecar-free under `<geminiRoot>/config/plugins/<name>`.

## Flow

- The caller acquires a session for an explicit Antigravity home; the provider
  uses the ordinary `agy` command to observe native inventory, stage and
  validate marketplace bundles, and delegate requested plugin installations,
  enablements, removals, and host-scoped HTTP MCP additions/removals to `agy`.

## Interfaces

- Neutral session operations enter from the parent contract; `agy` argv,
  staged marketplace manifests, `mcp_config.json`, and JSON output form the
  provider boundary; canonical observations and typed failures return to callers.

## Routing

- [Resource package router](../../AGENTS.md)
- [Antigravity provider implementation](index.ts)
- [Plugin ownership ledger and whole-tree digests](ledger.ts)
- [Host MCP adapter](mcp.ts)
- [Deterministic bundle projection](../../antigravity-projection.ts)
- [Provider-neutral contract](../../contract.ts)

## Validation

- Run
  `bunx nx run habitat:lint`
  and
  `bunx nx run provider-native-agent-provider-antigravity-effect-platform-node:typecheck`.
- Run
  `bunx nx run provider-native-agent-provider-antigravity-effect-platform-node:test`
  when provider behavior changes. This cached suite uses fixtures even
  when `agy` is installed. A passing `test`, `verify` or `check` gives no
  evidence that the installed binary ran.

### Check an installed Antigravity CLI

From the workspace root, supply the absolute path to the executable you
want to check. Run this again after installing or replacing `agy`.

```sh
HABITAT_ACCEPTANCE_AGY_BIN="/absolute/path/to/agy" \
  bunx nx run provider-native-agent-provider-antigravity-effect-platform-node:acceptance:agy
```

This uncached target runs both cases in disposable homes. Confirm that
the plugin lifecycle and host-scoped HTTP MCP cases both passed with
zero skips. A missing or unusable executable fails the run. The target
ignores test filters so both cases run together.

The installed Habitat CLI’s MCP check can use a test double. Even with
a real binary, that check alone does not cover the plugin lifecycle.
