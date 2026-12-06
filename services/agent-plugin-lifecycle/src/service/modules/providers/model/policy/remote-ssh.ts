import type { ChildProcessResource } from "@habitat-ai/resource-child-process";
import { Cause, Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";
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
} from "../dto/provider-lifecycle";
import {
  hasPossibleConfirmedOperationHistory,
  mutationClassification,
  previewClassification,
  statusClassification,
} from "./operation-result";
import { providerIssue } from "./selected-content";

const REMOTE_STATUS_TIMEOUT_MS = 60_000;
const REMOTE_SYNC_TIMEOUT_MS = 180_000;
const REMOTE_STDOUT_LIMIT_BYTES = 16 * 1_024 * 1_024;
const REMOTE_STDERR_LIMIT_BYTES = 256 * 1_024;
const SSH_FORCE_KILL_AFTER = "5 seconds";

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
    ...(input.dryRun === true ? ["--dry-run"] : []),
    ...input.targets.flatMap((target) => ["--target", `${target.provider}=${target.home}`]),
  ];
  return argv.map(quotePosixShellArg).join(" ");
}

/** Builds non-interactive, credential-isolation SSH arguments without local shell interpolation. */
export function buildSshCommandArgs(
  location: ProviderSshLocation,
  remoteCommand: string
): readonly string[] {
  return Object.freeze([
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-o",
    "ForwardAgent=no",
    "-o",
    "ClearAllForwardings=yes",
    "-T",
    ...(location.port === undefined ? [] : ["-p", String(location.port)]),
    "--",
    location.destination,
    remoteCommand,
  ]);
}

/** Runs one read-only `habitat agent plugins status` invocation for one SSH location. */
export function runRemoteStatus(input: {
  readonly childProcess: ChildProcessResource | undefined;
  readonly group: RemoteSshTargetGroup;
  readonly selection: SelectedContentObservation;
  readonly expectedSelectionPin: ProviderSelectionPin;
}): Effect.Effect<readonly ProviderStatusTargetResult[]> {
  const remoteCommand = buildRemoteCliCommand({
    subcommand: "status",
    contentWorkspace: input.group.location.contentWorkspace,
    repositoryIdentity: input.selection.repositoryIdentity,
    expectedSelectionPin: input.expectedSelectionPin,
    targets: input.group.targets,
  });
  return runRemoteCliJson<ProviderStatusResult>({
    childProcess: input.childProcess,
    location: input.group.location,
    remoteCommand,
    timeoutMs: REMOTE_STATUS_TIMEOUT_MS,
    envelopeSchema: RemoteStatusEnvelopeSchema,
  }).pipe(
    Effect.map((outcome) => {
      if (!outcome.ok) {
        return unavailableRemoteStatusTargets(input.group.targets, outcome.detail);
      }
      const validated = admitRemoteResultTargets(
        outcome.result,
        input.group,
        input.selection,
        input.expectedSelectionPin
      );
      if (!validated.ok) {
        return unavailableRemoteStatusTargets(input.group.targets, validated.detail);
      }
      return validated.targets;
    })
  );
}

/** Runs one read-only `habitat agent plugins sync --dry-run` preflight for one SSH location. */
export function runRemoteSyncPreview(input: {
  readonly childProcess: ChildProcessResource | undefined;
  readonly group: RemoteSshTargetGroup;
  readonly selection: SelectedContentObservation;
  readonly expectedSelectionPin: ProviderSelectionPin;
}): Effect.Effect<readonly ProviderSyncPreviewTarget[]> {
  const remoteCommand = buildRemoteCliCommand({
    subcommand: "sync",
    contentWorkspace: input.group.location.contentWorkspace,
    repositoryIdentity: input.selection.repositoryIdentity,
    expectedSelectionPin: input.expectedSelectionPin,
    targets: input.group.targets,
    dryRun: true,
  });
  return runRemoteCliJson<ProviderSyncPreviewResult>({
    childProcess: input.childProcess,
    location: input.group.location,
    remoteCommand,
    timeoutMs: REMOTE_STATUS_TIMEOUT_MS,
    envelopeSchema: RemoteSyncPreviewEnvelopeSchema,
  }).pipe(
    Effect.map((outcome) => {
      if (!outcome.ok) {
        return unavailableRemotePreviewTargets(input.group.targets, outcome.detail);
      }
      const validated = admitRemoteResultTargets(
        outcome.result,
        input.group,
        input.selection,
        input.expectedSelectionPin
      );
      if (!validated.ok) {
        return unavailableRemotePreviewTargets(input.group.targets, validated.detail);
      }
      return validated.targets;
    })
  );
}

