import {
  type RuleEvaluationFinding,
  type RuleEvaluationProgramResult,
  type RuleEvaluationRequest,
  type RuleEvaluationSubject,
  scopedSubjectPath,
} from "@habitat-ai/resource-rule-evaluation";
import type { SourceInventoryResult } from "@habitat-ai/resource-source-inventory";
import { Effect, type FileSystem, type Path, type PlatformError, Result } from "effect";
import picomatch from "picomatch";
import type { StructurePreparation } from "../middleware/structure.js";
import {
  type CatalogIssue,
  MAX_ROOT_PATTERN_ACQUISITION_COMMAND_LINE_UNITS,
  MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS,
} from "../model/dto/catalog.js";
import type {
  CheckApplicationReport,
  CheckCatalogResult,
  CheckSelectionIssue,
} from "../model/dto/check.js";
import {
  completedCheck,
  type ExecutableCheckApplication,
  evaluatedApplication,
  evaluatedStructureApplication,
  extractGritProgram,
  failedApplication,
  failedStructureApplication,
  type GritCheckApplication,
  isCompatibilityRule,
  isFullCheck,
  notApplicableApplication,
  selectCheckApplications,
} from "../model/policy/check.js";
import { excludedRepositoryDirectorySegments } from "../model/policy/repository-paths.js";
import {
  evaluateStructurePlan,
  isHabitatStructureApplication,
  makeStructureUniverse,
  planStructureEvaluation,
  type StructureEvaluationPlan,
  type StructureRootKind,
  type StructureUniverse,
  structureChildObservationPaths,
} from "../model/policy/structure.js";
import { module } from "../module.js";

const compatibilityProtectedRoots = [".habitat/cache/patterns"];
const ROOT_PATTERN_PICOMATCH_OPTIONS: Readonly<picomatch.PicomatchOptions> = Object.freeze({
  contains: false,
  dot: true,
  nonegate: true,
  strictBrackets: true,
  strictSlashes: true,
});
const COMPATIBILITY_COVERAGE_PICOMATCH_OPTIONS: Readonly<picomatch.PicomatchOptions> =
  Object.freeze({
    contains: false,
    dot: false,
    nonegate: true,
    strictBrackets: true,
    strictSlashes: true,
  });

type CheckApplicationPreparation =
  | { readonly kind: "grit"; readonly application: GritCheckApplication }
  | { readonly kind: "structure"; readonly preparation: StructurePreparation };
type ReadyGritEvaluation = {
  readonly applicationIndex: number;
  readonly application: GritCheckApplication;
  readonly programId: string;
  readonly program: string;
  readonly batch: Pick<RuleEvaluationRequest, "subjects" | "workspaceRoot">;
};
type SourceInventoryPreparation =
  | { readonly kind: "not-required" }
  | { readonly kind: "failed"; readonly detail: string }
  | {
      readonly kind: "ready";
      readonly inventory: SourceInventoryResult;
      readonly universe: ReturnType<typeof makeStructureUniverse>;
    };
type StructureRootObservationFailure = {
  readonly ok: false;
  readonly detail: string;
};
type StructureRootObservation =
  | { readonly ok: true; readonly kind: StructureRootKind | "missing" }
  | StructureRootObservationFailure;
type StructureObservationPreparation =
  | {
      readonly kind: "ready";
      readonly kinds: Map<string, StructureRootKind | "missing">;
    }
  | { readonly kind: "failed"; readonly detail: string };

