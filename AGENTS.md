# Habitat Platform Router

## Purpose

- Orient work in the Habitat platform repository and keep platform machinery,
  the downstream Rawr app, and Marketplace content with their exact owners.

## Scope

- Applies repo-wide when a deeper `AGENTS.md` is not present.

## Nx First Hop

- Nx is first-class in this repo. Use the official Nx skills and the Nx CLI before ad hoc file exploration.
- Start workspace/navigation questions with:
  - `bunx nx show projects`
  - `bunx nx show project <project-name> --json`
  - `bunx nx graph`
- If your downstream agent environment has the official Nx skills installed globally, use them as companion guidance with the Nx CLI.
- Use Nx for workspace/project truth (project membership and project-level
  dependencies), this AGENTS lattice for routing/ownership truth, TypeScript for
  statically resolved symbols, types and imports, and ripgrep for text location.
  For dynamic dispatch, use registration or runtime evidence. Narsil is an
  optional locator where someone has it running; verify candidate edges in
  source, because a missing search result does not disprove an edge.
- Do not add or rely on repo-local `.mcp.json` or repo `CLAUDE.md` here.

## Boundaries

- Habitat owns the platform SDK, foundational Oclif CLI, runtime, adapters,
  generic services/resources, schemas, tooling, blueprints, and validators.
- Rawr is the first downstream app built on Habitat. Its domain services,
  plugins, topics, profiles, and composition live in its independent product
  repository and consume released Habitat interfaces.
- Marketplace (legacy repository locator `RAWR HQ`) owns curated agent-plugin content, vendor provenance,
  declarative policy/evaluation inputs, and its own governed release/channel records.
- Habitat, Rawr, and Marketplace are independent repositories. No executable
  implementation or repository ownership crosses their boundaries.
- Cross-repository use is limited to explicit versioned data interfaces and
  ordinary package artifacts. A Marketplace repository path is a Git content
  locator, never CLI installation identity or executable ancestry.
- Use [the repository destination guide](AGENTS_SPLIT.md) first for
  Habitat-vs-Rawr-vs-Marketplace destination decisions.

## Behavior

- Repository work starts by resolving the owning Nx project and nearest
  product boundary, then follows that boundary's public contract rather than
  treating directory proximity as authority.
- Command, service, plugin, and resource changes preserve the distinct
  operator channels and the explicit handoffs between policy and mechanics.

## Concepts

- **Habitat** is the reusable platform and substrate. **Rawr** is a downstream
  product app. **Marketplace** is a separate curated-content repository
  connected only through declared data and package interfaces.
- An **owning project** is the Nx project responsible for a capability and its
  checks. A **command channel** is an operator-facing namespace with one
  lifecycle owner.

## Command Surface Policy

- Current external CLI plugin channel: `habitat plugins ...`
- Curated agent-plugin lifecycle belongs to `habitat agent plugins
  check|list|package|status|sync|test|vendors update`, projected by the app-selected
  private `@habitat-ai/plugin-agent-plugins` topic through its one managed service.
- Generic development operations belong to `habitat dev repo sync-upstream`,
  `habitat dev stack doctor|drain`, and `habitat dev worktree cleanup`, projected
  by the selected private dev topic. Stack drain requests a native Graphite merge;
  actual completion and the one native cleanup sweep remain operator-owned.
- No Rawr alias or premature Habitat route is admitted.
- Product composition, web hosts, and runtime mounting consume these lifecycle
  commands and cannot own either channel.
- Do not mix these command surfaces in guidance or examples.

## Flow

- Use Nx to locate the owning project, then follow the nearest `AGENTS.md`
  inward before reading implementation details.
- Oclif routes commands into their owning packages and services; concrete
  filesystem and provider effects stay behind their declared resources.
- Habitat or Rawr tooling may read Marketplace through explicit data interfaces, but no
  executable implementation or repository authority crosses that boundary.
