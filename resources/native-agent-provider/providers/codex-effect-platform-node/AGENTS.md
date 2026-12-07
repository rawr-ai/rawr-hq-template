# Codex Native Agent Provider Router

## Purpose

- Translate the neutral native-agent-provider session into Codex's installed
  plugin and user-scope HTTP MCP command surface.

## Scope

- Applies to
  `resources/native-agent-provider/providers/codex-effect-platform-node/**`.
- This provider realizes the native-agent-provider contract through Codex's
  native plugin and user-scope MCP mutation commands (`codex mcp add`,
  `codex mcp remove`) plus offline TOML inspection of `<CODEX_HOME>/config.toml`
  `[mcp_servers]` in `CODEX_HOME`.

## Boundaries

- Treat Codex inventory as live provider state; do not synthesize desired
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
- Read `<CODEX_HOME>/config.toml` offline (never invoking `codex mcp list` live
  HTTP/OAuth discovery probes, re-reading once if a present `config.toml` is
  transiently `0` bytes, and failing closed as `Aliased` on symlinked
  `config.toml`) only when MCP observation is requested or relevant entries
  exist in `<home>/.habitat-host-mcp-ledger.json`, normalizing malformed or
  oversized foreign `mcp_servers` entries permissively and surfacing any ledger
  rollback write failure alongside the originating `mcp-add` failure.
- Observe the selected marketplace's configured Git ref from the same home's
  `config.toml` when its name and source agree with the native marketplace list.
  Read a single registered marketplace when resolving files for its named plugins.
  Fall back to the full listing if a refresh has left the registration absent. Keep
  full installed inventory for collision assessment, including hosted plugins.
- Own Codex command arguments, protocol decoding, adapter-declared
  capabilities, version observation, and serialized native mutations only.
- Report canonical provider observations and typed failures through the parent
  contract.

## Behavior

- The provider resolves the ordinary `codex` command for one explicit home,
  decodes live marketplace, plugin, ledger, and user-scope MCP state,
  serializes requested marketplace, plugin, and user-scope HTTP MCP mutations,
  and returns the native observation.

## Concepts

- A **Codex home** (`CODEX_HOME`) scopes installed plugin state, user-scope MCP
  configuration, and `<home>/.habitat-host-mcp-ledger.json`. A **protocol
  decoder** converts native command output to canonical facts; a **mutation
  queue** preserves native operation ordering.

## Flow

- The caller acquires a session for an explicit Codex home; the provider uses
  the ordinary process command and kernel ledger helpers to observe native
  inventory and delegate requested marketplace, plugin, or user-scope HTTP MCP
  changes to Codex.

## Interfaces

- Parent-session operations are the provider input; Codex commands and
  protocol output are the native interface; normalized observations and typed
  failures are the contract output.

## Routing

- [Resource package router](../../AGENTS.md)
- [Codex provider implementation](index.ts)
- [Provider-neutral contract](../../contract.ts)

## Validation

- Run
  `bunx nx run habitat:lint`
  and
  `bunx nx run provider-native-agent-provider-codex-effect-platform-node:typecheck`.
- Run
  `bunx nx run provider-native-agent-provider-codex-effect-platform-node:test`
  when provider behavior changes.
