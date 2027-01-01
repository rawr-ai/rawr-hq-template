# Habitat CLI Router

## Purpose

- Ship the ordinary Habitat Oclif application and its native Nx integration over
  the public Habitat SDK.

## Scope

- Applies to `apps/habitat/**`.

## Boundaries

- The app owns explicit plugin, profile, and provider selection. The public SDK
  realizes the selected entrypoint without exposing its private runtime owners.
- Oclif owns command discovery, argv parsing, dispatch, help, and the generated
  command manifest. Habitat commands and their Oclif binding live in this app.
- The app-private native Bun external-extension writer under `src/external-plugins/`
  owns `habitat plugins ...` mutations over Oclif's existing `dataDir/package.json`
  (`oclif.schema: 1`) while Oclif (`@oclif/core`) remains the native loader for discovery,
  parsing, dispatch, and `user`/`link` extension loading. External-extension commands and
  `UPDATE_HOOK` never start the Habitat SDK runtime.
- Nx owns consumer initialization, project inference, target hashing, caching,
  and scheduling. The native Nx projection and generators live in this app.
- The `@habitat-ai/cli` package is an ordinary Oclif distribution boundary, not a
  controller, runtime selector, service owner, or retained state authority.

## Behavior

- Cold app and provider declarations precede native discovery and parsing. Only
  an admitted Habitat command invokes lazy SDK startup for one selected process;
  help, external plugins, and native input refusals acquire no Habitat resources.
- Native discovery, parsing, and external plugins retain native signal ownership.
  Habitat installs its terminal handlers only after exact first-party command
  admission, before invoking SDK startup, and removes them after finalization.
- The native host awaits admitted command work, finally, and output flush before
  process release. Startup cancellation waits for owned acquisition to settle
  and then refuses mount; it does not invent cancellation of provider acquisition.
- Oclif and Nx expose the same SDK semantics through their native host
  contracts.

## Concepts

- **Composition** belongs to the app; the SDK realizes its exact selected
  entrypoint. Provider implementations retain acquisition and release ownership.
- **Projection** translates that client into a host-native command or task
  surface without acquiring domain authority.

## Flow

- `habitat.app.ts` selects the foundation, authoring, agent-plugin and dev topics; `runtime/processes.ts` and
  `runtime/profiles/**` declare process and provider selections. `cli.ts`
  creates the exact cold entrypoint and supplies lazy SDK startup to the host.
- The CLI process declares technical telemetry demand. Its profile selects the
  existing SDK telemetry provider; `runtime/sources.ts` reads optional explicit
  `HABITAT_TELEMETRY` JSON only after native admission and supplies app-owned
  process identity. Absent configuration selects disabled telemetry. No service
  logger, analytics or synthetic trace-id dependency participates.
- `src/application.ts` supplies deployment input and native host mode.
  The foundation topic owns command projections; the app owns native Oclif
  lifecycle. The Nx reader uses the same managed execution without escaping a
  ready client or abandoning process cleanup.
- `generators.json` exposes the ESM Bun repository preset, post-Git
  initialization, and named-hook removal emitted with the rest of the app. The
  preset creates only the portable Bun/Nx scheduler and source-quality spine;
  `init` then installs and activates the package-owned Nx, Codex, and Husky
  contributions without replacing a repository's existing nonempty hook.
- `bin/run.js` activates compiled Oclif output; `src/index.ts` is the source
  development entrypoint.

## Interfaces