/** Share live path observations across the structure plans in one request. */
function structureObserver(context: {
  workspaceRoot: string;
  fileSystem: FileSystem.FileSystem;
  path: Path.Path;
}) {
  const observedKinds = new Map<string, StructureRootObservation>();
  const observeStructurePathKind = (relativePath: string) =>
    Effect.gen(function* () {
      const absolutePath = context.path.resolve(context.workspaceRoot, relativePath);
      const linkAttempt = yield* Effect.result(context.fileSystem.readLink(absolutePath));
      if (linkAttempt._tag === "Success") {
        return { ok: true, kind: "other" } satisfies StructureRootObservation;
      }
      if (isNotFound(linkAttempt.failure) || hasExactCauseCode(linkAttempt.failure, "ENOTDIR")) {
        return { ok: true, kind: "missing" } satisfies StructureRootObservation;
      }
      if (!hasExactCauseCode(linkAttempt.failure, "EINVAL")) {
        return {
          ok: false,
          detail: `Unable to inspect structure path "${relativePath || "."}".`,
        } satisfies StructureRootObservation;
      }
      const statAttempt = yield* Effect.result(context.fileSystem.stat(absolutePath));
      if (statAttempt._tag === "Failure") {
        if (isNotFound(statAttempt.failure) || hasExactCauseCode(statAttempt.failure, "ENOTDIR")) {
          return { ok: true, kind: "missing" } satisfies StructureRootObservation;
        }
        return {
          ok: false,
          detail: `Unable to inspect structure path "${relativePath || "."}".`,
        } satisfies StructureRootObservation;
      }
      const kind: StructureRootKind =
        statAttempt.success.type === "Directory"
          ? "directory"
          : statAttempt.success.type === "File"
            ? "file"
            : "other";
      return { ok: true, kind } satisfies StructureRootObservation;
    });
  const prepareStructureObservations = (
    relativePaths: readonly string[],
    kinds: Map<string, StructureRootKind | "missing">
  ) =>
    Effect.gen(function* () {
      for (const relativePath of relativePaths) {
        let observation = observedKinds.get(relativePath);
        if (observation === undefined) {
          observation = yield* observeStructurePathKind(relativePath);
          observedKinds.set(relativePath, observation);
        }
        if (!observation.ok) {
          return {
            kind: "failed",
            detail: observation.detail,
          } satisfies StructureObservationPreparation;
        }
        kinds.set(relativePath, observation.kind);
      }
      return { kind: "ready", kinds } satisfies StructureObservationPreparation;
    });

  return (plan: StructureEvaluationPlan) =>
    Effect.gen(function* () {
      const roots = yield* prepareStructureObservations(plan.rootObservationPaths, new Map());
      if (roots.kind === "failed") return roots;
      return yield* prepareStructureObservations(
        structureChildObservationPaths(plan, roots.kinds),
        roots.kinds
      );
    });
}

