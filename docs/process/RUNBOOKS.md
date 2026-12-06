# Runbooks Index

This index is the canonical entrypoint for active process runbooks.

Use this when you need exact commands for:
- running a bounded workstream as a coordination object,
- containing migration-doc drift with path-obvious quarantine,
- draining Graphite stacks,
- validating explicit data/artifact interfaces across independent repositories.

Plugin/CLI lifecycle, telemetry proof, and ORPC/OpenAPI publication runbooks that predate or cross the final architecture migration have been moved to `docs/process/runbooks/quarantine/`.

## Quick Chooser

| Goal | Runbook |
| --- | --- |
| Choose, commission, or verify a native Habitat steward | [Habitat stewards](runbooks/HABITAT_STEWARDS.md) |
| Run a bounded workstream as a coordination object | [[docs/process/WORKSTREAMS]] |
| Contain migration-doc drift with quarantine-first topology | [[docs/process/runbooks/QUARANTINE_FIRST_MIGRATION_DOCS_WORKFLOW]] |
| Drain Graphite stacks safely (publish/merge/prune loop) | [[docs/process/runbooks/STACK_DRAIN_LOOP]] |
| Validate Habitat/Rawr/Marketplace separation and released interfaces | [[docs/process/CROSS_REPO_WORKFLOWS]] |
| Sync curated agent plugins to several local or SSH locations | [Sync several locations](#sync-agent-plugins-to-several-locations) |

## Command Surface Invariant

- External Oclif extensions: `habitat plugins ...`
- Curated agent-plugin lifecycle: `habitat agent plugins
  check|package|status|sync|test|vendors update`, through the managed Habitat
  lifecycle service and its app-selected private topic.
- Marketplace owns agent-plugin source, provenance, policy/evaluation inputs, and
  governed release, acceptance, and channel records. Reviewed `current-main`
  selects the exact Git and release-input identity for the canonical channel.
- Habitat owns the lifecycle service that verifies that selection, derives
  the closed release set in memory, and delegates provider `status`, `test`, and
  `sync` to native commands. Test callers
  own the explicit disposable root and provider homes; the service owns only its
  scoped projection child.
- Creation, packaging, vendor updates, and destination export remain qualified
  adjacent capabilities. They do not select a channel or create build,
  promotion, retirement, undo, or persistent local lifecycle authority.
- Rawr product development remains in its independent repository. Registry
  publication and package metadata establish released Habitat versions, Nx
  Release configuration defines membership, and release records preserve
  evidence.

Do not mix command families. App, web, and runtime composition are not lifecycle
fallbacks.

## Sync agent plugins to several locations

One `habitat agent plugins sync` run converges any mix of local and SSH
provider homes. Name each home with `--target`. An SSH home uses
`provider=ssh://[user@]host[:port]/absolute/home`. Give each SSH destination
exactly one `--remote-workspace [user@]host[:port]=/absolute/workspace`, the
Marketplace checkout on that host. Enclose an IPv6 address in brackets in
the target and in each flag that names its destination.

```sh
set -- --channel current-main \
  --content-workspace "${content_workspace:?}" \
  --repository-identity "${repository_identity:?}" \
  --target "codex=$HOME/.codex" \
  --target "codex=ssh://build-host/Users/dev/.codex" \
  --remote-workspace "build-host=/Users/dev/marketplace" --json
habitat agent plugins sync "$@" --dry-run
```

The dry run reports `selection.selectionPin`. Pass it back with
`--selection-pin` so the apply refuses any other reviewed selection:

```sh
habitat agent plugins sync "$@" --selection-pin "${selection_pin:?}"
```

- The local run pins the reviewed `current-main` selection and revalidates it
  before writing. Every SSH location runs its own `habitat agent plugins`
  command against that pin.
- When any location needs changes, every location completes both preflight
  rounds before writing begins. Local homes are written first, then SSH
  locations in order. The first failure stops the run. Later locations report
  `NotAttempted`.
- `Uncertain` on an SSH location means its result was not observed. When the
  issue says the remote sync may still be running, confirm it has exited on
  that host, then run `habitat agent plugins status` with the same arguments
  before you sync again.

Each SSH destination needs:

- SSH authentication and host-key trust that allow it to connect without a
  prompt. OpenSSH applies your configured host-key policy, which can update
  `known_hosts`. Agent forwarding is off.
- a POSIX-compatible login shell and a `habitat` that supports
  `--selection-pin` on its non-interactive `PATH`, with the provider CLIs it
  manages (or an explicit optional `--remote-path` prefix for that host).
- a Marketplace checkout at the remote workspace with the same repository
  identity and the reviewed `current-main` record.

The dry run makes zero provider mutations. SSH uses a 15-second connection
timeout, probes the connection after 15 seconds without data from the server,
and disconnects after three unanswered probes. The remote lifecycle applies
its own operation limits. If you interrupt the local invocation during apply,
confirm the remote sync has exited and run status before retrying.

When a host's non-interactive SSH `PATH` omits the released `habitat` bin
directory, its runtime (for example Bun), or its native provider CLIs, prepend
explicit canonical directories for that command with `--remote-path`. Order is
preserved and the remote host's inherited `PATH` is appended; omitting the flag
leaves the remote `PATH` unchanged:

```sh
habitat agent plugins status --channel current-main \
  --content-workspace "${content_workspace:?}" \
  --repository-identity "${repository_identity:?}" \
  --target "codex=ssh://build-host/Users/dev/.codex" \
  --remote-workspace "build-host=/Users/dev/marketplace" \
  --remote-path "build-host=/abs/released/bin:/abs/runtime/bin" --json
```

Two names for one host, such as an alias and its address, count as two
locations. Name each host once.

## Recover a blocked Codex plugin retirement

If Habitat reports an omitted selector that appears only in Codex user
configuration, leave it blocked by default.

First check whether the managed marketplace is still registered in that home.
If marketplace removal succeeded but addition failed or was interrupted, the
enabled config entry and cached package can survive without a marketplace
binding. **Stop here.** Do not remove the plugin or run sync to reconstruct
ownership. Report the affected home, expected source and selected commit, and
the last confirmed operation (if known) to the operator responsible for that
home's managed marketplace registration. Restoring the binding is a separate,
authorized operation, not part of this procedure or an automatic rollback.
Only after that operator verifies restoration should you run read-only status
again and evaluate the checks below. An ambiguous or foreign binding also
requires escalation, not removal.

Proceed with manual removal only when the affected home's owner authorizes it
and independent pre-refresh evidence confirms all three facts.

- That exact Codex home used the managed marketplace source at the old,
  pre-refresh revision.
- Codex reported the exact `name@marketplace` selector installed in that home.
- The retained package matches the previously managed package at that revision.

Use a dedicated POSIX shell in the verified discovery workspace. Before
changing PATH, set `verified_habitat_executable` to the verified absolute path
of the intended Habitat executable. Set `verified_codex_executable` to the
absolute path of the verified native `codex` executable or an independently
verified launcher named `codex`. For a launcher, verify that it selects the same
native binary and honors `CODEX_HOME` from both the discovery workspace and the
target home, where Habitat starts Codex. Set `verified_codex_home` and
`verified_selector` to the verified home and exact selector. Keep this shell
for all commands.

```sh
for recovery_executable in \
  "${verified_habitat_executable:?Set the verified Habitat executable}" \
  "${verified_codex_executable:?Set the verified Codex executable}"
do
  case "$recovery_executable" in
    /*) ;;
    *) printf '%s\n' 'Use absolute paths to both verified executables.' >&2; exit 1 ;;
  esac
  [ -f "$recovery_executable" ] && [ -x "$recovery_executable" ] || exit 1
done
[ "${verified_codex_executable##*/}" = codex ] || exit 1
case "${verified_codex_home:?Set the verified Codex home}" in
  /*) ;;
  *) exit 1 ;;
esac
physical_codex_home=$(cd -P "$verified_codex_home" && pwd -P) || exit 1
case "$physical_codex_home" in /|//) exit 1 ;; esac
[ "$physical_codex_home" = "$verified_codex_home" ] || exit 1
: "${verified_selector:?Set the verified selector}"
codex_directory=$(dirname "$verified_codex_executable") || exit 1
PATH="$codex_directory${PATH:+:$PATH}"
[ "$(command -v codex)" = "$verified_codex_executable" ] || exit 1
CODEX_HOME="$verified_codex_home"
export PATH CODEX_HOME
```

Immediately before removal, inspect that home with
`"$verified_codex_executable"`. The exact selector must still appear in its
scoped user configuration and be absent from the native plugin list. The
marketplace name must have exactly one current binding, matching the verified
managed source at the current reviewed selection. For a Git source, compare
the Git HEAD at the checkout root reported by Codex with the independently
pinned commit for the new selection, not the old pre-refresh commit. Leave
removal blocked if the binding is absent, ambiguous, or different, or if the
current registration or package contradicts the evidence.

Codex removes by selector alone. Run this command only after all checks pass.

```sh
"$verified_codex_executable" plugin remove "$verified_selector" --json || exit 1
```

Stop immediately if any postcondition fails. Confirm the returned `pluginId`
matches and the old config entry and cached package are absent. Start fresh
Codex discovery with `"$verified_codex_executable"` in the same shell, home, and
workspace. Verify the retired selector no longer supplies the skill or tool
and the unrelated route still works. A replacement or foreign plugin may
legitimately expose the same names.

Use the same reviewed selection and the explicit Codex target for read-only
Habitat status. Set the absolute content workspace and repository identity to
the verified values for that selection.

```sh
set -- --channel current-main \
  --content-workspace "${verified_content_workspace:?Set the verified content workspace}" \
  --repository-identity "${verified_repository_identity:?Set the verified repository identity}" \
  --target "codex=$verified_codex_home" --json
"$verified_habitat_executable" agent plugins status "$@" || exit 1
```

Require status to report the verified selection and `Converged` before repeat
sync. Each call resolves `current-main` independently, so sync can apply a
newer reviewed selection. Run repeat sync only if your existing authorization
covers ordinary sync of this channel and target, including when the channel
advances. If it covers only zero-mutation observation, finish at read-only
status.

```sh
"$verified_habitat_executable" agent plugins sync "$@"
```

Confirm sync reports the verified selection and `Converged` with zero
operations. Stop on any mismatch.

## Required Repository Check

- Local pre-push feedback runs `bun run check`. Protected remote CI runs
  `bun run ci`, one Nx invocation over the complete `build`, `check`, and
  `test` graph.
- The root command starts one Nx `check` scheduler graph over every admitted non-root
  project. Shared defaults connect each plain public check to one
  workspace-owned `habitat:lint`, project-owned typecheck, optional owner
  verification, Habitat policy, and dependency checks.
- Repository separation, Habitat topology and source law, and CLI Oclif parity
  remain qualified owner work. Habitat's inferred owner targets own only the
  registered laws selected by current conforming owners.
- `habitat:check` composes workspace lint and the inferred `check:policy`
  target. The package-owned Nx plugin discovers the registry, exact inputs, and
  owner graph.
- Habitat targets are cacheable only when their Nx inputs cover every
  Git-visible tree the rule inspects. Domain behavior tests remain explicit
  owner `test` targets and enter protected admission through the root `ci`
  graph. See [[NX_AGENT_WORKFLOW]].
- Habitat evaluates repository-owned positive `.habitat` topology through the
  exact Habitat-owned `@habitat-ai/cli` npm release. Workspace source remains
  the producer, never an Nx-bootstrap fallback.
- Every current non-root project owns a public check. The installed Habitat Nx
  plugin projects registered laws into that graph; the repository keeps no
  script-backed adapter or hand-maintained selector.
- Foundational project targets use `build`, `typecheck`, `test`, and `check`;
  ordinary lint has one workspace owner. Separately compiled test and tool
  sources use internal `check:test`
  and `check:tools` leaves; distinct installed or native behavior uses
  `acceptance:<capability>`. Shared Nx defaults own common dependencies and
  cache policy, and each resolved task has one command owner. See
  [[NX_AGENT_WORKFLOW#Target Vocabulary]].
- The `Repository Ratchet` workflow publishes the job context
  `Required lint, typecheck, and topology` for pull requests, merge groups, and
  pushes to `main`. That stable legacy context name is branch-protection
  identity; the admitted graph also includes builds and behavior tests.
- Protected `main` must require that exact context. Remote branch protection,
  not the bypassable local hook, is merge authority.

## Related Process Docs

- [[docs/process/WORKSTREAMS]] (Habitat-owned generic coordination pack)
- [[docs/process/PLUGIN_AUTONOMY_READINESS_SCORECARD]] (autonomy readiness and
  drift scorecard)
- [[docs/process/CROSS_REPO_WORKFLOWS]] (repository separation and artifact
  interfaces)
- [[docs/process/GRAPHITE]] (branch/stack workflow)

## Quarantined Runbooks

Quarantined runbooks live under `docs/process/runbooks/quarantine/`. They are preserved intact for later rewrite/mining, but are not current instructions.

Transient quarantine ledgers use `AGENTS.md` files with the marker `<!-- quarantine-ledger: true -->`.
