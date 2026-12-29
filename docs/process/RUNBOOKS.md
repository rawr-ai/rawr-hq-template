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
| Verify a tested current-main transition in CI | [Check current-main continuity](#check-current-main-continuity) |
| Sync curated agent plugins to several local or SSH locations | [Sync several locations](#sync-agent-plugins-to-several-locations) |

## Command Surface Invariant

- External Oclif extensions: `habitat plugins ...`
- Curated agent-plugin lifecycle: `habitat agent plugins
  check|list|package|status|sync|test|vendors update`, through the managed Habitat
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

## Check current-main continuity

Run this check from trusted CI for the repository that owns the canonical
current-main selector. Use the event's exact base SHA and the tested result SHA.
Resolve the current SHA of that repository's main branch independently immediately
before invoking Habitat. Use a local checkout of the expected repository with the
required commit history, trees, blobs, and source tags available. A detached
checkout works.

```sh
habitat agent plugins check --mode current-main-transition \
  --content-workspace "$content_workspace" \
  --repository-identity "$repository_identity" \
  --event pull_request \
  --event-base-commit "$event_base_sha" \
  --tested-commit "$tested_merge_sha" \
  --current-main-commit "$observed_main_sha" \
  --pr-head-commit "$pr_head_sha" \
  --json
```

For a merge queue check, pass `--event merge_group` and use the event's
`head_sha` for `--tested-commit`. Supply `--pr-head-commit` only for a
`pull_request` event. Habitat checks the PR's two ordered parents or the merge
group's first-parent chain against the event base. CI owns the provenance and
freshness of those inputs and the decision to require a successful result.

`TRANSITION_UNCHANGED` and `TRANSITION_FORWARD` exit 0. A forward selection
requires a new tag and content commit under the same authority. The new tag's
tree must contain the complete canonical selector from the event base.
`TRANSITION_REFUSED` exits 2. Predecessor mismatches include the expected and
observed values of each differing selector field. If a published tag embeds a stale selector, publish
new content under a new tag with the current base selector and propose that
selection for review.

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
  Use matching versions on the controller and destination. A controller
  that requests cancellation support will stop during preview if an older
  destination rejects the request. An older controller cannot request it.
- a Marketplace checkout at the remote workspace with the same repository
  identity and the reviewed `current-main` record.

The dry run makes zero provider mutations. SSH uses a 15-second connection
timeout, probes the connection after 15 seconds without data from the server,
and disconnects after three unanswered probes. The remote lifecycle applies
its own operation limits. During sync the controller keeps the SSH input
stream open. When the destination detects that the stream closed, it cancels
the sync. A network failure can delay detection, and a write already in
progress may have taken effect.

After an interruption, confirm the worker has exited on each host. Run
status and inspect the affected registrations, settings and files before
retrying. Start with a fresh preview. Cancellation does not undo writes.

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

### Preserve a disabled Codex plugin during a refresh

When a Marketplace ref changes, Habitat can leave a disabled plugin installed
if its files already match the selection. For this transition, use
`codex-cli 0.180.0`. Check `codex --version` with the same command-local
`PATH` on each host, including the directories passed to `--remote-path`.

Look for the `plugin-disabled` fact in the preview. If Habitat verifies the
disabled member but observes a different Codex version for this refresh,
the preview reports `CapabilityMissing`. Correct the executable selection
and repeat the group preview. If Habitat cannot verify the disabled member’s
registration, version or files, resolve the discrepancy before applying.
Reinstalling that plugin would enable it.

## Inspect Claude Code registrations before syncing

Run `habitat agent plugins sync --dry-run --json` with the selection and
target flags above. In each Claude target's `facts`, find `plugin-installed`
by its full `name@marketplace` subject. The detail reports the registration
scope, enablement, version and observed marketplace source when available.
A separate `marketplace-source` fact confirms a match with the selection.
A matching selector alone cannot confirm the source.

An incomplete runtime observation can coexist with an installed registration.
Check project overrides and trust separately before relying on enablement.
Runtime declarations do not establish that a hook ran or that a skill loaded.
Treat independent registrations with the same plugin name separately. A shared
name gives no authority to remove either registration.

The preview details up to 32 registrations per target. The
`ProviderObservationsOmitted` count includes registrations and other
observations excluded by the report limits. When details are missing, check
`claude plugin list --json` in the same configuration directory.

### Catch up after a skipped Claude release

An ordinary sync can rotate a Claude user pin from the selected release's
immediate predecessor. If a home missed a release, first preview the full
group and record the destination's `selectionPin`. Verify that the registered
source and the user declaration still match the last tag you actually
installed. Keep an intentional pin in place.

To authorize that specific transition, keep the same channel, workspace,
repository and targets in `"$@"`. Include only Claude homes authorized to
rotate from that tag. Use the bare tag, such as `content-v4`, on a second
preview.

```sh
set -- "$@" --selection-pin "${selection_pin:?}" --claude-from-ref "${installed_tag:?}"
habitat agent plugins sync "$@" --dry-run
```

Check the old and new refs and every planned operation. If the whole group
passes, run `habitat agent plugins sync "$@"` and repeat the same command
to verify zero operations. Never install an intermediate release to advance
a pin.

Each Claude host needs the reviewed tags and their Git objects in its own
content checkout. Habitat follows up to 16 embedded predecessor records
and reads at most 96 MiB of historical release inputs per pass. It verifies
each tag, commit, tree, repository, reachability from canonical main and
release-input digest. A missing link, mismatched registration, policy-owned
declaration or unavailable native preflight stops the group. Check the
reported host's tags and ownership before retrying.

## Check Codex skill overlap before syncing

A normal `habitat agent plugins sync --dry-run` reports managed commands and
Codex skill discovery separately. Each Codex target has a
`codexSkillDiscovery` result. `Unavailable` means preview had no discovery
for that home. `Insufficient` means discovery could not support a complete
result, for example because it expired, reported errors, or lacked an
installation or entry identity. A target can have a managed plan even when
its discovery is incomplete. The Codex managed inventory for a preview uses
the macOS write guard for the Codex home and process user home. Preview
reports the target unavailable if it cannot acquire that guard or complete
the guarded inventory. An SSH destination must support the guarded preview
request and the write guard on that host.

For SSH sync, use matching Habitat versions on both hosts. Public dry runs
always require guarded Codex inventory, including when you supply a selection
pin. A remote apply uses a separate, pinned preparation request for Codex.
The peer accepts that request only for local targets, without dry-run or
discovery flags. Preparation does not apply the plan. Native startup during
preparation can write to the selected home. If an older peer rejects the
request or fails to confirm the requested mode, sync stops before applying
the plan. Upgrade the peer before retrying. Habitat does not retry with a
different mode.

If an SSH target reports `Unavailable` with reason `RemoteTarget`, open a
separate shell on that destination and run the local check below for each
Codex home. Keep the grouped SSH input stream available for cancellation.
Codex needs write access during native discovery. Leave the Habitat preview
write guard enabled.

The grouped preview can show zero managed operations and still report
`Incomplete`. Each local check supplies evidence for one home. It cannot
change the grouped result.

To check one local Codex home, collect the native result separately from
preview. Use a Codex app-server client on the same host, with the exact
`HOME` and `CODEX_HOME` you intend to inspect. With a stdio client, use
`codex app-server --listen stdio://`, exchange `initialize` with the
client name and version, and send the `initialized` notification. Request
`skills/list` with `forceReload: true` and one absolute directory where
Codex should discover repository skills.

```json
{"jsonrpc":"2.0","id":2,"method":"skills/list","params":{"cwds":["/absolute/discovery/cwd"],"forceReload":true}}
```

Keep the response for that request ID. Starting Codex and refreshing native
discovery can write to the selected home. Collect the response in a session
authorized to use that home. Habitat preview reads the supplied response on
stdin and does not start app-server.

Immediately after collection, wrap that response using the host, exact homes,
Codex version, and requested directory from the collecting session. The example
uses `jq` to copy the native result from the saved JSON-RPC response and
timestamp it. Repeat the native request after changing a skill, switching
directory, or letting the response expire.

```sh
jq -e --arg host "${discovery_host:?}" \
  --arg userHome "${discovery_user_home:?}" \
  --arg codexHome "${discovery_codex_home:?}" \
  --arg cwd "${discovery_cwd:?}" \
  --arg codexVersion "${discovery_codex_version:?}" '
  select(.id == 2 and has("result")) |
  {source: "codex.skills/list", forceReload: true, $host, $userHome, $codexHome,
   $cwd, $codexVersion, observedAtMs: (now * 1000 | floor), result}
' "${skills_list_response:?}" |
  habitat agent plugins sync --channel current-main \
    --content-workspace "${content_workspace:?}" \
    --repository-identity "${repository_identity:?}" \
    --target "codex=$discovery_codex_home" \
    --dry-run --codex-skills-observation-stdin --json
```

The stdin limit is 1 MiB and Habitat checks the host, user home, Codex
home, native response directory, and five-minute age at preview admission.
Use the output only for the discovery directory and scopes reported by that
capture. For an SSH target, run this evidence-backed preview on the destination
with its local target syntax.

- `Overlap` reports the exact qualified name returned by Codex and the paths,
  scopes, and native plugin IDs of the installed Marketplace entry and the
  loose entry. The plugin side (`managed`) includes installed native plugin
  IDs outside the selected channel. Reporting them grants no authority to
  change those installations. Loose ownership and selection remain unresolved.
- `pluginEntries` lists the observed skill identities for installed plugins.
  After independently verifying and retiring a duplicate, capture fresh
  discovery and check that the expected plugin entry remains.
- For incomplete discovery, `contradictoryPaths` identifies paths reported
  more than once and `errorPaths` lists canonical absolute paths supplied by
  native errors. Habitat omits raw error messages.
- `NoOverlap` means the qualified response showed no such pair in that scope.
  A managed plan with no commands reports `Converged` only when discovery is
  complete for all selected Codex homes.
- `Incomplete` or `Overlap` at the top level exits 1. A valid managed plan can
  still report `Planned` with exit 0 while discovery is unavailable or
  insufficient. Check each Codex target before acting on its skill evidence.
- `managedOperationCount` counts previewed native commands and observed
  candidates for guarded retirement. Conditions and reobservation determine
  which actions apply actually takes. Loose skill entries do not add commands
  to the plan. Any decision to remove one requires separately verified
  ownership, exact identity, and separate operator action.

### Why discovery runs separately

On macOS, Codex 0.180.0 opens the
[installation ID](https://github.com/openai/codex/blob/cc8ab2ea5654c15673ca3095fee461c88429a0c3/codex-rs/runtime-agent-instance/src/installation_id.rs#L19-L60)
for writing during app-server startup, even when the ID already exists.
A file listing cannot establish what Codex discovered.

To reproduce the startup limit, use a temporary repository and temporary
`HOME` and `CODEX_HOME` directories with sample skills and a test
configuration. Keep network access disabled throughout. Deny writes to
both homes, then start the stdio server and request `skills/list` as above.
Startup fails before the server can answer. Allow writes to both test
homes for one control run and verify that the request succeeds. Protect
them again and repeat with the state the control created. Startup still
fails, even with `sqlite_home` and `log_dir` set to separate writable
temporary directories.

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
  project. Each project shares `habitat:lint` and `habitat:diagnostics:effect`
  through the Nx target defaults and keeps its typecheck, optional owner
  verification, Habitat policy and dependency checks.
- Repository separation, Habitat topology and source law, and CLI Oclif parity
  remain qualified owner work. Habitat's inferred owner targets own only the
  registered laws selected by current conforming owners.
- `habitat:check` verifies [production source placement](NX_AGENT_WORKFLOW.md#verify-production-source-placement)
  after workspace lint, [Effect diagnostics](NX_AGENT_WORKFLOW.md#run-effect-diagnostics-in-the-platform)
  and the inferred `check:policy` target. The installed Nx plugin discovers
  the registry, exact inputs and owner graph.
- Habitat targets are cacheable only when their Nx inputs cover every
  Git-visible tree the rule inspects. Domain behavior tests remain explicit
  owner `test` targets and enter protected admission through the root `ci`
  graph. See [[NX_AGENT_WORKFLOW]].
- Habitat evaluates repository-owned positive `.habitat` topology through the
  exact Habitat-owned `@habitat-ai/cli` npm release. Workspace source remains
  the producer, never an Nx-bootstrap fallback. When the registry pin matches
  the source version, Nx can infer a static project edge from
  `habitat-workspace` to `@habitat-ai/cli`. Check the actual bin and plugin
  paths separately. See [[MAINTENANCE_CADENCE]] for release adoption.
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
