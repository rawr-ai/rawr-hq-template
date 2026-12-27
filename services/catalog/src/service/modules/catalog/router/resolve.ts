import { module } from "../module.js";

/** Returns the request-local catalog resolution prepared by module middleware. */
export const resolve = module.resolve.effect(function* ({ context, input }) {
  const resolved = yield* context.currentCatalog(input.placement === true);
  if (resolved._tag === "Rejected") return resolved;
  const placement = input.placement ? (yield* resolved.sources).placement : {};
  return { _tag: resolved._tag, catalog: resolved.catalog, ...placement };
});
