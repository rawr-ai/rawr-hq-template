import { type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import type {
  ProviderAppliedSyncResult,
  ProviderIssue,
  ProviderMutationTargetResult,
  ProviderSelectionPin,
  ProviderSshLocation,
  ProviderStatusResult,
  ProviderStatusTargetResult,
  ProviderSyncPreflightTarget,
  ProviderSyncPreviewResult,
  ProviderSyncPreviewTarget,
  ProviderTarget,
  SelectedContentObservation,
} from "../dto/provider-lifecycle";
import {
  MAX_PROVIDER_ISSUES,
  ProviderAppliedSyncResultSchema,
  ProviderStatusResultSchema,
  ProviderSyncPreviewResultSchema,
  SSH_SYNC_APPLY_PREFLIGHT_FLAG,
  SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG,
  SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG,
  SSH_SYNC_STDIN_FLAG,
} from "../dto/provider-lifecycle";
import {
  hasPossibleConfirmedOperationHistory,
  managedPreviewOperationCount,
  mutationClassification,
  previewClassification,
  statusClassification,
} from "./operation-result";
import { providerIssue } from "./selected-content";

/** Byte bound for one remote Habitat CLI JSON result on stdout. */
export const REMOTE_STDOUT_LIMIT_BYTES = 16 * 1_024 * 1_024;
/** Byte bound for remote and SSH diagnostics on stderr. */
export const REMOTE_STDERR_LIMIT_BYTES = 256 * 1_024;
/** Grace period between terminating and killing the local SSH client. */
export const SSH_FORCE_KILL_AFTER = "5 seconds";

const RemoteStatusEnvelopeSchema = Type.Readonly(
  Type.Object(
    {
      operation: Type.Literal("providers.status"),
      result: ProviderStatusResultSchema,
    },
    { additionalProperties: false }
  )
);

const RemoteSyncPreviewEnvelopeSchema = Type.Readonly(
  Type.Object(
    {
      operation: Type.Literal("providers.sync"),
      result: ProviderSyncPreviewResultSchema,
    },
    { additionalProperties: false }
  )
);

const RemoteSyncAppliedEnvelopeSchema = Type.Readonly(
  Type.Object(
    {
      operation: Type.Literal("providers.sync"),
      result: ProviderAppliedSyncResultSchema,
    },
    { additionalProperties: false }
  )
);

/** One canonical group of targets sharing an explicit SSH destination and remote workspace. */
export interface RemoteSshTargetGroup {
  readonly location: ProviderSshLocation;
  readonly targets: readonly ProviderTarget[];
}

/** Partitions canonically ordered targets into local targets and grouped SSH locations. */
export function partitionProviderTargetsByLocation(targets: readonly ProviderTarget[]): Readonly<{
  localTargets: readonly ProviderTarget[];
  remoteGroups: readonly RemoteSshTargetGroup[];
}> {
  const localTargets: ProviderTarget[] = [];
  const remoteGroups: {
    readonly key: string;
    readonly location: ProviderSshLocation;
    readonly targets: ProviderTarget[];
  }[] = [];

  for (const target of targets) {
    if (target.location === undefined) {
      localTargets.push(target);
      continue;
    }
    const key = sshLocationKey(target.location);
    const current = remoteGroups.at(-1);
    if (current !== undefined && current.key === key) {
      current.targets.push(target);
    } else {
      remoteGroups.push({
        key,
        location: target.location,
        targets: [target],
      });
    }
  }

  return Object.freeze({
    localTargets: Object.freeze(localTargets),
    remoteGroups: Object.freeze(
      remoteGroups.map((group) =>
        Object.freeze({
          location: group.location,
          targets: Object.freeze(group.targets),
        })
      )
    ),
  });
}

/** Formats one remote `habitat agent plugins` command string with POSIX-safe argument quoting. */
export function buildRemoteCliCommand(input: {
  readonly subcommand: "status" | "sync";
  readonly contentWorkspace: string;
  readonly repositoryIdentity: string;
  readonly expectedSelectionPin: ProviderSelectionPin;
  readonly targets: readonly ProviderTarget[];
  readonly dryRun?: boolean;
  readonly codexPreview?: "read-only" | "apply-preflight";
  readonly claudeFromRef?: string;
  readonly expectedCodexDisabledPreservation?: readonly string[];
  readonly executableSearchPath?: readonly string[];
}): string {
  const argv: string[] = [
    "habitat",
    "agent",
    "plugins",
    input.subcommand,
    "--channel",
    "current-main",
    "--content-workspace",
    input.contentWorkspace,
    "--repository-identity",
    input.repositoryIdentity,
    "--selection-pin",
    input.expectedSelectionPin,
    "--json",
    ...(input.subcommand === "sync" ? [`--${SSH_SYNC_STDIN_FLAG}`] : []),
    ...(input.dryRun === true ? ["--dry-run"] : []),
    ...(input.subcommand === "sync" &&
    input.claudeFromRef !== undefined &&
    input.targets.some((target) => target.provider === "claude")
      ? ["--claude-from-ref", input.claudeFromRef]
      : []),
    ...(input.codexPreview === "apply-preflight" ? [`--${SSH_SYNC_APPLY_PREFLIGHT_FLAG}`] : []),
    ...(input.codexPreview === "read-only" ? [`--${SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG}`] : []),
    ...input.targets.flatMap((target) => ["--target", `${target.provider}=${target.home}`]),
    ...(input.expectedCodexDisabledPreservation ?? []).flatMap((digest) => [
      `--${SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG}`,
      digest,
    ]),
  ];
  const command = argv.map(quotePosixShellArg).join(" ");
  if (input.executableSearchPath === undefined || input.executableSearchPath.length === 0) {
    return command;
  }
  const prefix = quotePosixShellArg(input.executableSearchPath.join(":"));
  return `(PATH=${prefix}"\${PATH:+:\$PATH}"; export PATH; exec ${command})`;
}

/** Builds non-interactive, credential-isolation SSH arguments without local shell interpolation. */
export function buildSshCommandArgs(
  location: ProviderSshLocation,
  remoteCommand: string
): readonly string[] {
  // Brackets delimit IPv6 addresses in Habitat's URL-like input, not in an OpenSSH host argument.
  const destination = location.destination.replace(/\[([0-9A-Fa-f:]+)\]$/u, "$1");
  return Object.freeze([
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ClearAllForwardings=yes",
    "-T",
    ...(location.port === undefined ? [] : ["-p", String(location.port)]),
    "--",
    destination,
    remoteCommand,
  ]);
}

/** One SSH invocation a handler dispatches through its ready child-process resource. */
export interface RemoteSshRequest {
  readonly location: ProviderSshLocation;
  readonly args: readonly string[];
}

/** Byte-bounded capture of one SSH output stream, filled by the dispatching handler. */
export interface RemoteOutputCapture {
  readonly limit: number;
  readonly chunks: Uint8Array[];
  bytes: number;
  exceeded: boolean;
}

/** Facts the dispatching handler observed for one SSH invocation; policy classifies them. */
export interface RemoteProcessFacts {
  readonly capability: boolean;
  readonly started: boolean;
  readonly failure: string | undefined;
  readonly exitCode: number | undefined;
  readonly stdout: RemoteOutputCapture;
  readonly stderr: RemoteOutputCapture;
}

/** Creates one empty output capture with an explicit byte bound. */
export function remoteOutputCapture(limit: number): RemoteOutputCapture {
  return { limit, chunks: [], bytes: 0, exceeded: false };
}

/** Appends one chunk within the capture bound; returns false once the bound is exceeded. */
export function appendRemoteOutput(capture: RemoteOutputCapture, chunk: Uint8Array): boolean {
  const remaining = capture.limit - capture.bytes;
  if (chunk.byteLength > remaining) {
    if (remaining > 0) capture.chunks.push(chunk.slice(0, remaining));
    capture.bytes = capture.limit;
    capture.exceeded = true;
    return false;
  }
  capture.chunks.push(chunk);
  capture.bytes += chunk.byteLength;
  return true;
}

/** Facts for a client constructed without the child-process resource; nothing was started. */
export function unavailableRemoteProcessFacts(): RemoteProcessFacts {
  return Object.freeze({
    capability: false,
    started: false,
    failure: undefined,
    exitCode: undefined,
    stdout: remoteOutputCapture(0),
    stderr: remoteOutputCapture(0),
  });
}

/** Builds the read-only remote status request for one SSH location. */
export function remoteStatusRequest(
  group: RemoteSshTargetGroup,
  selection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin
): RemoteSshRequest {
  return remoteRequest(
    group.location,
    buildRemoteCliCommand({
      subcommand: "status",
      contentWorkspace: group.location.contentWorkspace,
      repositoryIdentity: selection.repositoryIdentity,
      expectedSelectionPin,
      targets: group.targets,
      executableSearchPath: group.location.executableSearchPath,
    })
  );
}

/** Classifies one remote status invocation into per-target status results. */
export function remoteStatusTargets(
  facts: RemoteProcessFacts,
  request: RemoteSshRequest,
  group: RemoteSshTargetGroup,
  selection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin
): readonly ProviderStatusTargetResult[] {
  const outcome = classifyRemoteCli<ProviderStatusResult>(
    facts,
    request,
    RemoteStatusEnvelopeSchema
  );
  if (!outcome.ok) return unavailableRemoteStatusTargets(group.targets, outcome.detail);
  const validated = admitRemoteResultTargets(
    outcome.result,
    group,
    selection,
    expectedSelectionPin
  );
  return validated.ok
    ? validated.targets
    : unavailableRemoteStatusTargets(group.targets, validated.detail);
}

/** Requests a guarded preview or explicit non-applying preparation for one SSH location. */
export function remotePreviewRequest(
  group: RemoteSshTargetGroup,
  selection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin,
  requiresReadOnlyInventory: boolean,
  claudeFromRef?: string
): RemoteSshRequest {
  const codexPreview = group.targets.some((target) => target.provider === "codex")
    ? requiresReadOnlyInventory
      ? "read-only"
      : "apply-preflight"
    : undefined;
  return remoteRequest(
    group.location,
    buildRemoteCliCommand({
      subcommand: "sync",
      contentWorkspace: group.location.contentWorkspace,
      repositoryIdentity: selection.repositoryIdentity,
      expectedSelectionPin,
      targets: group.targets,
      dryRun: codexPreview !== "apply-preflight",
      codexPreview,
      claudeFromRef,
      executableSearchPath: group.location.executableSearchPath,
    })
  );
}

/** Classifies one remote preflight invocation into per-target preview results. */
export function remotePreviewTargets(
  facts: RemoteProcessFacts,
  request: RemoteSshRequest,
  group: RemoteSshTargetGroup,
  selection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin,
  requiresReadOnlyInventory: boolean
): readonly ProviderSyncPreviewTarget[] {
  const outcome = classifyRemoteCli<ProviderSyncPreviewResult>(
    facts,
    request,
    RemoteSyncPreviewEnvelopeSchema
  );
  if (!outcome.ok) return unavailableRemotePreviewTargets(group.targets, outcome.detail);
  const validated = admitRemoteResultTargets(
    outcome.result,
    group,
    selection,
    expectedSelectionPin
  );
  if (!validated.ok) return unavailableRemotePreviewTargets(group.targets, validated.detail);
  const preparing =
    !requiresReadOnlyInventory && group.targets.some((target) => target.provider === "codex");
  if ("applyPreflight" in outcome.result !== preparing) {
    return unavailableRemotePreviewTargets(
      group.targets,
      `Remote host ${group.location.destination} did not confirm the requested sync mode.`
    );
  }
  if (
    requiresReadOnlyInventory &&
    validated.targets.some(
      (entry) =>
        entry.target.provider === "codex" &&
        (entry.classification === "Converged" || entry.classification === "Planned") &&
        entry.readOnlyCodexInventory !== true
    )
  ) {
    return unavailableRemotePreviewTargets(
      group.targets,
      `Remote host ${group.location.destination} did not confirm OS-enforced read-only Codex inventory.`
    );
  }
  return preparing
    ? Object.freeze(
        validated.targets.map((preview) =>
          requiresCodexDisabledPreservation(preview) &&
          preview.codexDisabledPreservation === undefined
            ? refusedCodexDisabledPreservation(
                preview,
                "Remote Codex preparation omitted disabled-member preservation evidence. Select a remote Habitat CLI that supports this SSH handoff."
              )
            : preview
        )
      )
    : validated.targets;
}

function requiresCodexDisabledPreservation(preview: ProviderSyncPreviewTarget): boolean {
  return (
    preview.target.provider === "codex" &&
    (preview.classification === "Converged" || preview.classification === "Planned")
  );
}

function refusedCodexDisabledPreservation(
  preview: ProviderSyncPreviewTarget,
  detail: string
): ProviderSyncPreviewTarget {
  return Object.freeze({
    ...preview,
    classification: "Failed",
    plannedSteps: Object.freeze([]),
    issues: Object.freeze(
      [providerIssue("NativeObservationFailed", detail), ...preview.issues].slice(
        0,
        MAX_PROVIDER_ISSUES
      )
    ),
  });
}

/** Requires the final SSH preparation to retain the opening evidence for every Codex target. */
export function revalidateRemoteCodexDisabledPreservation(
  opening: readonly ProviderSyncPreviewTarget[],
  final: readonly ProviderSyncPreviewTarget[]
): readonly ProviderSyncPreviewTarget[] {
  return Object.freeze(
    final.map((preview, index) =>
      requiresCodexDisabledPreservation(preview) &&
      (preview.codexDisabledPreservation === undefined ||
        preview.codexDisabledPreservation !== opening[index]?.codexDisabledPreservation)
        ? refusedCodexDisabledPreservation(
            preview,
            "Remote Codex disabled-member preservation evidence changed during group preflight."
          )
        : preview
    )
  );
}

/**
 * Builds the remote apply request for only the location's planned targets, or returns undefined
 * when the final preflight planned no work there.
 */
export function remoteApplyRequest(
  group: RemoteSshTargetGroup,
  finalPreviewTargets: readonly ProviderSyncPreviewTarget[],
  selection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin,
  claudeFromRef?: string
): RemoteSshRequest | undefined {
  const planned = finalPreviewTargets.filter((preview) => preview.classification === "Planned");
  if (planned.length === 0) return undefined;
  const expectedCodexDisabledPreservation: string[] = [];
  for (const preview of planned) {
    if (preview.target.provider !== "codex") continue;
    if (preview.codexDisabledPreservation === undefined) {
      throw new Error(
        "Remote Codex apply requires admitted disabled-member preservation evidence."
      );
    }
    expectedCodexDisabledPreservation.push(preview.codexDisabledPreservation);
  }
  return remoteRequest(
    group.location,
    buildRemoteCliCommand({
      subcommand: "sync",
      contentWorkspace: group.location.contentWorkspace,
      repositoryIdentity: selection.repositoryIdentity,
      expectedSelectionPin,
      targets: planned.map((preview) => preview.target),
      claudeFromRef,
      expectedCodexDisabledPreservation,
      executableSearchPath: group.location.executableSearchPath,
    })
  );
}

/**
 * Projects one location's apply into per-target results. Without a request every target stays
 * converged; transport loss after start keeps group-level uncertainty for every applied target.
 */
export function remoteApplyTargets(
  facts: RemoteProcessFacts | undefined,
  request: RemoteSshRequest | undefined,
  group: RemoteSshTargetGroup,
  finalPreviewTargets: readonly ProviderSyncPreviewTarget[],
  selection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin
): readonly ProviderMutationTargetResult[] {
  const plannedEntries = finalPreviewTargets
    .map((preview, index) => ({ preview, index }))
    .filter((entry) => entry.preview.classification === "Planned");
  let appliedTargets: readonly ProviderMutationTargetResult[] = Object.freeze([]);
  if (facts !== undefined && request !== undefined && plannedEntries.length > 0) {
    const applyTargets = plannedEntries.map((entry) => entry.preview.target);
    const outcome = classifyRemoteCli<ProviderAppliedSyncResult>(
      facts,
      request,
      RemoteSyncAppliedEnvelopeSchema
    );
    if (!outcome.ok) {
      appliedTargets = outcome.started
        ? uncertainRemoteApplyTargets(
            applyTargets,
            outcome.mayStillRun ? `${outcome.detail} ${stillRunningNotice(group)}` : outcome.detail
          )
        : failedRemoteApplyTargets(applyTargets, outcome.detail);
    } else {
      const validated = admitRemoteResultTargets(
        outcome.result,
        Object.freeze({ location: group.location, targets: applyTargets }),
        selection,
        expectedSelectionPin
      );
      appliedTargets = validated.ok
        ? validated.targets
        : uncertainRemoteApplyTargets(applyTargets, validated.detail);
    }
  }
  const appliedByIndex = new Map<number, ProviderMutationTargetResult>(
    plannedEntries.flatMap((entry, appliedIndex) => {
      const applied = appliedTargets[appliedIndex];
      return applied === undefined ? [] : [[entry.index, applied] as const];
    })
  );
  return Object.freeze(
    finalPreviewTargets.map(
      (preview, index): ProviderMutationTargetResult =>
        appliedByIndex.get(index) ??
        Object.freeze({
          target: preview.target,
          classification: "Converged" as const,
          operations: Object.freeze([]),
          facts: preview.facts,
          issues: preview.issues,
        })
    )
  );
}

function stillRunningNotice(group: RemoteSshTargetGroup): string {
  return `The remote sync on ${group.location.destination} may still be running and was not confirmed stopped; confirm it has exited there and run status before retrying.`;
}

function remoteRequest(location: ProviderSshLocation, remoteCommand: string): RemoteSshRequest {
  return Object.freeze({
    location,
    args: buildSshCommandArgs(location, remoteCommand),
  });
}

/** Projects a blocked or failed multi-location group preflight uniformly across all targets. */
export function blockedGroupPreflightTargets(
  entries: readonly Readonly<{
    target: ProviderTarget;
    classification: "Converged" | "Planned" | "Blocked" | "Failed" | "NotAttempted";
    facts: ProviderSyncPreviewTarget["facts"];
    issues: ProviderSyncPreviewTarget["issues"];
  }>[]
): readonly ProviderSyncPreflightTarget[] {
  const hasCollision = entries.some((entry) => entry.classification === "Blocked");
  const hasFailure = entries.some((entry) => entry.classification === "Failed");
  return Object.freeze(
    entries.map((entry): ProviderSyncPreflightTarget => {
      const ownBlocking = entry.classification === "Blocked" || entry.classification === "Failed";
      const issues: readonly ProviderIssue[] = ownBlocking
        ? entry.issues
        : Object.freeze(
            [
              ...entry.issues,
              providerIssue(
                "NotAttempted",
                hasCollision
                  ? "No target was mutated because another target has a preflight conflict."
                  : hasFailure
                    ? "No target was mutated because another target could not be completely inspected."
                    : "No target was mutated."
              ),
            ].slice(0, MAX_PROVIDER_ISSUES)
          );
      return Object.freeze({
        target: entry.target,
        classification:
          entry.classification === "Failed"
            ? ("Failed" as const)
            : entry.classification === "Blocked" || !hasFailure
              ? ("Blocked" as const)
              : ("NotAttempted" as const),
        operations: Object.freeze([]),
        facts: entry.facts,
        issues,
      });
    })
  );
}

/** Projects remaining remote targets as NotAttempted after an earlier location fails. */
export function notAttemptedRemoteTargets(
  targets: readonly ProviderTarget[]
): readonly ProviderMutationTargetResult[] {
  return Object.freeze(
    targets.map((target) =>
      Object.freeze({
        target,
        classification: "NotAttempted" as const,
        operations: Object.freeze([]),
        facts: Object.freeze([]),
        issues: Object.freeze([
          providerIssue(
            "NotAttempted",
            "Target was not mutated because an earlier target failed or became uncertain."
          ),
        ]),
      })
    )
  );
}

type RemoteCliOutcome<T> =
  | Readonly<{ ok: true; result: T }>
  | Readonly<{ ok: false; started: boolean; mayStillRun: boolean; detail: string }>;

/**
 * Classifies handler-observed SSH facts. `mayStillRun` marks a started remote command whose
 * exit was not observed (lost stream or SSH transport exit 255).
 */
function classifyRemoteCli<TResult>(
  facts: RemoteProcessFacts,
  request: RemoteSshRequest,
  envelopeSchema: TSchema
): RemoteCliOutcome<TResult> {
  const destination = request.location.destination;
  if (!facts.capability) {
    return Object.freeze({
      ok: false as const,
      started: false,
      mayStillRun: false,
      detail: `SSH child-process capability is unavailable for ${destination}.`,
    });
  }
  const stdout = decodeUtf8(facts.stdout.chunks);
  const stderr = decodeUtf8(facts.stderr.chunks).trim();
  if (facts.failure !== undefined || facts.exitCode === undefined) {
    const reason = `SSH command to ${destination} failed: ${facts.failure ?? "exit status was not observed"}`;
    return Object.freeze({
      ok: false as const,
      started: facts.started,
      mayStillRun: facts.started,
      detail: stderr.length > 0 ? `${reason} (${stderr})` : reason,
    });
  }
  const exitCode = facts.exitCode;
  if (exitCode !== 0 && exitCode !== 1 && exitCode !== 2) {
    const missingHint =
      exitCode === 127 ? " (remote habitat CLI not found on non-interactive PATH)" : "";
    const detail = stderr || stdout.trim();
    return Object.freeze({
      ok: false as const,
      started: facts.started,
      mayStillRun: facts.started && exitCode === 255,
      detail: `SSH remote Habitat CLI on ${destination} exited ${exitCode}${missingHint}${detail.length > 0 ? `: ${detail}` : ""}`,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    const detail = stderr || stdout.trim();
    return Object.freeze({
      ok: false as const,
      started: facts.started,
      mayStillRun: false,
      detail: `SSH remote Habitat CLI on ${destination} exited ${exitCode} without valid JSON${detail.length > 0 ? `: ${detail}` : ""}`,
    });
  }
  if (!Value.Check(envelopeSchema, parsed)) {
    return Object.freeze({
      ok: false as const,
      started: facts.started,
      mayStillRun: false,
      detail: `SSH remote Habitat CLI on ${destination} returned an unexpected result shape.`,
    });
  }
  const envelope = parsed as Readonly<{ result: TResult }>;
  return Object.freeze({ ok: true as const, result: envelope.result });
}

function admitRemoteResultTargets<
  TResult extends ProviderStatusResult | ProviderSyncPreviewResult | ProviderAppliedSyncResult,
>(
  result: TResult,
  group: RemoteSshTargetGroup,
  expectedSelection: SelectedContentObservation,
  expectedSelectionPin: ProviderSelectionPin
):
  | Readonly<{ ok: true; targets: readonly TResult["targets"][number][] }>
  | Readonly<{ ok: false; detail: string }> {
  if (result.targets.length !== group.targets.length) {
    return Object.freeze({
      ok: false as const,
      detail: `Remote host ${group.location.destination} returned ${result.targets.length} target(s) instead of ${group.targets.length}.`,
    });
  }
  const reattached: TResult["targets"][number][] = [];
  for (let index = 0; index < group.targets.length; index += 1) {
    const expected = group.targets[index]!;
    const returned = result.targets[index]!;
    if (
      returned.target.location !== undefined ||
      returned.target.provider !== expected.provider ||
      returned.target.home !== expected.home
    ) {
      return Object.freeze({
        ok: false as const,
        detail: `Remote host ${group.location.destination} returned results for a different target than requested.`,
      });
    }
    reattached.push(Object.freeze({ ...returned, target: expected }) as TResult["targets"][number]);
  }
  if (!hasConsistentRemoteClassification(result)) {
    return Object.freeze({
      ok: false as const,
      detail: `Remote host ${group.location.destination} returned inconsistent target or aggregate results.`,
    });
  }
  const selectionRefused =
    result.classification === "Blocked" &&
    result.targets.every((target) => target.classification === "Blocked");
  if (
    !selectionRefused &&
    !matchesRemoteSelection(result.selection, expectedSelection, expectedSelectionPin)
  ) {
    return Object.freeze({
      ok: false as const,
      detail: `Remote host ${group.location.destination} did not report the pinned selection ${expectedSelectionPin}.`,
    });
  }
  return Object.freeze({ ok: true as const, targets: Object.freeze(reattached) });
}

function hasConsistentRemoteClassification(
  result: ProviderStatusResult | ProviderSyncPreviewResult | ProviderAppliedSyncResult
): boolean {
  if (result.operation === "status") {
    return statusClassification(result.targets) === result.classification;
  }
  if ("dryRun" in result || "applyPreflight" in result) {
    return (
      previewClassification(result.targets) === result.classification &&
      (result.managedOperationCount === undefined ||
        managedPreviewOperationCount(result.targets) === result.managedOperationCount)
    );
  }
  return (
    result.targets.every(
      (target) =>
        hasPossibleConfirmedOperationHistory(target) &&
        (target.classification !== "Uncertain" || !("kind" in target.attempted))
    ) && mutationClassification(result.targets) === result.classification
  );
}

function matchesRemoteSelection(
  observed: SelectedContentObservation | null,
  expected: SelectedContentObservation,
  expectedPin: ProviderSelectionPin
): boolean {
  return (
    observed !== null &&
    observed.selectionPin === expectedPin &&
    observed.repositoryIdentity === expected.repositoryIdentity &&
    observed.sourceCommit === expected.sourceCommit &&
    observed.sourceTree === expected.sourceTree &&
    observed.releaseInputDigest === expected.releaseInputDigest &&
    observed.releaseSetDigest === expected.releaseSetDigest &&
    observed.sourceRef === expected.sourceRef &&
    observed.pluginIds.length === expected.pluginIds.length &&
    observed.pluginIds.every((id, index) => id === expected.pluginIds[index])
  );
}

function unavailableRemoteStatusTargets(
  targets: readonly ProviderTarget[],
  detail: string
): readonly ProviderStatusTargetResult[] {
  const issue = providerIssue("TargetUnavailable", detail);
  return Object.freeze(
    targets.map((target) =>
      Object.freeze({
        target,
        classification: "Failed" as const,
        operations: Object.freeze([]) as readonly [],
        facts: Object.freeze([]),
        issues: Object.freeze([issue]),
      })
    )
  );
}

function unavailableRemotePreviewTargets(
  targets: readonly ProviderTarget[],
  detail: string
): readonly ProviderSyncPreviewTarget[] {
  const issue = providerIssue("TargetUnavailable", detail);
  return Object.freeze(
    targets.map((target) =>
      Object.freeze({
        target,
        classification: "Failed" as const,
        operations: Object.freeze([]) as readonly [],
        plannedSteps: Object.freeze([]) as readonly [],
        facts: Object.freeze([]),
        issues: Object.freeze([issue]),
      })
    )
  );
}

function failedRemoteApplyTargets(
  targets: readonly ProviderTarget[],
  detail: string
): readonly ProviderMutationTargetResult[] {
  const issue = providerIssue("NativeCommandFailed", detail);
  return Object.freeze(
    targets.map((target) =>
      Object.freeze({
        target,
        classification: "Failed" as const,
        operations: Object.freeze([]),
        facts: Object.freeze([]),
        issues: Object.freeze([issue]),
      })
    )
  );
}

function uncertainRemoteApplyTargets(
  targets: readonly ProviderTarget[],
  detail: string
): readonly ProviderMutationTargetResult[] {
  const issue = providerIssue(
    "NativeObservationFailed",
    `Remote apply outcome could not be observed: ${detail}`
  );
  return Object.freeze(
    targets.map(
      (target): ProviderMutationTargetResult =>
        Object.freeze({
          target,
          classification: "Uncertain" as const,
          operations: Object.freeze([]),
          attempted: Object.freeze({ kind: "remote-apply" as const }),
          facts: Object.freeze([]),
          issues: Object.freeze([issue]),
        })
    )
  );
}

function sshLocationKey(location: ProviderSshLocation): string {
  return `${location.destination}\u0000${location.port ?? ""}\u0000${location.contentWorkspace}\u0000${location.executableSearchPath?.join("\u0000") ?? ""}`;
}

function quotePosixShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/u.test(value)) return value;
  return `'${value.replace(/'/gu, "'\\''")}'`;
}

function decodeUtf8(chunks: readonly Uint8Array[]): string {
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8").decode(bytes);
}