- Repository changes move through Graphite and the required repository check
  before branch protection admits them to `main`.

## Interfaces

- Nx supplies workspace and target truth; the AGENTS lattice supplies product
  ownership and navigation; package exports and service contracts supply
  executable boundaries.
- Versioned data records and ordinary package artifacts are the only admitted
  cross-repository interfaces. Graphite and the repository check form the
  change-admission interface.

## Graphite Requirement

- Graphite is required in this repo.
- Trunk must remain `main` (`gt trunk`).
- Work is shaped as stacks of slices: a stack is one complete feature set, a
  slice is one PR that stands as an independent step, and commits inside a
  slice are working material squashed at merge. A single slice is fine for a
  small change. Follow [the Graphite branch and stack workflow](docs/process/GRAPHITE.md).
- `bun install` configures the repository-owned hooks. Before a push, the local
  hook runs `bun run check`. The root command schedules every admitted
  non-root project's public `check` once through one Nx scheduler graph. All
  checks share `habitat:lint` and `habitat:diagnostics:effect`. Each project
  keeps its typecheck, optional verification, Habitat policy and dependency
  checks. The installed
  `@habitat-ai/cli` Nx plugin discovers registered laws and infers cacheable rule
  targets plus owner-local `check:policy` composition. No root script maintains
  a second rule list.
- `verify` is the optional owner-local extension for deterministic checks that
  do not reduce to lint, typecheck, or Habitat policy. It is not release,
  deployment, or acceptance authority and has no root aggregate.