- Executable: `habitat`, installed globally with Bun as described in
  [Install Globally](../../docs/product/cli/install-cli.md#install-globally).
- Release check: `habitat version check` is an app-native command and the only
  command that queries the registry for a newer Habitat CLI release. It reads the `latest`
  dist-tag through Bun, starts no SDK process, and installs nothing.
- Native external-extension lifecycle: `habitat plugins ...`.
- Curated content lifecycle: `habitat agent plugins
  check|list|package|status|sync|test|vendors update`. Explicit versioned Git locators
  and native homes remain procedure inputs; they never select executable sources.
- Source authoring: `habitat cli command create <topic> <name>` and
  `habitat cli extension create <id> --destination <path>`, both with `--dry-run`.
  The app supplies separate native generator runners; the invoking directory
  is their exact root. Source creation never installs or activates its output.
- Development: `habitat dev repo sync-upstream`, `habitat dev stack doctor|drain`,
  and `habitat dev worktree cleanup`. The service consumes the existing native
  filesystem/path resource and separately selected child-process resource.
  Repository locators are invocation inputs, not app identity or discovery roots.
  Mutators plan by default; native Graphite merge submission is not completion.
- Nx plugin: `@habitat-ai/cli/nx-plugin`.
- Nx generators: `@habitat-ai/cli:preset`, `@habitat-ai/cli:init`, and
  `@habitat-ai/cli:remove-hook`.
- Source generators: `@habitat-ai/cli:example` composes `@habitat-ai/cli:service`
  with an app, a CLI topic, a resource and a provider. Both generators use the
  installed CLI's exact dependency pins and one Bun installation callback.
  `@habitat-ai/cli:cli-command` and `@habitat-ai/cli:cli-extension` stage a
  validated native Nx Tree without installing or activating output. Native
  dry-run and preflight refusal publish nothing. Nx cannot roll back a failed disk flush.
- New repository lifecycle: run the Bun-only `preset` through
  `create-nx-workspace`, then invoke `init` after Nx has initialized Git.
- Git-hook activation: consumer-root Husky installed by `@habitat-ai/cli:init`.
- Repository creation and existing-repository initialization are Bun-only.
- Runtime SDK: `@habitat-ai/sdk`.
- No root library export is admitted.

## Routing

- [Apps router](../AGENTS.md) for executable-host boundaries.
- [Packages router](../../packages/AGENTS.md) for the public SDK boundary.

## Validation

- Start with `bunx nx show project @habitat-ai/cli --json`.
- Run `@habitat-ai/cli:typecheck`, `@habitat-ai/cli:test`,
  `@habitat-ai/cli:build`, and `@habitat-ai/cli:manifest` through Nx.
- On macOS, set `TMPDIR` to an existing private directory to place installed
  package fixtures on a different volume. Nx requires a path with no shared
  writable ancestor. Keep the directory and its ancestors free of `.agents`
  so Antigravity sees only the fixture’s configuration. An unset or empty
  `TMPDIR` uses the macOS per-user temporary directory.
- Run `@habitat-ai/cli:acceptance:oclif-native-plugins` when native extension
  installation or state behavior changes.
- Run `@habitat-ai/cli:acceptance:oclif-native-telemetry` with explicit qualified
  Codex/Claude binaries for the complete installed lifecycle/provider gate.
  Set `HABITAT_ACCEPTANCE_CODEX_BIN`, `HABITAT_ACCEPTANCE_CLAUDE_BIN`, and
  `HABITAT_ACCEPTANCE_GIT_BIN` to absolute native executable paths. The target
  opts into real local Git and native-home mutation only inside its owned
  fixture. Do not select a home-switching launcher instead of a native binary.
  This gate requires POSIX native CLIs; it is not a Windows provider receipt.
  Ordinary installed acceptance retains container-free OTLP transport,
  service ancestry and shutdown proof without requiring those native CLIs.
- On macOS, that target also runs the installed Codex skill overlap case with
  the system write guard. The case compares both disposable homes before and
  after each preview. Its snapshot records directory entry names, `lstat`
  modes, nanosecond modification and change timestamps, SHA-256 digests of
  regular file contents, and symlink target strings. This case qualifies the
  local macOS preview. Live SSH preview remains unqualified.
- Run `@habitat-ai/cli:acceptance:generators-installed-package` for native Nx
  generator and installed source-authoring command changes.
- Run `@habitat-ai/cli:acceptance:generators-installed-package` for source
  creators. It reuses the isolated-registry native `nx add` fixture and executes
  the packed generators through native `nx generate`, not source imports.
- Run `@habitat-ai/cli:acceptance:dev-native` with
  `HABITAT_ACCEPTANCE_GRAPHITE_BIN` set to the explicit native POSIX executable
  for installed Git/worktree operations and native Graphite inspection/refusal.
  Ordinary installed acceptance includes the real local Git/worktree cases.
  A successful remote merge request requires a separate authorized live stack;
  neither the disposable local fixture nor a scripted executable proves it.
