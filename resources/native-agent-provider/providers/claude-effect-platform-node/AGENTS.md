# Claude Native Agent Provider Router

## Purpose

- Translate the neutral native-agent-provider session into Claude's installed
  plugin and user-scope HTTP MCP command surface.

## Scope

- Applies to
  `resources/native-agent-provider/providers/claude-effect-platform-node/**`.
- This provider realizes the native-agent-provider contract through Claude's
  native plugin and user-scope MCP commands plus offline inspection of Claude's
  user-scope `.claude.json` configuration.

## Boundaries

- Treat Claude inventory as live provider state; do not synthesize desired
  lifecycle state or persist a competing release record. Maintain only
  `<home>/.habitat-host-mcp-ledger.json` outside plugin directories to record
  Habitat-added user-scope HTTP MCP entries (rolling back write-ahead ledger
  updates if native `mcp add` fails without creating the live entry, and
  verifying `live.transport === "http"` and `live.url === ledgerEntry.url`
  before removing any present entry), writing exclusive sibling
  `<home>/.habitat-host-mcp-ledger.json.tmp-<pid>-<time>-<uuid>` files and
  sweeping dead-PID `.tmp-*` files, non-PID `.tmp-*` files older than 10
  minutes, and empty `.tmp-*` / legacy 6-char `mkdtemp` directories
  non-blockingly at serialized MCP mutation start (preserving live-PID temp
  files, fresh non-PID temp files, non-empty directories, and unmanaged foreign
  MCP entries while skipping symlinks).
- Resolve Claude's user-scope config split deterministically: strictly when
  canonical `home` equals `realPath(<hostUserHome>/.claude)` (supporting
  symlinked `~/.claude -> T` dotfile layouts) and `CLAUDE_CONFIG_DIR` does not
  explicitly resolve to `home`, primary user-scope MCP config lives at
  `<hostUserHome>/.claude.json` and `claude` runs with `HOME=<hostUserHome>` and
  `CLAUDE_CONFIG_DIR` unset; during plugin-file reads in this split mode, only
  the leading `<hostUserHome>/.claude` prefix of `installPath` is rewritten to
  canonical `home`, only while `<hostUserHome>/.claude` still resolves via
  `realPath` to `home` at read time, while every other symlinked root or
  interior symlink fails closed as `Aliased`. For all other homes (including
  named `.claude` profiles, explicit `CLAUDE_CONFIG_DIR`, and disposable test
  homes), `claude` runs with `CLAUDE_CONFIG_DIR=<home>` and inherited `HOME`,
  and primary user-scope MCP config lives at `<home>/.claude.json`.
- Dynamically honor Claude's legacy `<home>/.config.json` precedence on every
  MCP config read and guard: when `<home>/.config.json` exists and is non-empty
  (`size > 0`), inspect `<home>/.config.json` instead of `.claude.json` (falling
  back to primary `.claude.json` when `.config.json` is absent or `0` bytes).
  Fail closed with `InvalidInput` whenever MCP observation or mutation runs with
  untrimmed non-empty `CLAUDE_CODE_CUSTOM_OAUTH_URL` in the environment (leaving
  `USE_LOCAL_OAUTH` / `USE_STAGING_OAUTH` and plugin-only operations that skip
  MCP observation unaffected).
- Read `.config.json` / `.claude.json` offline (never invoking `claude mcp list`
  live network probes, and failing closed as `Aliased` on symlinked
  `.config.json` or `.claude.json`) only when MCP observation is requested or
  relevant entries exist in `<home>/.habitat-host-mcp-ledger.json`, normalizing
  malformed or oversized foreign `mcpServers` entries permissively so unrelated
  plugin work never fails on foreign config state, and surfacing any ledger
  rollback write failure alongside the originating `mcp-add` failure.
- Own Claude command arguments, protocol decoding, adapter-declared
  capabilities, version observation, and serialized native mutations only.
- Report canonical provider observations and typed failures through the parent
  contract.

## Behavior

- For `listLocalPlugins`, use only `claude plugin list --json` with the existing
  user-home rules. Keep each reported registration and its native scope.
  Preserve explicit false and unknown metadata. Report duplicate selectors
  while retaining both rows. The full inventory uniqueness check still applies
  to release operations.
- The provider resolves the ordinary `claude` command for one explicit home,
  decodes its marketplace, plugin, ledger, and conditional user-scope MCP
  inventory, serializes requested marketplace, plugin, and user-scope HTTP MCP
  mutations, and reports the observed native result.

## Concepts

- A **Claude home** scopes native plugin state and
  `<home>/.habitat-host-mcp-ledger.json`, while **Claude user config**
  (`<HOME>/.claude.json` or `<CLAUDE_CONFIG_DIR>/.claude.json`) holds user-scope
  `mcpServers`. **Adapter capabilities** name the native operations this
  provider implements; a **serialized mutation** prevents overlapping native
  changes.

## Flow

- The caller acquires a session for an explicit Claude home; the provider uses
  the ordinary process command and kernel-bounded file readers to observe native
  inventory and delegate requested marketplace, plugin, or user-scope HTTP MCP
  changes to Claude.

## Interfaces

- Neutral session operations enter from the parent contract; Claude argv and
  protocol output form the provider boundary; canonical observations and typed
  failures return to callers.

## Routing

- [Resource package router](../../AGENTS.md)
- [Claude provider implementation](index.ts)
- [Provider-neutral contract](../../contract.ts)

## Validation

- Run
  `bunx nx run habitat:lint`
  and
  `bunx nx run provider-native-agent-provider-claude-effect-platform-node:typecheck`.
- Run
  `bunx nx run provider-native-agent-provider-claude-effect-platform-node:test`
  when provider behavior changes.