/** Applies one remote location's planned sync mutations against the pinned selection pin. */
export function runRemoteSyncApply(input: {
  readonly childProcess: ChildProcessResource | undefined;
  readonly group: RemoteSshTargetGroup;
  readonly finalPreviewTargets: readonly ProviderSyncPreviewTarget[];
  readonly selection: SelectedContentObservation;
  readonly expectedSelectionPin: ProviderSelectionPin;
}): Effect.Effect<readonly ProviderMutationTargetResult[]> {
  const plannedEntries = input.finalPreviewTargets
    .map((preview, index) => ({ preview, index }))
    .filter((entry) => entry.preview.classification === "Planned");
  if (plannedEntries.length === 0) {
    return Effect.succeed(
      Object.freeze(
        input.finalPreviewTargets.map((preview) =>
          Object.freeze({
            target: preview.target,
            classification: "Converged" as const,
            operations: Object.freeze([]),
            facts: preview.facts,
            issues: preview.issues,
          })
        )
      )
    );
  }

  const applyTargets = plannedEntries.map((entry) => entry.preview.target);
  const remoteCommand = buildRemoteCliCommand({
    subcommand: "sync",
    contentWorkspace: input.group.location.contentWorkspace,
    repositoryIdentity: input.selection.repositoryIdentity,
    expectedSelectionPin: input.expectedSelectionPin,
    targets: applyTargets,
  });
  return runRemoteCliJson<ProviderAppliedSyncResult>({
    childProcess: input.childProcess,
    location: input.group.location,
    remoteCommand,
    timeoutMs: REMOTE_SYNC_TIMEOUT_MS,
    envelopeSchema: RemoteSyncAppliedEnvelopeSchema,
  }).pipe(
    Effect.map((outcome) => {
      let appliedTargets: readonly ProviderMutationTargetResult[];
      if (!outcome.ok) {
        appliedTargets = outcome.started
          ? uncertainRemoteApplyTargets(applyTargets, outcome.detail)
          : failedRemoteApplyTargets(applyTargets, outcome.detail);
      } else {
        const validated = admitRemoteResultTargets(
          outcome.result,
          Object.freeze({ location: input.group.location, targets: applyTargets }),
          input.selection,
          input.expectedSelectionPin
        );
        appliedTargets = validated.ok
          ? validated.targets
          : uncertainRemoteApplyTargets(applyTargets, validated.detail);
      }

      const appliedByIndex = new Map<number, ProviderMutationTargetResult>(
        plannedEntries.map((entry, appliedIndex) => [entry.index, appliedTargets[appliedIndex]!])
      );
      return Object.freeze(
        input.finalPreviewTargets.map(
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
    })
  );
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
  | Readonly<{ ok: false; started: boolean; detail: string }>;

function runRemoteCliJson<TResult>(input: {
  readonly childProcess: ChildProcessResource | undefined;
  readonly location: ProviderSshLocation;
  readonly remoteCommand: string;
  readonly timeoutMs: number;
  readonly envelopeSchema: TSchema;
}): Effect.Effect<RemoteCliOutcome<TResult>> {
  if (input.childProcess === undefined) {
    return Effect.succeed(
      Object.freeze({
        ok: false as const,
        started: false,
        detail: `SSH child-process capability is unavailable for ${input.location.destination}.`,
      })
    );
  }
  const spawner = input.childProcess;
  const sshArgs = buildSshCommandArgs(input.location, input.remoteCommand);
  return Effect.gen(function* () {
    const stdoutChunks: Uint8Array[] = [];
    const stderrChunks: Uint8Array[] = [];
    let exitCode: number | null = null;
    let started = false;
    const attempt = yield* Effect.result(
      Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make("ssh", sshArgs, {
              extendEnv: true,
              stdin: Stream.empty,
              forceKillAfter: SSH_FORCE_KILL_AFTER,
            })
          );
          started = true;
          yield* Effect.all(
            [
              collectBoundedStream(child.stdout, stdoutChunks, REMOTE_STDOUT_LIMIT_BYTES, "stdout"),
              collectBoundedStream(child.stderr, stderrChunks, REMOTE_STDERR_LIMIT_BYTES, "stderr"),
              child.exitCode.pipe(
                Effect.tap((code) =>
                  Effect.sync(() => {
                    exitCode = Number(code);
                  })
                )
              ),
            ],
            { concurrency: "unbounded" }
          );
        })
      ).pipe(Effect.timeout(input.timeoutMs))
    );

    const stdout = decodeUtf8(stdoutChunks);
    const stderr = decodeUtf8(stderrChunks).trim();
    if (attempt._tag === "Failure") {
      const reason = Cause.isTimeoutError(attempt.failure)
        ? `SSH command to ${input.location.destination} timed out after ${input.timeoutMs}ms`
        : `SSH command to ${input.location.destination} failed: ${errorMessage(attempt.failure)}`;
      return Object.freeze({
        ok: false as const,
        started,
        detail: stderr.length > 0 ? `${reason} (${stderr})` : reason,
      });
    }

    if (exitCode !== 0 && exitCode !== 1 && exitCode !== 2) {
      const missingHint =
        exitCode === 127 ? " (remote habitat CLI not found on non-interactive PATH)" : "";
      const detail = stderr || stdout.trim();
      return Object.freeze({
        ok: false as const,
        started,
        detail: `SSH remote Habitat CLI on ${input.location.destination} exited ${exitCode ?? "unknown"}${missingHint}${detail.length > 0 ? `: ${detail}` : ""}`,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(stdout);
    } catch {
      const detail = stderr || stdout.trim();
      return Object.freeze({
        ok: false as const,
        started,
        detail: `SSH remote Habitat CLI on ${input.location.destination} exited ${exitCode} without valid JSON${detail.length > 0 ? `: ${detail}` : ""}`,
      });
    }
    if (!Value.Check(input.envelopeSchema, parsed)) {
      return Object.freeze({
        ok: false as const,
        started,
        detail: `SSH remote Habitat CLI on ${input.location.destination} returned an unexpected result shape.`,
      });
    }
    const envelope = parsed as Readonly<{ result: TResult }>;
    return Object.freeze({ ok: true as const, result: envelope.result });
  });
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
  if ("dryRun" in result) {
    return previewClassification(result.targets) === result.classification;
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
  return `${location.destination}\u0000${location.port ?? ""}\u0000${location.contentWorkspace}`;
}

function quotePosixShellArg(value: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/u.test(value)) return value;
  return `'${value.replace(/'/gu, "'\\''")}'`;
}

function collectBoundedStream<E>(
  stream: Stream.Stream<Uint8Array, E>,
  chunks: Uint8Array[],
  limit: number,
  name: string
) {
  let length = 0;
  return Stream.runForEach(stream, (chunk) => {
    const remaining = limit - length;
    if (chunk.byteLength > remaining) {
      if (remaining > 0) chunks.push(chunk.slice(0, remaining));
      return Effect.fail(new Error(`SSH remote ${name} exceeded ${limit} bytes.`));
    }
    chunks.push(chunk);
    length += chunk.byteLength;
    return Effect.void;
  });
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

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.length > 0 ? error.message : String(error);
}
