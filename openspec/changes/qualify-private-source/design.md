## Context

In CIM at `c33dd8e`, the native Raycast build and tests pass. Habitat 0.29.1 reports three unowned modules. The private command has no reusable package surface. Its source belongs to one application, while the existing `habitat` project runs the local rule.

## Goals / Non-Goals

Qualify exact private modules and their production references. Leave ordinary discovery, existing version-three declarations, packaged kinds, host selection and release scheduling intact. Public definitions shared across hosts are out of scope.

## Decisions

### One explicit role

Keep the existing version-three `manager_tools` document and its repository scopes. The new literal is explicit and an older parser rejects it. No existing valid scope changes meaning. Add this scope and cover the source tree and both parent manifests in the existing rule inputs. Preview the changed overlay digest with `bunx --no-install nx generate @habitat-ai/cli:review-policy --dry-run`, then review and record it through the same generator. Each later member change requires a fresh review.

```toml
[[scopes]]
name = "command_source"
root = "extensions/raycast/src"
kind = "directory"
mode = "closed"
sourceRole = "private"
required = ["accounts.ts", "switch-account.tsx", "usage.ts"]
```

A private application can contain a closed tool fixture. Inferring runtime authority from an unmarked scope would promote that fixture when its repository marker disappears. Only an explicit private role supplies this authority. Never promote the checker to source owner or repeat the project name in the scope.

### Two observations

1. Catalog admits the adjacent local overlay, validates exact membership against the shared live inventory and reads the immediate parent manifests. The parent must declare a named Nx application and a named private package without a package face. Keep the names independent. Reject ambiguity and reserved locations before granting any files. On successful `resolve --placement`, extend the closed result schema with optional `privateSources` rows containing the derived Nx name, project root and sorted workspace-relative members. Omit the field when empty and on ordinary discovery. This is a read-only projection of the admitted scope. No additional discovery or consumer-provided identity list.
2. The existing uncached full-check executor (`apps/habitat/src/executors/verify-checks.ts`) already calls `readCatalog(root, { placement: true })`. Compare each derived pair with `context.projectGraph.nodes` before the verifier receipt. Require one matching application node at the root, even when excluded from the task graph. Never call Nx from Catalog or inference, create a second graph, or append a required target. Standalone placement proves only the declaration. Focused checks make no workspace claim.

### Close both directions

Keep exact private membership separate from the generic production owner map. Read those members as production callers. Compare resolved targets with caller ownership before the `origins.has` shortcut. Reject private targets from other production owners and private imports of repository tools or tests. Keep ordinary project direction with native dependency law.

Today `placement.ts` skips unregistered roots and assigns `checkEntries = false` to compatibility-only roots outside reserved locations. In `package-entries.ts` this skips module declarations. Validate the private parent directly in both cases. Check entry fields before output exclusions. Retain existing module and command checks for the workspace root and selected or reserved production packages. Reject a checked entry targeting a private member. This does not audit unrelated unregistered manifests such as `tools/bridge/package.json`.

A bare package name alone cannot prove a local destination. A TypeScript alias resolving to a private file must fail for a foreign caller. A `#` redirect to a bare subpath can instead require installed resolution. CIM currently uses neither such a redirect nor a package self-reference. If a future edge needs installed resolution, CIM can verify its destination or refuse the unsupported ambiguity. A dependency resolved elsewhere remains distinct even when its name matches. Catalog does not load installed packages.

CIM checks repository callers separately. Its two local unit tests import helpers. Its build test imports the map verifier. The scripts compare bytes and execute the built command in a fixture. None needs a source import. Resolve actual targets to reject a script alias and a foreign test alias while keeping test files out of Catalog’s production scan.

### Proof retained by CIM

Full or portable selection must actually run the native build and both postbuild verifiers. Check command identity, mode, assets, exact map membership and source contents, fixture load and behavior, and the approved digest for installed comparisons. Derive the union of verified map sources for all selected commands of this project, normalize to canonical workspace paths and compare with the matching resolved member set from the same reviewed revision. Fail selected proof on missing evidence. Keep the independent native expectation per command. A shared helper may occur in several maps. Count it once in the union. A duplicate within one map still fails.

Add an unused `sweep.ts` to disk and the scope. Placement can pass and the old three-file map can still satisfy its independent expectation. The union comparison must fail. A missing, disconnected or inert build or postbuild must also fail despite green task names. Host-only runs still validate placement and schedule zero Raycast tasks.

## Risks / Trade-offs

A successful static check cannot prove execution or arbitrary dynamic imports. Report these limits separately. Recheck canonical files and manifests on warm runs. Changing the rule or its coverage requires renewed policy review. Remove the scope and its source together to roll back. Leaving source behind must restore the missing-owner finding.