- `habitat:check` verifies [production source placement](docs/process/NX_AGENT_WORKFLOW.md#verify-production-source-placement)
  after workspace lint, Effect diagnostics and the inferred Habitat policy target.
  Codex Stop delegates to `habitat hook agent-stop`, which selects registered
  hook rules through the same policy package and repository selection records.
  It leaves lint, Effect diagnostics and the full graph to the repository check.
- The ordinary `pull_request`, `merge_group`, and `push`-to-`main` workflow
  named `Repository Ratchet` publishes the job context
  `Required lint, typecheck, and topology` for the candidate SHA. Remote branch
  protection requiring that exact job context is merge authority; the local
  pre-push pass is fast feedback, not merge authority.

## Routing

- [Repository destination guide](AGENTS_SPLIT.md) for "where should this
  change land?" (Habitat vs Rawr vs Marketplace).
- [Apps router](apps/AGENTS.md) for the foundational Habitat CLI package source.
- [Packages router](packages/AGENTS.md) for shared libraries and dependency
  direction.
- [Services router](services/AGENTS.md) for sealed domain capability suites,
  module ownership, and context flow.
- [Plugins router](plugins/AGENTS.md) for plugin package contracts and
  enablement.
- [Scripts router](scripts/AGENTS.md) for hook and script conventions.
- [Docs router](docs/AGENTS.md) for canonical documentation entrypoints.
- [Nx agent workflow](docs/process/NX_AGENT_WORKFLOW.md) for the integrated Nx
  CLI, Nx skills, and code-search posture.

## Process Runbooks

- CLI/plugin path index (start here):
  [Runbooks](docs/process/RUNBOOKS.md).
- Nx-first agent workflow:
  [Nx agent workflow](docs/process/NX_AGENT_WORKFLOW.md).
- Use the [Habitat stewards runbook](docs/process/runbooks/HABITAT_STEWARDS.md#decide-who-owns-the-outcome)
  to hand off delivery, keep work near acceptance or ask for a second perspective.
- Graphite stack drain loop:
  [Stack drain loop](docs/process/runbooks/STACK_DRAIN_LOOP.md).
- Repository separation and artifact-interface workflow:
  [Cross-repository workflows](docs/process/CROSS_REPO_WORKFLOWS.md).
- Graphite-first branch and stack operations:
  [Graphite workflow](docs/process/GRAPHITE.md).
- Ongoing doc and process health cadence:
  [Maintenance cadence](docs/process/MAINTENANCE_CADENCE.md).
- Documentation architecture contract: [Docs architecture](docs/DOCS.md).
- Project memory snapshots in Git:
  [Memory snapshots](docs/process/GRAPHITE.md#project-memory-snapshots).
- Quarantined docs live under `quarantine/` directories and are provenance only.

## Project Memory

- Decisions with their rationale, constraints, and costly traps that code,
  docs, and Git cannot show live in Fluree project memory, committed as
  `.fluree-memory/repo.ttl`. Recall with specific keywords before substantial
  work. Select the primary checkout's workspace from Git, so the same command
  works there and in any linked worktree on any machine. It assumes a
  conventional primary checkout whose linked worktrees share its Git directory:

```sh
fluree --config "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.fluree/config.toml" memory recall "specific keywords" --limit 5
```

- The recall command needs an initialized workspace in the primary checkout; a
  linked worktree does not imply one. Where `.fluree/` does not exist yet (a
  fresh clone or a second machine), run `fluree init` once in the primary
  checkout. Without `--scope`, recall returns both repo and user memories from
  the selected workspace, which is intended for an agent's own recall.
- Use the primary checkout config for every CLI memory command. Verify the host,
  workspace and intended scope before writing. Leave the write pending if any
  binding is uncertain. For **Fluree 4.x file-backed memory**, check which clients
  have written to the workspace. This guidance concerns agent memory only.
  - **Known CLI-only workspace.** Use the same explicit config for CLI
    `memory add`, `update`, `status` and `audit`.
  - **MCP has written or writer history is unknown.** Defer all CLI writes.
    Write only through a fresh memory MCP process whose binding to that
    workspace and scope you can verify. Otherwise leave the write pending.
    A CLI recall miss is inconclusive. In a disposable workspace, the 4.2.9
    CLI missed an MCP record and deleted it while updating a different record
    after MCP had exited.
- Record shared project knowledge in repo scope (`--scope repo` on the CLI).
  Choose the right kind (`decision` with `--rationale` and
  `--alternatives`, `constraint` with `--severity`, otherwise `fact`),
  lowercase tags, and repo-relative `--refs`. Update an existing memory instead
  of adding a duplicate. Phrase memories to stay true at HEAD: no progress,
  status, commit hashes, or session notes.
- Credentials, tokens, and raw sensitive tool responses never go into any
  memory store, project or global; they stay in the approved secret store.
- This repository is public, so machine names, home paths, and personal details
  stay out of repo memories. Host context specific to this project goes in this
  workspace's user scope (`--scope user`), stored under `.fluree-memory/.local/`,
  which the committed `.fluree-memory/.gitignore` excludes, so it stays local to
  the machine and is never committed. Host facts useful across projects go in
  the machine's shared global memory workspace, which is separate from this
  project store. `--scope` is a partition inside the workspace `--config`
  selects and does not choose a workspace.
- `.fluree/` is local and ignored. Never initialize a second store in a
  worktree, and never delete a lock or storage to get past an error.
- Snapshots reach Git with the PR the memory belongs to, or in a small
  memory-sync PR from `main` when nothing is in flight. The primary checkout's
  file is authoritative and is never overwritten from a branch; see
  [Memory snapshots](docs/process/GRAPHITE.md#project-memory-snapshots).

## Validation

- Use `bunx nx show project <project-name> --json` to confirm project truth
  before selecting checks.
- Run workspace lint plus the owning project's focused typecheck, test, or
  build targets.
- Before pushing, run `bun run check`; remote branch protection is the final
  merge authority.
- The Civ-style all-project `check` graph is active. Do not add a root Nx
  project target, nested scheduler, aggregate owner, or project-name batch.
- `bun run lint` routes to the one workspace lint owner. ESLint is not a
  structural authority; topology belongs in `structure.toml` and source law in
  Habitat `pattern.md` packets.
