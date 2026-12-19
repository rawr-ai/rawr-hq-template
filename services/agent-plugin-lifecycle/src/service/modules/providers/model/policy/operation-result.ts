import type {
  ProviderIssue,
  ProviderMutationTargetResult,
  ProviderStatusResult,
  ProviderStatusTargetResult,
  ProviderSyncPreflightTarget,
  ProviderSyncPreviewResult,
  ProviderSyncPreviewTarget,
  ProviderSyncResult,
  ProviderTarget,
  ProviderTargetResult,
  ProviderTestResult,
} from "../dto/provider-lifecycle";
import { MAX_PROVIDER_ISSUES } from "../dto/provider-lifecycle";
import type { SelectedContent } from "../dto/selected-content";
import { type CodexSkillPreviewScope, codexSkillDiscovery } from "./codex-skill-discovery";
import { providerIssue, selectedContentObservation } from "./selected-content";

/** Projects one Provider selection refusal across every mutation target. */
export function rejectedTargets(
  targets: readonly ProviderTarget[],
  issues: readonly ProviderIssue[]
): readonly ProviderSyncPreflightTarget[] {
  return Object.freeze(
    targets.map((target) =>
      Object.freeze({
        target,
        classification: "Blocked" as const,
        operations: Object.freeze([]),
        facts: Object.freeze([]),
        issues: Object.freeze([...issues]),
      })
    )
  );
}

/** Projects one Provider selection refusal across every read-only target. */
export function rejectedStatusTargets(
  targets: readonly ProviderTarget[],
  issues: readonly ProviderIssue[]
): readonly ProviderStatusTargetResult[] {
  return Object.freeze(
    targets.map((target) =>
      Object.freeze({
        target,
        classification: "Blocked" as const,
        operations: Object.freeze([]) as readonly [],
        facts: Object.freeze([]),
        issues: Object.freeze([...issues]),
      })
    )
  );
}

/** Projects a failed pre-mutation revalidation across every mutation target. */
export function sourceChangedTargets(
  targets: readonly ProviderTarget[],
  detail = "Selected content changed immediately before native mutation."
): readonly ProviderSyncPreflightTarget[] {
  return rejectedTargets(targets, [providerIssue("SourceChanged", detail)]);
}

const decisiveIssueCodes = new Set<ProviderIssue["code"]>([
  "SelectionRejected",
  "SourceChanged",
  "DesiredContentInvalid",
  "CapabilityMissing",
  "TargetUnavailable",
  "MarketplaceCollision",
  "PluginCollision",
  "McpServerCollision",
  "NativeObservationFailed",
  "NativeCommandFailed",
  "VerificationFailed",
  "NotAttempted",
]);

/** Preserves decisive findings and counts omissions at either response boundary. */
export function boundProviderIssues(
  issues: readonly ProviderIssue[],
  omitted = 0
): readonly ProviderIssue[] {
  const decisive: ProviderIssue[] = [];
  const runtimeConflicts: ProviderIssue[] = [];
  const summaries: ProviderIssue[] = [];
  const observations: ProviderIssue[] = [];
  for (const issue of issues) {
    if (issue.code === "ProviderObservationsOmitted") omitted += issue.omittedCount ?? 0;
    else if (decisiveIssueCodes.has(issue.code)) decisive.push(issue);
    else if (issue.code === "RuntimeCapabilityConflict") runtimeConflicts.push(issue);
    else if (
      issue.code === "RuntimeCapabilityUnobserved" &&
      issue.pluginId === undefined &&
      issue.runtimeConflict === undefined
    )
      summaries.push(issue);
    else observations.push(issue);
  }
  const prioritized = [...decisive, ...runtimeConflicts, ...summaries, ...observations];
  if (prioritized.length <= MAX_PROVIDER_ISSUES && omitted === 0) return Object.freeze(prioritized);
  const retained = prioritized.slice(0, MAX_PROVIDER_ISSUES - 1);
  const omittedCount = prioritized.length - retained.length + omitted;
  return Object.freeze([
    ...retained,
    Object.freeze({
      ...providerIssue(
        "ProviderObservationsOmitted",
        `${omittedCount} further provider observation${omittedCount === 1 ? "" : "s"} omitted.`
      ),
      omittedCount,
    }),
  ]);
}

