# Native Agent Provider Resource Router

## Purpose

- Provide one neutral session boundary for observing and changing native
  Codex, Claude, and Antigravity marketplace, plugin, and host-scoped
  user-scope HTTP MCP state.

## Scope

- Applies to `resources/native-agent-provider/**` until a provider-local router
  narrows the scope.
- This resource owns the provider-neutral session contract for probing native
  agent tools, observing marketplaces, plugins, user-scope MCP servers, and the
  provider home's host-MCP ownership ledger
  (`<home>/.habitat-host-mcp-ledger.json` on Claude and Codex, or
  `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on Antigravity, outside
  plugin directories), reading installed plugin files, and invoking native
  mutations.

## Boundaries

- Native provider inventory is installed-state truth. The contract must report
  live marketplaces, plugins, user-scope MCP observations, and ledger-recorded
  managed MCP entries without inferring curated release or channel authority.
- Unmanaged foreign user-scope MCP entries belong to the operator; adapters
  observe and preserve them untouched unless the consuming service explicitly
  requests a narrow `mcp-add` or `mcp-remove` by canonical name.
- Lifecycle policy and desired-set calculation belong to the consuming
  service; this resource exposes capabilities and performs explicit native
  operations only.
- Provider CLI syntax, protocol decoding, user-config location mechanics, and
  home-specific ledger persistence stay in concrete providers and their shared
  platform kernel. Pure deterministic Antigravity bundle projection
  (`antigravity-projection.ts`) lives at this neutral package root so lifecycle
  desired-content verification and concrete Antigravity marketplace staging
  share one pure function (including variable-free headless remote HTTPS MCP
  projection and subagent tool translation) without duplicating projection
  rules.
- Disabled-hook qualification is limited to native installation, preservation
  of the disabled declaration, and retention of packaged support files.

## Behavior

- Use the resource's `listLocalPlugins({ home })` for a local registration
  report. One read covers acquisition, the existing home queue and all native
  calls. It allows 6.5 seconds for observation and reserves the rest of an
  eight-second target for scoped cleanup and projection. Native stdout and
  stderr share 3 MiB across commands. Return at most 1,024 marketplace names,
  4,096 registrations and 256 safe issues, including a notice on truncation.
- Only complete coverage with zero registrations establishes local emptiness.
  Preserve successful scopes, including empty scopes, on partial failure.
  Unavailable means no usable observation. Hosted coverage stays unchecked.
  Keep full inventory for release checks. A local report cannot establish
  loaded session state, verified plugin bytes or permission to write.
- A session probes provider capabilities, reports live marketplace, plugin, and
  user-scope MCP inventory alongside the provider home's host-MCP ownership
  ledger (`<home>/.habitat-host-mcp-ledger.json` on Claude and Codex, or
  `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on Antigravity),
  reads selected installed content, and performs only explicitly requested
  native marketplace, plugin, or user-scope HTTP MCP mutations.

## Concepts

- A **native provider session** binds one ordinary provider command to one
  explicit home. **Inventory** is live installed-state truth; **marketplaces**,
  **plugins**, and **user-scope MCP servers** are provider entities, while
  **managed MCP records** track entries registered by Habitat in that home.

## Flow

- A host acquires a provider session for an explicit home (optionally bounded by
  a caller-owned `disposableRoot`); the concrete provider resolves its ordinary
  command from the process environment. The consumer observes live state, then
  may request supported native marketplace, plugin, or user-scope HTTP MCP
  mutations.

## Interfaces

- Hosts acquire sessions from concrete providers; lifecycle services issue
  neutral observations and mutations through the contract; canonical facts
  and typed failures return across the same boundary.

## Routing

- [Repository router](../../AGENTS.md)
- [Provider-neutral contract](contract.ts)
- [Antigravity deterministic bundle projection](antigravity-projection.ts)
- [Codex provider](providers/codex-effect-platform-node/AGENTS.md)
- [Claude provider](providers/claude-effect-platform-node/AGENTS.md)
- [Antigravity provider](providers/antigravity-effect-platform-node/AGENTS.md)

## Validation

- Run `bunx nx run habitat:lint` and
  `bunx nx run @habitat-ai/resource-native-agent-provider:typecheck`.
- Run `bunx nx run @habitat-ai/resource-native-agent-provider:test` when contract
  behavior changes.