/** Selects and evaluates every application admitted by the request-local catalog. */
export const check = module.check.effect(function* ({ context, input }) {
  const full = isFullCheck(input);
  const resolved = yield* context.currentCatalog(full);
  if (resolved._tag === "Rejected") {
    return catalogRejected(resolved.issues);
  }

  const selection = selectCheckApplications(resolved.catalog, input);
  if (!selection.ok) {
    return selectionRejected(selection.issues);
  }

  const observeStructure = structureObserver(context);
  const preparations: CheckApplicationPreparation[] = [];
  for (const application of selection.applications) {
    if (!isHabitatStructureApplication(application)) {
      preparations.push({ kind: "grit", application });
      continue;
    }
    preparations.push({ kind: "structure", preparation: yield* resolved.structure(application) });
  }

  const needsInventory =
    full ||
    preparations.some(
      (prepared) =>
        (prepared.kind === "structure" &&
          prepared.preparation.kind === "admitted" &&
          prepared.preparation.value.scopes.length > 0) ||
        (prepared.kind === "grit" && requiresSourceInventory(prepared.application))
    );
  const sources = needsInventory ? yield* resolved.sources : undefined;
  const inventoryPreparation: SourceInventoryPreparation =
    sources?.kind === "ready"
      ? { ...sources, universe: makeStructureUniverse(sources.inventory) }
      : (sources ?? { kind: "not-required" });

  const reports: Array<CheckApplicationReport | undefined> = new Array(preparations.length);
  const readyGritEvaluations: ReadyGritEvaluation[] = [];
  for (const [applicationIndex, prepared] of preparations.entries()) {
    if (prepared.kind === "structure") {
      if (prepared.preparation.kind === "failed") {
        reports[applicationIndex] = prepared.preparation.report;
        continue;
      }
      const admitted = prepared.preparation.value;
      const application = admitted.application;
      if (admitted.scopes.length === 0) {
        reports[applicationIndex] = evaluatedStructureApplication(application, []);
        continue;
      }
      if (inventoryPreparation.kind === "failed") {
        reports[applicationIndex] = failedStructureApplication(
          application,
          "InventoryFailed",
          inventoryPreparation.detail
        );
        continue;
      }
      if (inventoryPreparation.kind === "not-required") {
        return yield* Effect.die(
          new Error("Structure inventory was not prepared for an admitted bound scope.")
        );
      }

      const plan = planStructureEvaluation(admitted, inventoryPreparation.universe);
      const observations = yield* observeStructure(plan);
      if (observations.kind === "failed") {
        reports[applicationIndex] = failedStructureApplication(
          application,
          "StructureObservationFailed",
          observations.detail
        );
        continue;
      }
      reports[applicationIndex] = evaluatedStructureApplication(
        application,
        evaluateStructurePlan(plan, observations.kinds)
      );
      continue;
    }

    const application = prepared.application;
    const patternAttempt = yield* Effect.result(
      context.fileSystem.readFileString(application.runner.pattern.absolutePath)
    );
    if (patternAttempt._tag === "Failure") {
      reports[applicationIndex] = failedApplication(
        application,
        "PatternReadFailed",
        `Unable to read pattern asset "${application.runner.pattern.relativePath}".`
      );
      continue;
    }

    const program = extractGritProgram(patternAttempt.success);
    if (!program.ok) {
      reports[applicationIndex] = failedApplication(application, "PatternInvalid", program.detail);
      continue;
    }

    if (requiresSourceInventory(application) && inventoryPreparation.kind === "failed") {
      reports[applicationIndex] = failedApplication(
        application,
        "SetupFailed",
        inventoryPreparation.detail
      );
      continue;
    }
    if (requiresSourceInventory(application) && inventoryPreparation.kind === "not-required") {
      return yield* Effect.die(
        new Error("Source inventory was not prepared for Grit acquisition.")
      );
    }

    const subjectPreparation = yield* prepareGritSubjects(
      application,
      context.workspaceRoot,
      context.fileSystem,
      context.path,
      inventoryPreparation.kind === "ready" ? inventoryPreparation.inventory : undefined
    );
    if (subjectPreparation.kind === "failed") {
      reports[applicationIndex] = failedApplication(
        application,
        "SetupFailed",
        subjectPreparation.detail
      );
      continue;
    }
    if (subjectPreparation.kind === "not-applicable") {
      if (!isCompatibilityRule(application)) {
        return yield* Effect.die(
          new Error("Version-three Grit applications cannot be not applicable.")
        );
      }
      reports[applicationIndex] = notApplicableApplication(application);
      continue;
    }
    const { subjects, workspaceRoot } = subjectPreparation;
    readyGritEvaluations.push({
      applicationIndex,
      application,
      programId: `application-${applicationIndex}`,
      program: program.program,
      batch: {
        subjects,
        ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
      },
    });
  }

  for (const evaluations of groupGritEvaluations(readyGritEvaluations)) {
    const first = evaluations[0];
    if (first === undefined) {
      return yield* Effect.die(new Error("A Grit evaluation group must not be empty."));
    }
    const evaluation = yield* Effect.result(
      context.ruleEvaluation.evaluate({
        programs: evaluations.map(({ programId, program }) => ({ id: programId, program })),
        ...first.batch,
      })
    );
    if (evaluation._tag === "Failure") {
      for (const prepared of evaluations) {
        reports[prepared.applicationIndex] = failedApplication(
          prepared.application,
          evaluation.failure.reason,
          evaluation.failure.detail
        );
      }
      continue;
    }

    const resultMismatch = evaluationResultMismatch(evaluations, evaluation.success.results);
    if (resultMismatch !== undefined) {
      for (const prepared of evaluations) {
        reports[prepared.applicationIndex] = failedApplication(
          prepared.application,
          "InvalidOutput",
          resultMismatch
        );
      }
      continue;
    }
    const results = indexEvaluationResults(evaluation.success.results);

    for (const prepared of evaluations) {
      const result = results.get(prepared.programId);
      if (result === undefined) {
        return yield* Effect.die(
          new Error(`Validated evaluation result '${prepared.programId}' is absent.`)
        );
      }
      const normalized = normalizeFindings(
        result.findings,
        prepared.batch.subjects,
        context.workspaceRoot,
        context.path
      );
      reports[prepared.applicationIndex] = normalized.ok
        ? evaluatedApplication(prepared.application, normalized.findings)
        : failedApplication(prepared.application, "FindingPathInvalid", normalized.detail);
    }
  }

  const completedReports: CheckApplicationReport[] = [];
  for (const [applicationIndex, report] of reports.entries()) {
    if (report === undefined) {
      return yield* Effect.die(
        new Error(`Habitat check produced no report for application ${applicationIndex}.`)
      );
    }
    completedReports.push(report);
  }
  return completedCheck(completedReports, sources?.placement);
});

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
  // Only inventory-dependent applications pay for (or fail with) the shared Git read.
  const sources = yield* Effect.cached(resolved.sources);
  const encoder = new TextEncoder();
  const hashes = new Map<string, string | null>();
  // Encoded local paths and pack tuples cannot collide with each other or absolute file keys.
  const hashInput = Effect.fnUntraced(function* (key: string, text?: string) {
    const known = hashes.get(key);
    if (known !== undefined) return known;
    const bytes =
      text === undefined ? context.fileSystem.readFile(key) : Effect.succeed(encoder.encode(text));
    const result = yield* Effect.result(Effect.flatMap(bytes, digest));
    const hash = result._tag === "Success" ? result.success : null;
    hashes.set(key, hash);
    return hash;
  });
  const observeStructure = structureObserver(context);
  let universe: StructureUniverse | undefined;
  const observeApplication = Effect.fnUntraced(function* (app: ExecutableCheckApplication) {
    const authority = [];
    for (const [origin, text] of resolved.authority(app)) {
      if (text === undefined) return null;
      const hash = yield* hashInput(JSON.stringify(origin), text);
      if (hash === null) return null;
      authority.push([origin, hash]);
    }
    const identity = [
      app.ownerProject,
      isCompatibilityRule(app) ? null : app.instanceId,
      app.ruleId,
    ];
    if (isHabitatStructureApplication(app)) {
      const source = yield* sources;
      if (source.kind !== "ready") return null;
      const admitted = yield* resolved.structure(app);
      if (admitted.kind === "failed") return null;
      const asset = app.runner.structure;
      if (asset.provenance.kind === "local") {
        const hash = yield* hashInput(JSON.stringify(asset.relativePath), admitted.text);
        if (hash === null) return null;
        authority.push([asset.relativePath, hash]);
      }
      universe ??= makeStructureUniverse(source.inventory);
      const plan = planStructureEvaluation(admitted.value, universe);
      const observed = yield* observeStructure(plan);
      if (observed.kind === "failed") return null;
      // A tracked non-file changes the effective root kind even when the disk kind is unchanged.
      return [
        identity,
        authority,
        "structure",
        [...observed.kinds].map(([path, kind]) => [
          path,
          kind,
          plan.universe.trackedNonFilePaths.has(path),
        ]),
      ] as const;
    }
    // Execution reads the pattern before deciding whether coverage matches any files.
    const asset = app.runner.pattern;
    if (asset.provenance.kind === "local") {
      const hash = yield* hashInput(asset.absolutePath);
      if (hash === null) return null;
      authority.push([asset.relativePath, hash]);
    }
    const source = requiresSourceInventory(app) ? yield* sources : undefined;
    if (source?.kind === "failed") return null;
    const prepared = yield* prepareGritSubjects(
      app,
      context.workspaceRoot,
      context.fileSystem,
      context.path,
      source?.inventory
    );
    if (prepared.kind === "failed") return null;
    const files = [];
    for (const subject of prepared.kind === "ready" ? prepared.subjects : []) {
      // A mixed direct directory is enumerated by the native runner.
      if (subject.kind !== "file") return null;
      const key = subject.absolutePath;
      const hash = yield* hashInput(key);
      if (hash === null) return null;
      files.push([
        toRepositoryPath(context.path.relative(context.workspaceRoot, key), context.path.sep),
        subject.kind,
        hash,
      ]);
    }
    return [identity, authority, prepared.kind, files] as const;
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
        let record = observations.get(app);
        if (record === undefined) {
          record = yield* observeApplication(app);
          observations.set(app, record);
        }
        if (record === null) return null;
        records.push(record);
      }
      if (!records.length) return null;
      const result = yield* Effect.result(digest(encoder.encode(JSON.stringify(records))));
      return result._tag === "Success" ? result.success : null;
    })
  );
});