/** Collects bounded target-local issues into one operation result. */
export function collectTargetIssues(
  targets: readonly ProviderTargetResult[]
): readonly ProviderIssue[] {
  for (const target of targets) {
    if (target.classification !== "Drifted" && !hasPossibleConfirmedOperationHistory(target)) {
      throw new Error("Provider mutation result has an impossible confirmed-operation history");
    }
  }
  return boundProviderIssues(targets.flatMap((target) => target.issues));
}

/** Classifies the aggregate outcome of one Provider mutation operation. */
export function mutationClassification(
  targets: readonly ProviderMutationTargetResult[]
): ProviderTestResult["classification"] {
  if (targets.some((target) => !hasPossibleConfirmedOperationHistory(target))) {
    throw new Error("Provider mutation result has an impossible confirmed-operation history");
  }
  if (targets.some((target) => target.classification === "Uncertain")) return "Uncertain";
  const changed = targets.some(
    (target) => target.classification === "Changed" || target.operations.length > 0
  );
  const failed = targets.some(
    (target) => target.classification === "Failed" || target.classification === "NotAttempted"
  );
  if (failed) return changed ? "Partial" : "Failed";
  if (targets.some((target) => target.classification === "Blocked")) {
    return changed ? "Partial" : "Blocked";
  }
  return changed ? "Changed" : "Converged";
}

/** Classifies the aggregate of read-only native status observations. */
export function statusClassification(
  targets: readonly ProviderStatusTargetResult[]
): ProviderStatusResult["classification"] {
  if (targets.some((target) => target.classification === "Blocked")) return "Blocked";
  if (targets.some((target) => target.classification === "Failed")) return "Failed";
  if (targets.some((target) => target.classification === "Drifted")) return "Drifted";
  return "Converged";
}

/** Projects an all-target sync outcome reached before there is any native work to execute. */
export function syncPreflightResult(
  dryRun: boolean,
  selection: ProviderSyncResult["selection"],
  targets: readonly ProviderSyncPreflightTarget[],
  scope?: CodexSkillPreviewScope,
  content?: SelectedContent
): ProviderSyncResult {
  if (dryRun) {
    return syncPreviewResult(
      selection,
      Object.freeze(
        targets.map((target) =>
          Object.freeze({ ...target, operations: [] as const, plannedSteps: [] as const })
        )
      ),
      scope,
      content
    );
  }
  return Object.freeze({
    operation: "sync",
    classification: mutationClassification(targets),
    selection,
    targets,
    issues: collectTargetIssues(targets),
  });
}

/** Summarizes a preview without representing planned work as confirmed execution. */
export function syncPreviewResult(
  selection: ProviderSyncPreviewResult["selection"],
  targets: readonly ProviderSyncPreviewTarget[],
  scope?: CodexSkillPreviewScope,
  content?: SelectedContent
): ProviderSyncPreviewResult {
  const diagnosed = targets.map((target) =>
    scope?.requireReadOnlyInventory === true && target.target.provider === "codex"
      ? Object.freeze({
          ...target,
          ...(target.classification === "Converged" || target.classification === "Planned"
            ? { readOnlyCodexInventory: true as const }
            : {}),
          codexSkillDiscovery: codexSkillDiscovery(target, scope, content),
        })
      : target
  );
  return Object.freeze({
    operation: "sync",
    ...(scope?.requireReadOnlyInventory === false
      ? { applyPreflight: true as const }
      : { dryRun: true as const }),
    classification: previewClassification(diagnosed),
    managedOperationCount: managedPreviewOperationCount(diagnosed),
    selection,
    targets: Object.freeze(diagnosed),
    issues: boundProviderIssues(targets.flatMap((target) => target.issues)),
  });
}

