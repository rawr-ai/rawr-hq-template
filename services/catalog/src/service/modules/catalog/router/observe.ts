import { Effect } from "effect";
import {
  type ExecutableCheckApplication,
  isCompatibilityRule,
  selectCheckApplications,
} from "../model/policy/check.js";
import {
  isHabitatStructureApplication,
  makeStructureUniverse,
  planStructureEvaluation,
  type StructureUniverse,
} from "../model/policy/structure.js";
import { module } from "../module.js";
import { prepareGritSubjects, requiresSourceInventory, structureObserver } from "./check.js";

const digest = (bytes: Uint8Array) =>
  Effect.tryPromise(async () => {
    const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  });

/** Share source reads within this request while preserving each selection's ordered digest. */
export const observe = module.observe.effect(function* ({ context, input }) {
  if (input.length === 0) return [];
  const resolved = yield* context.currentCatalog(false);
  if (resolved._tag === "Rejected") return input.map(() => null);
  const selections = input.map((selectors) =>
    selectCheckApplications(resolved.catalog, { selectors })
  );
  if (!selections.some((selection) => selection.ok)) return input.map(() => null);
  const sources = yield* resolved.sources;
  if (sources.kind !== "ready") return input.map(() => null);

  const hashes = new Map<string, string | null>();
  const observeStructure = structureObserver(context);
  let universe: StructureUniverse | undefined;
  const observeApplication = Effect.fnUntraced(function* (app: ExecutableCheckApplication) {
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
      return [
        identity,
        "structure",
        [...observed.kinds].map(([path, kind]) => [
          path,
          kind,
          plan.universe.trackedNonFilePaths.has(path),
        ]),
      ] as const;
    }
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
      if (hash === undefined) {
        const result = yield* Effect.result(
          Effect.flatMap(context.fileSystem.readFile(key), digest)
        );
        hash = result._tag === "Success" ? result.success : null;
        hashes.set(key, hash);
      }
      if (hash === null) return null;
      files.push([context.path.relative(context.workspaceRoot, key), subject.kind, hash]);
    }
    return [identity, prepared.kind, files] as const;
  });

  // Selection returns the original application objects in check order. Remember failures too.
  const observations = new Map<
    ExecutableCheckApplication,
    Effect.Success<ReturnType<typeof observeApplication>>
  >();
  return yield* Effect.forEach(selections, (selection) =>
    Effect.gen(function* () {
      if (!selection.ok) return null;
      const records = [];
      for (const app of selection.applications) {
        if (!isHabitatStructureApplication(app) && !requiresSourceInventory(app)) continue;
        let record = observations.get(app);
        if (record === undefined) {
          record = yield* observeApplication(app);
          observations.set(app, record);
        }
        if (record === null) return null;
        records.push(record);
      }
      if (!records.length) return null;
      const result = yield* Effect.result(
        digest(new TextEncoder().encode(JSON.stringify(records)))
      );
      return result._tag === "Success" ? result.success : null;
    })
  );
});
