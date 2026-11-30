# Antigravity Native Agent Provider Router

## Purpose

- Translate the neutral native-agent-provider session into Antigravity's
  installed `agy plugin` command surface and deterministic staged marketplace
  bundles.

## Scope

- Applies to
  `resources/native-agent-provider/providers/antigravity-effect-platform-node/**`.
- This provider realizes the native-agent-provider contract through
  Antigravity's native `agy` commands and `<geminiRoot>/config/marketplaces`
  staging.

## Boundaries

- Treat `agy plugin list --json`, staged marketplace catalogs, and the
  provider-owned `<geminiRoot>/config/.habitat-plugin-ledger.json` (verified
  against canonical whole-tree SHA-256 digests of installed plugin directories,
  ignoring `.in_use` runtime markers) as live provider state; never write
  sidecars or provenance files inside installed plugin directories.
- Consume the shared pure bundle projection (`../../antigravity-projection.ts`)
  at the neutral resource root, and own `agy` command arguments, home/cwd and
  ancestor-`.agents` isolation, `agy plugin validate --strict --json`
  admission, `.habitat-plugin-ledger.json` write-before-install maintenance
  (`ledger.ts`), under-lock unmanaged-slot protection, protocol decoding, and
  serialized native mutations only.
- Report canonical provider observations and typed failures through the parent
  contract. Until native `agy mcp` host convergence lands, `inventory`
  validates optional inventory flags and reports empty `mcpServers` and
  `managedMcpServers` collections while `addMcpServer` and `removeMcpServer`
  fail closed (`InvalidInput`, `commandPhase: "not-started"`).

## Behavior

- The provider resolves the ordinary `agy` command for one explicit home
  (supporting both `<user>/.gemini` live targets and `<disposable>/antigravity`
  disposable homes), stages and strictly validates projected plugin bundles per
  marketplace, decodes live marketplace and plugin inventory, serializes
  requested mutations, and reports the observed native result.

## Concepts

- An **Antigravity home** scopes native state (`<geminiRoot>/config`).
  **Staged marketplaces** hold projected, `agy plugin validate --strict`-clean
  bundles under `<geminiRoot>/config/marketplaces/<identity>`, while installed
  plugins live pure and sidecar-free under `<geminiRoot>/config/plugins/<name>`.

## Flow

- The caller acquires a session for an explicit Antigravity home; the provider
  uses the ordinary `agy` command to observe native inventory, stage and
  validate marketplace bundles, and delegate requested plugin installations,
  enablements, and removals to `agy`.

## Interfaces

- Neutral session operations enter from the parent contract; `agy` argv,
  staged marketplace manifests, and JSON output form the provider boundary;
  canonical observations and typed failures return to callers.

## Routing

- [Resource package router](../../AGENTS.md)
- [Antigravity provider implementation](index.ts)
- [Plugin ownership ledger and whole-tree digests](ledger.ts)
- [Deterministic bundle projection](../../antigravity-projection.ts)
- [Provider-neutral contract](../../contract.ts)

## Validation

- Run
  `bunx nx run habitat:lint`
  and
  `bunx nx run provider-native-agent-provider-antigravity-effect-platform-node:typecheck`.
- Run
  `bunx nx run provider-native-agent-provider-antigravity-effect-platform-node:test`
  when provider behavior changes.