/** Classifies a read-only plan or preflight refusal. */
export function previewClassification(
  targets: readonly ProviderSyncPreviewTarget[]
): ProviderSyncPreviewResult["classification"] {
  if (
    targets.some(
      (target) => target.classification === "Failed" || target.classification === "NotAttempted"
    )
  )
    return "Failed";
  if (targets.some((target) => target.classification === "Blocked")) return "Blocked";
  const discoveries = targets.flatMap((target) =>
    target.codexSkillDiscovery === undefined ? [] : [target.codexSkillDiscovery]
  );
  if (discoveries.some((discovery) => discovery.overlaps.length > 0)) return "Overlap";
  if (targets.some((target) => target.classification === "Planned")) return "Planned";
  if (
    discoveries.some(
      (discovery) => discovery.status === "Insufficient" || discovery.status === "Unavailable"
    )
  )
    return "Incomplete";
  return "Converged";
}

/** Counts previewed native commands and currently observed retirement candidates. */
export function managedPreviewOperationCount(
  targets: readonly ProviderSyncPreviewTarget[]
): number {
  let count = 0;
  for (const target of targets) {
    for (const step of target.plannedSteps) {
      if (step.kind === "command") count++;
      if (step.kind === "retire-omitted")
        count += step.observedPluginSelectors.length + step.observedMcpNames.length;
    }
  }
  return count;
}

/** Projects one completed disposable Provider test from target-local results. */
export function completedProviderTestResult(
  content: SelectedContent,
  targets: ProviderTestResult["targets"]
): ProviderTestResult {
  return Object.freeze({
    operation: "test",
    classification: mutationClassification(targets),
    selection: selectedContentObservation(content),
    targets,
    issues: collectTargetIssues(targets),
  });
}

/** Projects a pre-mutation disposable Provider test refusal. */
export function blockedProviderTestResult(
  content: SelectedContent,
  targets: ProviderTestResult["targets"]
): ProviderTestResult {
  return Object.freeze({
    operation: "test",
    classification: "Blocked",
    selection: selectedContentObservation(content),
    targets,
    issues: collectTargetIssues(targets),
  });
}

/** Canonicalizes Provider targets before any resource acquisition occurs. */
export function canonicalProviderTargets<T extends ProviderTarget>(
  targets: readonly T[]
): readonly [T, ...T[]] {
  const sorted = targets
    .map((target): T => {
      const location =
        target.location === undefined
          ? undefined
          : Object.freeze({
              kind: target.location.kind,
              destination: target.location.destination,
              ...(target.location.port === undefined ? {} : { port: target.location.port }),
              contentWorkspace: target.location.contentWorkspace,
              ...(target.location.executableSearchPath === undefined
                ? {}
                : {
                    executableSearchPath: Object.freeze([...target.location.executableSearchPath]),
                  }),
            });
      return Object.freeze({
        provider: target.provider,
        home: target.home,
        ...(location === undefined ? {} : { location }),
      }) as T;
    })
    .sort((left, right) => {
      const location = compareProviderLocations(left.location, right.location);
      if (location !== 0) return location;
      const provider = compareText(left.provider, right.provider);
      return provider === 0 ? compareText(left.home, right.home) : provider;
    });
  const first = sorted[0];
  if (first === undefined) throw new Error("Provider targets must be nonempty");
  return Object.freeze([first, ...sorted.slice(1)]);
}

function compareProviderLocations(
  left: ProviderTarget["location"],
  right: ProviderTarget["location"]
): number {
  if (left === undefined && right === undefined) return 0;
  if (left === undefined) return -1;
  if (right === undefined) return 1;
  const destination = compareText(left.destination, right.destination);
  if (destination !== 0) return destination;
  if (left.port === right.port) {
    const workspace = compareText(left.contentWorkspace, right.contentWorkspace);
    if (workspace !== 0) return workspace;
    return compareText(
      left.executableSearchPath?.join("\u0000") ?? "",
      right.executableSearchPath?.join("\u0000") ?? ""
    );
  }
  if (left.port === undefined) return -1;
  if (right.port === undefined) return 1;
  return left.port - right.port;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function hasPossibleConfirmedOperationHistory(
  result: Readonly<{
    classification: Exclude<ProviderTargetResult["classification"], "Drifted">;
    operations: readonly unknown[];
  }>
): boolean {
  if (result.classification === "Changed") return result.operations.length > 0;
  if (result.classification === "Failed" || result.classification === "Uncertain") return true;
  return result.operations.length === 0;
}
