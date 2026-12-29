# Native Provider Convergence Module Router

## Purpose

- Compare reviewed selected content with live native provider state and
  perform bounded convergence when an explicit operation admits mutation.

## Scope

- Applies to provider listLocal, test, status, and sync capabilities in this module
  directory.

## Boundaries

- Marketplace's reviewed record owns desired membership, exact Git objects own the
  selected bytes, and native inventory owns installed state.
- The service model owns the current-main and release meanings that genuinely
  cross modules. This module owns selected-content DTOs, native marketplace
  policy, source-interface classification, selected-content projection,
  native-state policy, provider operation DTOs, handlers, results, issues, and
  admitted mutation policy.
- listLocal reads one explicit home through its native provider. Registration
  evidence is independent of content selection and cannot authorize a write.
- Status, sync, and disposable test directly consume the ready
  content-workspace and native-provider resources in their oRPC handlers. They
  do not delegate selection, observation, or mutation to an exported runner,
  resolver, engine, narrowed port, dependency bag, or workspace branch.
- Sync also consumes the ready versioned-content resource to reobserve the
  selected immutable release tag immediately before mutation and refuses a
  remote commit or root-tree mismatch.
- A target with an SSH location is served by the same `habitat agent plugins`
  operation on that host, pinned to this invocation's selection. Status and
  sync handlers dispatch one SSH command per location in each phase through
  the ready child-process resource. Module policy builds the arguments for
  SSH connection and liveness checks and classifies the observed exit and
  bounded output. The remote lifecycle governs operation limits.
  A client without the child-process resource still serves local targets and
  reports SSH targets unavailable.
- A native-provider session remains local to the operation that acquired it.
  Pure module policy receives TypeBox-admitted capabilities, inventory, file
  observations, and command outcomes; it returns assessments, bounded plans,
  postconditions, and public result classifications without retaining a
  session or performing an Effect.
- TypeBox request, result, issue, and fact schemas live with their Provider DTO
  meanings. The module contract imports those authorities directly; no parallel
  schema facade or barrel may create a second public model face.
- Aggregate result classification, rejected-target projection, issue
  collection, and target ordering are module policy. A router leaf authors an
  oRPC operation; it is not a destination for detached result helpers.
- Native-provider sessions supply observation and mutation mechanics; they are
  not a competing authority. Host-scoped loopback HTTP MCP declarations derive
  solely from curated plugin `package.json` (`rawr.pluginContent.hostMcpServers`)
  so native plugin loaders never double-register `<pluginRoot>/.mcp.json`;
  user-scope MCP ownership is converged across `claude`, `codex`, and
  `antigravity` through the provider session's host-MCP ownership ledger
  (`<home>/.habitat-host-mcp-ledger.json` on `claude` and `codex`, or
  `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on `antigravity`, always
  outside plugin directories, rolling back write-ahead entries on failed adds
  with confirmed absence) and requires live HTTP URL parity
  (`live.transport === "http" && live.url === ledgerEntry.url`) before any drift
  replacement or stale/omitted retirement, while unmanaged or user-repointed MCP
  entries remain preserved untouched (`McpServerCollision`).
- Disposable test convergence never retires unrelated installed content or
  omitted plugins' MCP entries; canonical sync may retire omitted managed
  plugins and stale ledger-owned MCP entries according to its declared policy.
- Disposable tests materialize one complete provider-native marketplace from
  exact Git bytes at one reserved child below the caller's disposable root.
  The child remains stable for that disposable root's lifetime so native
  providers can inspect and refresh it across calls. No checkout path,
  receipt, handle, or canonical projection becomes native desired state.
- The content checkout, reserved marketplace child, and every provider home
  are pairwise disjoint. Admission refuses equal, ancestor, and descendant
  relationships before Git inspection, materialization, or native acquisition.
- Each live Provider test call has exclusive use of its explicit disposable
  root. The same caller may reuse that root only after the preceding call has
  settled; overlapping calls must use distinct roots. This is a caller
  ownership contract, not a service lock, receipt, or root registry.
- Provider homes below the disposable root remain the native installed-state
  authority. The reserved marketplace child is caller-root-bounded derived
  content, not invocation-local cleanup state, provider identity, repository
  identity, or a symlink synchronization channel.

## Behavior

- The module resolves and canonicalizes its invocation-local desired content,
  revalidates exact Git content, directly inspects native inventory, classifies
  drift or blockers, and performs an admitted bounded transition before
  returning an aggregate result.

## Concepts

- A **provider target** binds a native provider and home, optionally on an
  explicit SSH location with its remote content workspace. A reviewed record
  declares desired membership, while **selected content** supplies its exact
  Git bytes. **Convergence** means native inventory matches that selection;
  **drift** and **blockers** explain why it does not.

## Flow

- Status performs one complete governed channel selection from the ready
  content-workspace resource. Sync repeats that complete selection only when
  mutation may be required. In dry-run mode, sync observes every local and
  remote target once, revalidates the governed channel selection and remote
  release tag, and returns the preview plan without repeating target
  observation. Mutating sync keeps the final all-target preflight after channel
  revalidation so mutable local and remote state is rechecked immediately
  before the first write. Test selects exact local Git bytes, materializes
  one full marketplace closure at the caller-owned stable root while the call
  owns that root exclusively, and repeats selection against that same root
  before mutation. Sequential calls may converge the same reserved child;
  concurrent calls use distinct disposable roots. Targeted mode narrows
  native actions, not the catalog bytes named by its exact manifests. A
  mutating operation retains each operation-local admission through the final
  all-target preflight, reobserves the repository-enforced release tag, then
  performs ordered mutation and immediate confirmation. Repeated
  inventory observes live native state through the same scoped session; it does
  not create a second provider-session lifecycle inside the operation.
- An assessment reads every installed selected member's files through the
  session's multi-plugin file read, grouped by pure policy within the
  provider's plugin, file-count, and byte bounds. One group costs one fresh
  native listing, so listings do not grow with the member count. Each member
  is still compared byte for byte against its complete selected manifest, and
  a member the provider cannot read fails alone. The post-install member
  verification keeps the single-plugin read.

## Interfaces

- The `status`, `test`, and `sync` operations are caller boundaries. Status and
  sync consume current-main; test consumes an explicit workspace. The ready
  content-workspace, versioned-content, and native-provider resources are
  mechanics handoffs, not competing authorities.

## Routing

- [Agent Plugin Lifecycle service router](../../../../AGENTS.md)
- [Current-main governance module](../governance/AGENTS.md)

## Validation

- Run `bunx nx run @habitat-ai/agent-plugin-lifecycle-service:typecheck`.
- Run `bunx nx run @habitat-ai/agent-plugin-lifecycle-service:test` for selection, status,
  disposable test, sync, revalidation, and native convergence behavior.