function catalogRejected(issues: readonly CatalogIssue[]): CheckCatalogResult {
  return { _tag: "CatalogRejected", issues: [...issues] };
}

function selectionRejected(issues: readonly CheckSelectionIssue[]): CheckCatalogResult {
  return { _tag: "SelectionRejected", issues: [...issues] };
}

function isNotFound(error: PlatformError.PlatformError): boolean {
  return error.reason._tag === "NotFound";
}

function toRepositoryPath(value: string, separator: string): string {
  return separator === "/" ? value : value.split(separator).join("/");
}

function isContained(root: string, target: string, path: Path.Path): boolean {
  const candidate = path.relative(root, target);
  return (
    candidate === "" ||
    (candidate !== ".." && !candidate.startsWith(`..${path.sep}`) && !path.isAbsolute(candidate))
  );
}

function hasExactCauseCode(error: PlatformError.PlatformError, code: string): boolean {
  const cause = "cause" in error.reason ? error.reason.cause : undefined;
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === code;
}

type GritSubjectPreparation =
  | {
      readonly kind: "ready";
      readonly subjects: readonly RuleEvaluationSubject[];
      readonly workspaceRoot?: string;
    }
  | { readonly kind: "not-applicable" }
  | { readonly kind: "failed"; readonly detail: string };
