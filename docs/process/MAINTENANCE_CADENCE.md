# Maintenance Cadence

This playbook defines ongoing document and process hygiene for Habitat.

## Weekly Doc-Health Check

Run from repo root:

```bash
git status --short
gt trunk
./scripts/dev/check-remotes.sh
bun habitat --version
bun run check
rg -n "\]\(([^)#]+)\)" docs --glob '*.md'
```

Interpretation:
- `git status` must be clean before and after the check.
- `gt trunk` must print `main`.
- `check-remotes.sh` must pass.
- Habitat graph bootstrap and the operator command must resolve the exact
  registry-installed `@habitat-ai/cli` package selected by `package.json` and
  `bun.lock`, never a workspace-source fallback.
- The root check must schedule every admitted non-root project's plain public
  check once; no hand-maintained project inventory may narrow that population.
- Keep one shared workspace lint task and one [Effect diagnostics task](NX_AGENT_WORKFLOW.md#run-effect-diagnostics-in-the-platform).
  Preserve each project's typecheck, optional verification, Habitat policy
  and dependency checks. The root scheduler and single lint relationship belong to Habitat's
  `nx-workspace` rule; CLI Oclif parity remains with the CLI owner. Registered
  repository topology and source laws belong to Habitat's inferred owner
  targets. Habitat, Rawr, and
  Marketplace remain independent repositories rather than a source-scanner
  relationship.
- Keep [source placement](NX_AGENT_WORKFLOW.md#verify-production-source-placement)
  uncached on `habitat:check`. Retain workspace lint, Effect diagnostics and
  the inferred owner-local policy graph.
- Every registered rule is enforced with an empty baseline. Unfinished laws
  remain candidate packets under `.habitat/staged/**`, outside discovery.
- Do not replace the installed Habitat Nx plugin with a packet-local script,
  alternate runner, or hand-maintained rule list.
- The `rg` command is a quick markdown-link surface scan used before deeper audits.
- Protected `main` must require the job context
  `Required lint, typecheck, and topology` published by the
  `Repository Ratchet` workflow. A local pre-push pass is useful feedback but is
  not merge authority.

## Monthly Interface Rehearsal

Use disposable homes and an exact content fixture to verify:

1. the exact canonical Rawr private application accepts the declared released
   Habitat interface and schema/protocol version through its Nx-owned execution path;
2. the Marketplace content commit/tree and governed record identities bind the result;
3. no Rawr or Marketplace executable mirror or cross-repository workspace link exists;
4. repeated convergence performs no writes.

Before 1.0, maintain one current Habitat release and toolchain. Coordinate
upgrades with every active consumer. Use the native Nx migration for Nx and
its matching plugins first, then apply the Habitat CLI and SDK plan. Keep
the preceding release as input to an upgrade test. Retire superseded
version branches and test the resulting workspace with its ordinary checks.
See the [workspace upgrade guide](../product/cli/adopt-workspace.md#align-the-workspace-toolchain).

When advancing Habitat, publish a reviewed Habitat-owned Nx release group
through [[../../.github/workflows/publish-habitat.yml|the trusted Habitat
workflow]]. Wait for the published package check to pass. Run the released
initializer in an ordinary Bun consumer. Compare its Nx plugin, Stop hook,
Husky setup and check script with the producer's registrations. The initializer
owns the downstream preset and can reject the producer's own tools or scripts.
Preserve those checks and the producer's existing workspace boundaries.

In Habitat, update the exact root `@habitat-ai/cli` development dependency with
Bun and verify the frozen lockfile. Confirm the binary, Nx plugin and CLI's SDK
resolve from that registry release. Keep the root SDK on `workspace:*` and
`!apps/habitat` in the workspace list. Compare the project and check graphs,
including every owner and its policy targets, then run the public check.

```bash
bun run check
```

The tag run submits the SDK and then verifies it from npm before it can
submit the CLI. Each submission finishes when npm acknowledges the upload
or the version is already present. Only the following read-only job proves
the registry metadata, archive bytes and signed provenance against the
accepted handoff. The independent consumer runs after both verifications.

If **Verify SDK from npm** or **Verify CLI from npm** times out after its
**Submit** job succeeded, use **Re-run failed jobs** on the tag run. GitHub
keeps the successful submission and the original handoff. The retry can
wait for npm even if the package still returns 404. Re-running all jobs
would discard that protection.

If **Submit SDK**, **Submit CLI** or a combined **Publish Nx release group**
job fails, check its log first. A 404 does not tell you whether npm received
the upload. Reconcile any uncertain outcome with npm. Wait for acknowledged
uploads to become visible, then use **Re-run failed jobs** so the publisher
can skip them.

If both packages were verified and only the final consumer check remains,
retest the published release without publishing again.

```bash
gh workflow run publish-habitat.yml -f version=<version>
```

Habitat owns its source, releases, policy, and self-host consumer
binding. Keep those roles explicit: source builds the package, npm transports
it, and the installed Nx plugin activates it.

## Routing Change Contract

If a docs cleanup changes router topology (`AGENTS.md` placement, additions, removals, replacements):

1. Update [[docs/projects/_archive/agent-readiness/AGENTS_COVERAGE_MATRIX]].
2. Add a dated addendum entry in
   [[docs/projects/_archive/agent-readiness/FINAL_REPORT]].
3. Update any affected pointers in root/scoped `AGENTS.md` files.

Do not land router changes without all three updates.
