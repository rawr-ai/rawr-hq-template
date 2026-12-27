## Context

In CIM at `c33dd8e`, the native Raycast build and tests pass. Habitat 0.29.1 reports three unowned modules. The private command has no reusable package surface. Its source belongs to one application, while the existing `habitat` project runs the local rule.

## Goals / Non-Goals

Qualify exact private modules and their production references. Leave ordinary discovery, version-three documents, packaged kinds, host selection and release scheduling intact. Public definitions shared across hosts are out of scope.

## Decisions

### One explicit role

Upgrade the existing enforced `manager_tools` structure document to version four, keeping its repository scopes. Add this scope and cover the source tree and both parent manifests in the existing rule inputs. Refresh the existing policy review.

```toml
schemaVersion = 4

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

1. Catalog admits the adjacent local overlay, validates exact membership against the shared live inventory and reads the immediate parent manifests. The parent must declare a named Nx application and a named private package without a package face. Keep the names independent. Reject ambiguity and reserved locations before granting any files. Return the derived project name and root with successful explicit placement through the existing resolve contract. No additional discovery or consumer-provided identity list.
2. The existing uncached full-check executor (`apps/habitat/src/executors/verify-checks.ts`) already calls `readCatalog(root, { placement: true })`. Compare each derived pair with `context.projectGraph.nodes` before the verifier receipt. Require one matching application node at the root, even when excluded from the task graph. Never call Nx from Catalog or inference, create a second graph, or append a required target. Standalone placement proves only the declaration. Focused checks make no workspace claim.

### Close both directions

Keep exact private membership separate from the generic production owner map. Read those members as production callers. Compare resolved targets with caller ownership before the `origins.has` shortcut. Reject private targets from other production owners and private imports of repository tools or tests. Keep ordinary project direction with native dependency law.

Today `placement.ts` skips unregistered roots and assigns `checkEntries = false` to compatibility-only roots outside reserved locations. In `package-entries.ts` this skips module declarations. Validate the private parent directly in both cases. Check entry fields before output exclusions. A workspace package cannot expose private members either. Reserve the declared package name and its slash-delimited subpaths against foreign production imports, even without an exports map. Reject duplicate private package names. This conservative spelling check can conflict with an unrelated dependency of the same name. Do not infer arbitrary installed loader behavior.

CIM checks repository callers separately. Its two local unit tests import helpers. Its build test imports the map verifier. The scripts compare bytes and execute the built command in a fixture. None needs a source import. Resolve actual targets to reject a script alias and a foreign test alias while keeping test files out of Catalog’s production scan.

### Proof retained by CIM

Full or portable selection must actually run the native build and both postbuild verifiers. Check command identity, mode, assets, exact map membership and source contents, fixture load and behavior, and the approved digest for installed comparisons. Derive the union of verified map sources for all selected commands of this project, normalize to canonical workspace paths and compare with the reviewed private set. Keep the independent native expectation per command. A shared helper may occur in several maps. Count it once in the union. A duplicate within one map still fails.

Add an unused `sweep.ts` to disk and the scope. Placement can pass and the old three-file map can still satisfy its independent expectation. The union comparison must fail. A missing, disconnected or inert build or postbuild must also fail despite green task names. Host-only runs still validate placement and schedule zero Raycast tasks.

## Risks / Trade-offs

A successful static check cannot prove execution or arbitrary dynamic imports. Report these limits separately. Recheck canonical files and manifests on warm runs. Changing the rule or its coverage requires renewed policy review. Remove the scope and its source together to roll back. Leaving source behind must restore the missing-owner finding.