type GritAcquisitionEntry = GritCheckApplication["runner"]["acquisition"]["entries"][number];
type RootPatternAcquisitionEntry = GritAcquisitionEntry & {
  readonly source: {
    readonly kind: "root-pattern";
    readonly id: string;
    readonly pattern: string;
  };
  readonly kind: "file";
};

function groupGritEvaluations(
  evaluations: readonly ReadyGritEvaluation[]
): readonly (readonly ReadyGritEvaluation[])[] {
  const groups = new Map<string, ReadyGritEvaluation[]>();
  for (const evaluation of evaluations) {
    const key = JSON.stringify(evaluation.batch);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [evaluation]);
    else group.push(evaluation);
  }
  return [...groups.values()];
}

function evaluationResultMismatch(
  evaluations: readonly ReadyGritEvaluation[],
  results: readonly RuleEvaluationProgramResult[]
): string | undefined {
  if (results.length !== evaluations.length) {
    return `Rule evaluator returned ${results.length} program results for ${evaluations.length} requested programs.`;
  }
  const uniqueIds = new Set(results.map(({ programId }) => programId));
  if (uniqueIds.size !== results.length) {
    return "Rule evaluator returned duplicate program result identities.";
  }
  const unexpected = results.find(
    (result, index) => result.programId !== evaluations[index]?.programId
  );
  return unexpected === undefined
    ? undefined
    : "Rule evaluator did not preserve requested program result order and identity.";
}

function indexEvaluationResults(
  results: readonly RuleEvaluationProgramResult[]
): ReadonlyMap<string, RuleEvaluationProgramResult> {
  return new Map(results.map((result) => [result.programId, result]));
}

