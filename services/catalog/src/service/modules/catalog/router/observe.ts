import { Effect } from "effect";
import { isCompatibilityRule, selectCheckApplications } from "../model/policy/check.js";
import {
  isHabitatStructureApplication,
  makeStructureUniverse,
  planStructureEvaluation,
  type StructureUniverse,
} from "../model/policy/structure.js";
import { module } from "../module.js";
import { prepareGritSubjects, requiresSourceInventory, structureObserver } from "./check.js";

const digest = (bytes: Uint8Array) =>
  Effect.result(
    Effect.tryPromise(async () => {
      const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
      return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    })
  );

/** Fingerprint the Git-derived portion of one selection without running its programs. */
export const observe = module.observe.effect(function* ({ context, input }) {
  const resolved = yield* context.currentCatalog(false);
  if (resolved._tag === "Rejected") return null;
  const selection = selectCheckApplications(resolved.catalog, { selectors: input });
  if (!selection.ok) return null;
  const sources = yield* resolved.sources;
  if (sources.kind !== "ready") return null;
  const hashes = new Map<string, string>();
  const records = [];
  const observeStructure = structureObserver(context);
  let universe: StructureUniverse | undefined;
  for (const app of selection.applications) {
    const identity = [
      app.ownerProject,
      isCompatibilityRule(app) ? null : app.instanceId,
      app.ruleId,
    ];
    if (isHabitatStructureApplication(app)) {
      const admitted = yield* resolved.structure(app);
      if (admitted.kind === "failed") return null;
      universe ??= makeStructureUniverse(sources.inventory);
      const plan = planStructureEvaluation(admitted.value, universe);
      const observed = yield* observeStructure(plan);
      if (observed.kind === "failed") return null;
      // A tracked non-file changes the effective root kind even when the disk kind is unchanged.
      records.push([
        identity,
        "structure",
        [...observed.kinds].map(([path, kind]) => [
          path,
          kind,
          plan.universe.trackedNonFilePaths.has(path),
        ]),
      ]);
      continue;
    }
    if (!requiresSourceInventory(app)) continue;
    const prepared = yield* prepareGritSubjects(
      app,
      context.workspaceRoot,
      context.fileSystem,
      context.path,
      sources.inventory
    );
    if (prepared.kind === "failed") return null;
    const files = [];
    for (const subject of prepared.kind === "ready" ? prepared.subjects : []) {
      // A mixed direct directory is enumerated by the native runner.
      if (subject.kind !== "file") return null;
      const key = subject.absolutePath;
      let hash = hashes.get(key);
      if (!hash) {
        const bytes = yield* Effect.result(context.fileSystem.readFile(key));
        if (bytes._tag === "Failure") return null;
        const result = yield* digest(bytes.success);
        if (result._tag === "Failure") return null;
        hash = result.success;
        hashes.set(key, hash);
      }
      files.push([context.path.relative(context.workspaceRoot, key), subject.kind, hash]);
    }
    records.push([identity, prepared.kind, files]);
  }
  if (!records.length) return null;
  const result = yield* digest(new TextEncoder().encode(JSON.stringify(records)));
  return result._tag === "Success" ? result.success : null;
});
