import { module } from "../module.js";

/** Returns the request-local catalog resolution prepared by module middleware. */
export const resolve = module.resolve.effect(function* ({ context, input }) {
  const resolved = yield* context.currentCatalog(input.placement === true);
  if (resolved._tag === "Rejected") return resolved;
  const result = { _tag: resolved._tag, catalog: resolved.catalog };
  if (!input.placement) return result;
  const { placementIssues } = yield* resolved.sources;
  return placementIssues.length > 0 ? { ...result, placementIssues } : result;
});