function prepareGritSubjects(
  application: GritCheckApplication,
  workspaceRoot: string,
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  inventory: SourceInventoryResult | undefined
): Effect.Effect<GritSubjectPreparation, never> {
  if (!isCompatibilityRule(application)) {
    return hasRootPatternEntries(application)
      ? prepareRootPatternSubjects(application, inventory, workspaceRoot, fileSystem, path)
      : Effect.succeed({
          kind: "ready" as const,
          subjects: resolvedSubjects(application, workspaceRoot, path),
        });
  }

  return Effect.gen(function* () {
    if (inventory === undefined) {
      return {
        kind: "failed" as const,
        detail: "Source inventory is unavailable for compatibility exact-path acquisition.",
      };
    }

    const workspaceRealPath = yield* Effect.result(fileSystem.realPath(workspaceRoot));
    if (workspaceRealPath._tag === "Failure") {
      return {
        kind: "failed" as const,
        detail: "Unable to canonicalize the compatibility workspace root.",
      };
    }

    const authority = resolvedSubjects(application, workspaceRoot, path);
    for (const root of authority) {
      const canonical = yield* Effect.result(fileSystem.realPath(root.absolutePath));
      if (canonical._tag === "Failure") {
        return {
          kind: "failed" as const,
          detail: `Unable to canonicalize compatibility acquisition root "${toRepositoryPath(
            path.relative(workspaceRoot, root.absolutePath),
            path.sep
          )}".`,
        };
      }
      const expectedCanonical = path.resolve(
        workspaceRealPath.success,
        path.relative(workspaceRoot, root.absolutePath)
      );
      if (
        canonical.success !== expectedCanonical ||
        !isContained(workspaceRealPath.success, canonical.success, path)
      ) {
        return {
          kind: "failed" as const,
          detail: `Compatibility acquisition root "${toRepositoryPath(
            path.relative(workspaceRoot, root.absolutePath),
            path.sep
          )}" is a symbolic link; compatibility checks accept direct workspace roots only.`,
        };
      }
    }

    const coverageMatchers = Result.try(() =>
      application.coveragePatterns.map((pattern) =>
        picomatch(pattern, COMPATIBILITY_COVERAGE_PICOMATCH_OPTIONS)
      )
    );
    if (coverageMatchers._tag === "Failure") {
      return {
        kind: "failed" as const,
        detail: "Compatibility exact-path acquisition contains an invalid glob.",
      };
    }

    const trackedNonFiles = new Set(inventory.trackedNonFilePaths);
    const candidates: string[] = [];
    for (const relativePath of inventory.paths) {
      if (
        isTrackedNonFileOrDescendant(relativePath, trackedNonFiles) ||
        !coverageMatchers.success.some((matches) => matches(relativePath))
      ) {
        continue;
      }
      const candidate = path.resolve(workspaceRoot, relativePath);
      if (
        isCompatibilityProtectedSubject(candidate, workspaceRoot, path) ||
        !authority.some((root) =>
          root.kind === "file"
            ? candidate === root.absolutePath
            : isContained(root.absolutePath, candidate, path)
        )
      ) {
        continue;
      }
      candidates.push(candidate);
    }

    const subjects: RuleEvaluationSubject[] = [];
    for (const candidate of candidates) {
      const canonical = yield* Effect.result(fileSystem.realPath(candidate));
      if (canonical._tag === "Failure") {
        if (isNotFound(canonical.failure) || hasExactCauseCode(canonical.failure, "ENOTDIR")) {
          continue;
        }
        return {
          kind: "failed" as const,
          detail: `Unable to canonicalize compatibility subject "${toRepositoryPath(
            path.relative(workspaceRoot, candidate),
            path.sep
          )}".`,
        };
      }
      const expectedCanonical = path.resolve(
        workspaceRealPath.success,
        path.relative(workspaceRoot, candidate)
      );
      if (
        canonical.success !== expectedCanonical ||
        !isContained(workspaceRealPath.success, canonical.success, path)
      ) {
        return {
          kind: "failed" as const,
          detail: `Exact coverage selected symbolic link "${toRepositoryPath(
            path.relative(workspaceRoot, candidate),
            path.sep
          )}"; compatibility checks accept regular files only.`,
        };
      }
      const stat = yield* Effect.result(fileSystem.stat(canonical.success));
      if (stat._tag === "Failure") {
        if (isNotFound(stat.failure) || hasExactCauseCode(stat.failure, "ENOTDIR")) continue;
        return {
          kind: "failed" as const,
          detail: `Unable to inspect compatibility subject "${toRepositoryPath(
            path.relative(workspaceRoot, candidate),
            path.sep
          )}".`,
        };
      }
      if (stat.success.type === "File") {
        subjects.push({ absolutePath: candidate, kind: "file" });
      }
    }

    return subjects.length === 0
      ? ({ kind: "not-applicable" as const } satisfies GritSubjectPreparation)
      : ({ kind: "ready" as const, subjects } satisfies GritSubjectPreparation);
  });
}

function isCompatibilityProtectedSubject(
  candidate: string,
  workspaceRoot: string,
  path: Path.Path
): boolean {
  const relative = toRepositoryPath(path.relative(workspaceRoot, candidate), path.sep);
  if (relative.split("/").some((segment) => excludedRepositoryDirectorySegments.has(segment))) {
    return true;
  }
  return compatibilityProtectedRoots.some(
    (root) => relative === root || relative.startsWith(`${root}/`)
  );
}

