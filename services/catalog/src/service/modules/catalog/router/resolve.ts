import { withClosedDirectoryPaths } from "../model/policy/catalog.js";
import { isSourceModule } from "../model/policy/repository-paths.js";
import { closedDirectoryPaths, isHabitatStructureApplication } from "../model/policy/structure.js";
import { module } from "../module.js";

/** Returns the request-local catalog resolution prepared by module middleware. */
export const resolve = module.resolve.effect(function* ({ context, input }) {
  const resolved = yield* context.currentCatalog(input.placement === true);
  if (resolved._tag === "Rejected") return resolved;
  const pathsByRule = new Map<string, string[]>();
  for (const rule of resolved.catalog.compatibility.rules) {
    if (!isHabitatStructureApplication(rule)) continue;
    const prepared = yield* resolved.structure(rule);
    // Keep failed rules addressable so check can report their admission diagnostics.
    if (prepared.kind === "failed") continue;
    const paths = closedDirectoryPaths(prepared.value);
    if (paths.length) pathsByRule.set(rule.ruleId, paths);
  }
  const result = {
    _tag: resolved._tag,
    catalog: withClosedDirectoryPaths(resolved.catalog, pathsByRule),
  };
  if (!input.placement) return result;
  const sources = yield* resolved.sources;
  if (sources.kind !== "ready" || sources.placement.placementIssues)
    return { ...result, ...sources.placement };
  return {
    ...result,
    // An indexed link can be a regular file or directory in the working tree.
    sourceCandidates: sources.inventory.paths.filter(isSourceModule),
    ...(sources.privateSources.length ? { privateSources: sources.privateSources } : {}),
  };
});