function resolvedSubjects(
  application: GritCheckApplication,
  workspaceRoot: string,
  path: Path.Path
): readonly RuleEvaluationSubject[] {
  const subjects = new Map<string, RuleEvaluationSubject>();
  for (const entry of application.runner.acquisition.entries) {
    if (isRootPatternEntry(entry)) continue;
    const absolutePath = path.resolve(workspaceRoot, entry.path);
    subjects.set(absolutePath, { absolutePath, kind: entry.kind });
  }
  return [...subjects.values()].sort((left, right) =>
    left.absolutePath < right.absolutePath ? -1 : left.absolutePath > right.absolutePath ? 1 : 0
  );
}

function hasRootPatternEntries(application: GritCheckApplication): boolean {
  return application.runner.acquisition.entries.some(isRootPatternEntry);
}

function requiresSourceInventory(application: GritCheckApplication): boolean {
  return isCompatibilityRule(application) || hasRootPatternEntries(application);
}

function isRootPatternEntry(entry: GritAcquisitionEntry): entry is RootPatternAcquisitionEntry {
  return "source" in entry && entry.source.kind === "root-pattern";
}

function prepareRootPatternSubjects(
  application: GritCheckApplication,
  inventory: SourceInventoryResult | undefined,
  workspaceRoot: string,
  fileSystem: FileSystem.FileSystem,
  path: Path.Path
): Effect.Effect<GritSubjectPreparation, never> {
  return Effect.gen(function* () {
    if (inventory === undefined) {
      return {
        kind: "failed" as const,
        detail: "Source inventory is unavailable for root-pattern acquisition.",
      };
    }

    const patternEntries = application.runner.acquisition.entries.filter(isRootPatternEntry);
    const matchers = Result.try(() =>
      patternEntries.map((entry) => picomatch(entry.path, ROOT_PATTERN_PICOMATCH_OPTIONS))
    );
    if (matchers._tag === "Failure") {
      return {
        kind: "failed" as const,
        detail: "Resolved root-pattern acquisition contains an invalid glob.",
      };
    }

    const direct = resolvedSubjects(application, workspaceRoot, path);
    // Grit applies ignore rules while walking a directory. Keep the entire union in
    // its original namespace so a scoped spelling cannot change that traversal.
    const scope = direct.some((subject) => subject.kind === "directory")
      ? undefined
      : workspaceRoot;
    const subjects = new Map<string, RuleEvaluationSubject>();
    let commandLineUnits = 0;
    function addSubject(subject: RuleEvaluationSubject): string | undefined {
      if (subjects.has(subject.absolutePath)) return;
      if (subjects.size >= MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS) {
        return `Root-pattern acquisition produced more than ${MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS} final subjects.`;
      }
      const argument =
        scope === undefined
          ? subject.absolutePath
          : scopedSubjectPath(scope, subject.absolutePath, path);
      if (argument === undefined) {
        return "Root-pattern acquisition could not scope a subject to the workspace.";
      }
      commandLineUnits += quotedCommandLineArgumentUnits(argument);
      if (commandLineUnits > MAX_ROOT_PATTERN_ACQUISITION_COMMAND_LINE_UNITS) {
        return `Root-pattern acquisition final subjects exceed the ${MAX_ROOT_PATTERN_ACQUISITION_COMMAND_LINE_UNITS} UTF-16 code-unit command-line contribution limit.`;
      }
      subjects.set(subject.absolutePath, subject);
    }
    for (const subject of direct) {
      const detail = addSubject(subject);
      if (detail !== undefined) return { kind: "failed" as const, detail };
    }

    const trackedNonFiles = new Set(inventory.trackedNonFilePaths);
    const candidates: string[] = [];
    for (const candidate of inventory.paths) {
      if (
        isTrackedNonFileOrDescendant(candidate, trackedNonFiles) ||
        !matchers.success.some((matches) => matches(candidate))
      ) {
        continue;
      }
      const absolutePath = path.resolve(workspaceRoot, candidate);
      if (subjects.has(absolutePath)) continue;
      candidates.push(candidate);
      if (candidates.length > MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS) {
        return {
          kind: "failed" as const,
          detail: `Root-pattern acquisition matched more than ${MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS} inventory paths before filesystem qualification.`,
        };
      }
    }
    const workspaceRealPath = yield* Effect.result(fileSystem.realPath(workspaceRoot));
    if (workspaceRealPath._tag === "Failure") {
      return {
        kind: "failed" as const,
        detail: "Unable to canonicalize the root-pattern workspace root.",
      };
    }

    for (const relativePath of candidates) {
      const absolutePath = path.resolve(workspaceRoot, relativePath);
      const linkAttempt = yield* Effect.result(fileSystem.readLink(absolutePath));
      if (linkAttempt._tag === "Success") continue;
      if (isNotFound(linkAttempt.failure) || hasExactCauseCode(linkAttempt.failure, "ENOTDIR")) {
        continue;
      }
      if (!hasExactCauseCode(linkAttempt.failure, "EINVAL")) {
        return {
          kind: "failed" as const,
          detail: `Unable to inspect root-pattern subject "${relativePath}".`,
        };
      }

      const canonical = yield* Effect.result(fileSystem.realPath(absolutePath));
      if (canonical._tag === "Failure") {
        if (isNotFound(canonical.failure) || hasExactCauseCode(canonical.failure, "ENOTDIR")) {
          continue;
        }
        return {
          kind: "failed" as const,
          detail: `Unable to canonicalize root-pattern subject "${relativePath}".`,
        };
      }
      const expectedCanonical = path.resolve(workspaceRealPath.success, relativePath);
      if (
        canonical.success !== expectedCanonical ||
        !isContained(workspaceRealPath.success, canonical.success, path)
      ) {
        continue;
      }

      const statAttempt = yield* Effect.result(fileSystem.stat(canonical.success));
      if (statAttempt._tag === "Failure") {
        if (isNotFound(statAttempt.failure) || hasExactCauseCode(statAttempt.failure, "ENOTDIR")) {
          continue;
        }
        return {
          kind: "failed" as const,
          detail: `Unable to inspect root-pattern subject "${relativePath}".`,
        };
      }
      if (statAttempt.success.type === "File") {
        const detail = addSubject({ absolutePath, kind: "file" });
        if (detail !== undefined) return { kind: "failed" as const, detail };
      }
    }

    if (subjects.size === 0) {
      return {
        kind: "failed" as const,
        detail: "Root-pattern acquisition produced no live regular files or direct subjects.",
      };
    }
    return {
      kind: "ready" as const,
      workspaceRoot: scope,
      subjects: [...subjects.values()].sort((left, right) =>
        left.absolutePath < right.absolutePath ? -1 : left.absolutePath > right.absolutePath ? 1 : 0
      ),
    };
  });
}

function quotedCommandLineArgumentUnits(argument: string): number {
  let units = 3;
  let backslashes = 0;
  for (const character of argument) {
    if (character === "\\") {
      backslashes += 1;
      units += 1;
      continue;
    }
    if (character === '"') {
      units += backslashes + 2;
    } else {
      units += character.length;
    }
    backslashes = 0;
  }
  return units + backslashes;
}

function isTrackedNonFileOrDescendant(
  candidate: string,
  trackedNonFiles: ReadonlySet<string>
): boolean {
  let current = candidate;
  while (current.length > 0) {
    if (trackedNonFiles.has(current)) return true;
    const separator = current.lastIndexOf("/");
    if (separator < 0) return false;
    current = current.slice(0, separator);
  }
  return false;
}

function normalizeFindings(
  findings: readonly RuleEvaluationFinding[],
  subjects: readonly RuleEvaluationSubject[],
  workspaceRoot: string,
  path: Path.Path
):
  | { readonly ok: true; readonly findings: readonly RuleEvaluationFinding[] }
  | { readonly ok: false; readonly detail: string } {
  const normalized: RuleEvaluationFinding[] = [];
  for (const finding of findings) {
    if (!path.isAbsolute(finding.path)) {
      return {
        ok: false,
        detail: `Evaluator returned a non-absolute finding path: "${finding.path}".`,
      };
    }
    const absolutePath = path.resolve(finding.path);
    if (
      !isContained(workspaceRoot, absolutePath, path) ||
      !subjects.some((subject) =>
        subject.kind === "file"
          ? absolutePath === subject.absolutePath
          : isContained(subject.absolutePath, absolutePath, path)
      )
    ) {
      return {
        ok: false,
        detail: `Evaluator returned a finding outside admitted subjects: "${finding.path}".`,
      };
    }
    normalized.push({
      ...finding,
      path: toRepositoryPath(path.relative(workspaceRoot, absolutePath), path.sep),
    });
  }
  return { ok: true, findings: normalized };
}
