import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import type {
  ClaudeMarketplaceAddOptions,
  ClaudeMarketplaceAddPlan,
  ClaudeMarketplaceAddPlanInput,
  NativeAgentProviderFailure,
  NativeAgentProviderOperation,
  NativeGitMarketplaceSource,
  NativeProviderCommandPhase,
  NativeProviderMutationResult,
} from "@habitat-ai/resource-native-agent-provider";
import {
  ClaudeMarketplaceAddOptionsSchema,
  ClaudeMarketplaceAddPlanInputSchema,
} from "@habitat-ai/resource-native-agent-provider";
import { Cause, Effect, Exit, type PlatformError, Result } from "effect";
import { Value } from "typebox/value";
import type { EffectPlatformNodeProviderKernel } from "#native-agent-provider-effect-platform-node";
import { readBoundedOptionalHomeJson } from "../host-mcp-ledger";

const MAX_SETTINGS_BYTES = 4 * 1_024 * 1_024;
const MAX_DETAIL = 4_096;
const MAX_REF_TOKEN = 128;
const ALLOWED_GIT_KEYS = new Set(["source", "url", "ref", "sparsePaths"]);
const UNOBSERVABLE_POLICY_SUFFIX =
  "Managed drop-ins, MDM profiles, and server-managed policy are not inspected here; native Claude enforces effective policy on apply.";

/** Optional managed-settings root override used only by isolated Claude provider tests. */
export interface ClaudeManagedPolicyOptions {
  readonly managedSettingsRoot?: string | null;
}

interface SettingsSnapshot {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly mode: number;
  readonly doc: Record<string, unknown>;
}

interface MarketplaceAddDecision {
  readonly plan: ClaudeMarketplaceAddPlan;
  readonly rotation?: Readonly<{
    settings: SettingsSnapshot;
    registryEntry: Record<string, unknown>;
  }>;
}

/** Classifies one canonical Claude Git `marketplace-add` without modifying files or invoking Claude. */
export function inspectClaudeMarketplaceAdd(
  kernel: EffectPlatformNodeProviderKernel,
  input: ClaudeMarketplaceAddPlanInput,
  policyOptions: ClaudeManagedPolicyOptions = {}
): Effect.Effect<ClaudeMarketplaceAddPlan, NativeAgentProviderFailure> {
  if (!Value.Check(ClaudeMarketplaceAddPlanInputSchema, input)) {
    return fail(
      "inventory",
      "InvalidInput",
      "not-started",
      undefined,
      "Invalid marketplace-add inspection input"
    );
  }
  return kernel.serialized(
    "inventory",
    decideClaudeMarketplaceAdd(kernel, "inventory", input, policyOptions).pipe(
      Effect.map((decision) => decision.plan)
    )
  );
}

/** Re-guards settings, registry, and observable managed policy immediately before native `marketplace add`. */
export function executeGuardedClaudeGitMarketplaceAdd(
  kernel: EffectPlatformNodeProviderKernel,
  source: NativeGitMarketplaceSource,
  args: readonly string[],
  options: ClaudeMarketplaceAddOptions,
  policyOptions: ClaudeManagedPolicyOptions = {}
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  if (!Value.Check(ClaudeMarketplaceAddOptionsSchema, options)) {
    return fail(
      "marketplace-add",
      "InvalidInput",
      "not-started",
      undefined,
      "Invalid marketplace-add guard options"
    );
  }
  return Effect.gen(function* () {
    const decision = yield* decideClaudeMarketplaceAdd(
      kernel,
      "marketplace-add",
      {
        identity: options.identity,
        source,
        ...(options.authorizedPreviousRevision === undefined
          ? {}
          : { authorizedPreviousRevision: options.authorizedPreviousRevision }),
      },
      policyOptions
    );
    if (decision.plan.kind === "Blocked") {
      return yield* fail(
        "marketplace-add",
        "InvalidInput",
        "not-started",
        kernel.homePath("settings.json"),
        decision.plan.detail
      );
    }
    if (decision.plan.kind === "OrdinaryAdd") {
      return yield* kernel.mutation("marketplace-add", args);
    }

    const { identity } = options;
    const { previousRevision } = decision.plan;
    if (decision.rotation === undefined) {
      return yield* fail(
        "marketplace-add",
        "ProtocolFailed",
        "not-started",
        undefined,
        "Claude marketplace rotation is missing its guarded settings snapshot."
      );
    }
    const { settings: snapshot, registryEntry } = decision.rotation;
    const rotatedDoc = withMarketplaceRef(snapshot.doc, identity, source.revision);
    if (rotatedDoc === undefined) {
      return yield* fail(
        "marketplace-add",
        "InvalidInput",
        "not-started",
        snapshot.path,
        `Claude settings.json no longer contains a rotatable declaration for ${identity}`
      );
    }
    const expectedEntry = marketplaceEntry(rotatedDoc, identity);
    const rotatedText = `${JSON.stringify(rotatedDoc, null, 2)}\n`;

    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const replaced = yield* compareAndReplaceSettings(
          kernel,
          snapshot,
          rotatedText,
          "not-started",
          restore(Effect.void)
        );
        if (!replaced) {
          return yield* fail(
            "marketplace-add",
            "FilesystemFailed",
            "not-started",
            snapshot.path,
            `Claude settings.json changed concurrently before rotating ${identity}; no overwrite occurred`
          );
        }

        const exit = yield* Effect.exit(restore(kernel.mutation("marketplace-add", args)));
        const registryState = yield* classifyPostRotationRegistry(
          kernel,
          identity,
          source,
          registryEntry
        );
        if (Exit.isSuccess(exit) && registryState === "Desired") return exit.value;

        const settlementNote =
          registryState === "Other"
            ? "The native registry changed or could not be confirmed. Review the attempted user settings ref before retrying."
            : registryState === "Old"
              ? yield* restoreRotatedSettings(kernel, identity, previousRevision, expectedEntry)
              : undefined;
        if (Exit.isSuccess(exit)) {
          const detail = `Claude marketplace add returned 0 without confirming ${identity} at ref ${formatToken(source.revision)} in plugins/known_marketplaces.json${settlementNote === undefined ? "" : `; ${settlementNote}`}`;
          return yield* fail(
            "marketplace-add",
            "ProtocolFailed",
            "command-returned",
            kernel.homePath("plugins", "known_marketplaces.json"),
            detail
          );
        }
        if (Cause.hasInterruptsOnly(exit.cause)) return yield* Effect.failCause(exit.cause);
        const origin = exit.cause.reasons.find(Cause.isFailReason)?.error;
        if (origin === undefined) return yield* Effect.failCause(exit.cause);
        return yield* Effect.fail(
          settlementNote === undefined
            ? origin
            : Object.freeze({
                ...origin,
                detail: `${origin.detail}; ${settlementNote}`.slice(0, MAX_DETAIL),
              })
        );
      })
    );
  });
}

function classifyPostRotationRegistry(
  kernel: EffectPlatformNodeProviderKernel,
  identity: string,
  source: NativeGitMarketplaceSource,
  previousEntry: Record<string, unknown>
): Effect.Effect<"Desired" | "Old" | "Other"> {
  return Effect.gen(function* () {
    const reg = yield* Effect.result(
      kernel.readOptionalHomeJson("marketplace-add", "plugins/known_marketplaces.json")
    );
    if (reg._tag === "Failure" || !isPlainRecord(reg.success)) return "Other" as const;
    const live = Object.hasOwn(reg.success, identity)
      ? Reflect.get(reg.success, identity)
      : undefined;
    if (matchesGitEntry(live, source.repositoryUrl, source.revision, source.sparsePaths)) {
      return "Desired" as const;
    }
    if (isDeepStrictEqual(live, previousEntry)) {
      return "Old" as const;
    }
    return "Other" as const;
  });
}

function restoreRotatedSettings(
  kernel: EffectPlatformNodeProviderKernel,
  identity: string,
  previousRevision: string,
  expectedEntry: unknown
): Effect.Effect<string | undefined> {
  return Effect.gen(function* () {
    const latest = yield* readRegularSettingsSnapshot(kernel);
    if (latest.kind !== "Present") {
      return "settings ref was not restored because settings.json changed or became unreadable";
    }
    if (!isDeepStrictEqual(marketplaceEntry(latest.snapshot.doc, identity), expectedEntry)) {
      return "settings ref was not restored because the marketplace entry changed concurrently";
    }
    const restoredDoc = withMarketplaceRef(latest.snapshot.doc, identity, previousRevision);
    if (restoredDoc === undefined) return undefined;
    const write = yield* Effect.result(
      compareAndReplaceSettings(
        kernel,
        latest.snapshot,
        `${JSON.stringify(restoredDoc, null, 2)}\n`,
        "command-returned"
      )
    );
    if (write._tag === "Failure") return `settings ref rollback failed: ${write.failure.detail}`;
    return write.success
      ? undefined
      : "settings ref was not restored because settings.json changed concurrently";
  });
}

function decideClaudeMarketplaceAdd(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  input: ClaudeMarketplaceAddPlanInput,
  policyOptions: ClaudeManagedPolicyOptions
): Effect.Effect<MarketplaceAddDecision> {
  return Effect.gen(function* () {
    const { identity, source, authorizedPreviousRevision } = input;
    const managed = yield* inspectManagedSources(kernel, operation, identity, policyOptions);
    const note = managed.policyVisibilityNote;
    if (managed.blockedDetail !== undefined) return blocked(managed.blockedDetail, note);

    const settingsPath = kernel.homePath("settings.json");
    const settingsRead = yield* readRegularSettingsSnapshot(kernel);
    if (settingsRead.kind === "Error") {
      return blocked(
        `Claude ${settingsPath} could not be safely inspected (${settingsRead.detail}); ensure it is a regular readable JSON object before syncing ${identity}.`,
        note
      );
    }

    const regAttempt = yield* Effect.result(
      kernel.readOptionalHomeJson(operation, "plugins/known_marketplaces.json")
    );
    if (regAttempt._tag === "Failure") {
      return blocked(
        `Claude native registry ${kernel.homePath("plugins", "known_marketplaces.json")} could not be safely inspected (${regAttempt.failure.detail}); resolve the registry before syncing ${identity}.`,
        note
      );
    }
    if (regAttempt.success !== null && !isPlainRecord(regAttempt.success)) {
      return blocked(
        `Claude native registry ${kernel.homePath("plugins", "known_marketplaces.json")} must be a JSON object; resolve the registry before syncing ${identity}.`,
        note
      );
    }
    const regEntry =
      isPlainRecord(regAttempt.success) && Object.hasOwn(regAttempt.success, identity)
        ? Reflect.get(regAttempt.success, identity)
        : undefined;

    const rawExtra =
      settingsRead.kind === "Present"
        ? Reflect.get(settingsRead.snapshot.doc, "extraKnownMarketplaces")
        : undefined;
    if (rawExtra !== undefined && !isPlainRecord(rawExtra)) {
      return blocked(
        `Claude ${settingsPath} has a non-object extraKnownMarketplaces field; fix ${settingsPath} before syncing ${identity}.`,
        note
      );
    }
    const declared =
      isPlainRecord(rawExtra) && Object.hasOwn(rawExtra, identity)
        ? Reflect.get(rawExtra, identity)
        : undefined;

    if (declared !== undefined) {
      if (!isPlainRecord(declared)) {
        return blocked(
          `Claude ${settingsPath} declares marketplace ${identity} with a non-object entry; update or remove extraKnownMarketplaces.${identity} in ${settingsPath}.`,
          note
        );
      }
      if (Object.keys(declared).some((key) => key !== "source")) {
        return blocked(
          `Native marketplace add would discard declaration metadata in extraKnownMarketplaces.${identity}. Resolve that entry in Claude ${settingsPath} before syncing.`,
          note
        );
      }
    }

    if (
      declared === undefined ||
      matchesGitEntry(declared, source.repositoryUrl, source.revision, source.sparsePaths)
    ) {
      if (
        regEntry !== undefined &&
        !matchesGitOriginAndSparse(regEntry, source.repositoryUrl, source.sparsePaths)
      ) {
        const regRef = observedEntryRef(regEntry);
        return blocked(
          `Claude native registry ${kernel.homePath("plugins", "known_marketplaces.json")} already registers marketplace ${identity} with a different source, URL, or sparsePaths${regRef === null ? "" : ` (ref ${formatToken(regRef)})`}; resolve the native registration before syncing ${source.repositoryUrl}#${source.revision}.`,
          note
        );
      }
      return ordinary(note);
    }

    const observedRef = observedEntryRef(declared);
    const refLabel =
      observedRef === null ? "without a pinned ref" : `at ref ${formatToken(observedRef)}`;
    if (!matchesGitOriginAndSparse(declared, source.repositoryUrl, source.sparsePaths)) {
      return blocked(
        `Claude ${settingsPath} declares marketplace ${identity} (${refLabel}) with a different source, URL, or sparsePaths than selected ${source.repositoryUrl}#${source.revision}; update or remove extraKnownMarketplaces.${identity} in ${settingsPath}.`,
        note
      );
    }
    if (authorizedPreviousRevision === undefined || observedRef !== authorizedPreviousRevision) {
      const proof =
        authorizedPreviousRevision === undefined
          ? "no admitted prior release ref"
          : `admitted prior ${formatToken(authorizedPreviousRevision)}`;
      return blocked(
        `Claude ${settingsPath} pins marketplace ${identity} ${refLabel} instead of desired ${formatToken(source.revision)} (${proof}); update extraKnownMarketplaces.${identity}.source.ref in ${settingsPath} or remove the pin.`,
        note
      );
    }
    if (
      settingsRead.kind !== "Present" ||
      !isPlainRecord(regEntry) ||
      !matchesGitEntry(
        regEntry,
        source.repositoryUrl,
        authorizedPreviousRevision,
        source.sparsePaths
      )
    ) {
      const regRef = observedEntryRef(regEntry);
      return blocked(
        `Claude ${settingsPath} pins marketplace ${identity} at prior ref ${formatToken(authorizedPreviousRevision)}, which does not match native registration (${regRef === null ? "absent or different source" : `ref ${formatToken(regRef)}`}) in ${kernel.homePath("plugins", "known_marketplaces.json")}; update extraKnownMarketplaces.${identity}.source.ref in ${settingsPath} to ${formatToken(source.revision)} or resolve the mismatch.`,
        note
      );
    }

    return Object.freeze({
      plan: Object.freeze({
        kind: "RotatePinnedUserRef" as const,
        previousRevision: authorizedPreviousRevision,
        policyVisibilityNote: note,
      }),
      rotation: Object.freeze({ settings: settingsRead.snapshot, registryEntry: regEntry }),
    });
  });
}

function inspectManagedSources(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  identity: string,
  policyOptions: ClaudeManagedPolicyOptions
): Effect.Effect<Readonly<{ blockedDetail?: string; policyVisibilityNote: string }>> {
  return Effect.gen(function* () {
    const unobserved: string[] = [];
    const managedRoot =
      policyOptions.managedSettingsRoot !== undefined
        ? policyOptions.managedSettingsRoot
        : process.platform === "darwin"
          ? "/Library/Application Support/ClaudeCode"
          : process.platform === "linux"
            ? "/etc/claude-code"
            : null;
    const sources: readonly Readonly<{
      label: string;
      read: Effect.Effect<unknown, NativeAgentProviderFailure>;
    }>[] = [
      {
        label: kernel.homePath("remote-settings.json"),
        read: kernel.readOptionalHomeJson(operation, "remote-settings.json"),
      },
      ...(managedRoot === null
        ? []
        : [
            {
              label: kernel.paths.join(managedRoot, "managed-settings.json"),
              read: readBoundedOptionalHomeJson(
                kernel.fs,
                kernel.paths,
                "claude",
                operation,
                managedRoot,
                "managed-settings.json"
              ),
            },
          ]),
    ];

    for (const { label, read } of sources) {
      const attempt = yield* Effect.result(read);
      if (attempt._tag === "Failure") {
        unobserved.push(`${label} (${attempt.failure.reason})`);
        continue;
      }
      if (attempt.success === null) continue;
      if (!isPlainRecord(attempt.success)) {
        unobserved.push(`${label} (malformed)`);
        continue;
      }
      const extra = Reflect.get(attempt.success, "extraKnownMarketplaces");
      if (extra === undefined) continue;
      if (!isPlainRecord(extra)) {
        unobserved.push(`${label} (malformed extraKnownMarketplaces)`);
        continue;
      }
      if (Object.hasOwn(extra, identity)) {
        const ref = observedEntryRef(Reflect.get(extra, identity));
        return {
          blockedDetail: `Marketplace ${identity} is declared by managed Claude policy at ${label}${ref === null ? "" : ` (ref ${formatToken(ref)})`}. Update or remove the managed declaration before syncing.`,
          policyVisibilityNote: visibilityNote(unobserved),
        };
      }
    }
    return { policyVisibilityNote: visibilityNote(unobserved) };
  });
}

function readRegularSettingsSnapshot(
  kernel: EffectPlatformNodeProviderKernel
): Effect.Effect<
  | Readonly<{ kind: "Absent" }>
  | Readonly<{ kind: "Present"; snapshot: SettingsSnapshot }>
  | Readonly<{ kind: "Error"; detail: string }>
> {
  return Effect.gen(function* () {
    const settingsPath = kernel.homePath("settings.json");
    const info = yield* Effect.result(kernel.fs.lstat(settingsPath));
    if (info._tag === "Failure") {
      return info.failure.reason._tag === "NotFound"
        ? { kind: "Absent" as const }
        : { kind: "Error" as const, detail: info.failure.message };
    }
    if (info.success.type === "SymbolicLink")
      return { kind: "Error" as const, detail: "settings.json is a symbolic link" };
    if (info.success.type !== "File")
      return { kind: "Error" as const, detail: "settings.json is not a regular file" };
    const resolved = yield* Effect.result(kernel.fs.realPath(settingsPath));
    if (resolved._tag === "Failure" || resolved.success !== settingsPath)
      return { kind: "Error" as const, detail: "settings.json path is aliased" };
    const size = Number(info.success.size);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SETTINGS_BYTES)
      return { kind: "Error" as const, detail: "settings.json exceeds the 4 MiB read limit" };
    const bytes = yield* Effect.result(kernel.fs.readFile(settingsPath));
    if (bytes._tag === "Failure") {
      return bytes.failure.reason._tag === "NotFound"
        ? { kind: "Absent" as const }
        : { kind: "Error" as const, detail: bytes.failure.message };
    }
    if (bytes.success.byteLength !== size)
      return { kind: "Error" as const, detail: "settings.json size changed while reading" };
    const parsed = Result.try((): unknown =>
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.success))
    );
    if (parsed._tag === "Failure")
      return { kind: "Error" as const, detail: "settings.json is not valid UTF-8 JSON" };
    if (!isPlainRecord(parsed.success))
      return {
        kind: "Error" as const,
        detail: "settings.json top-level value must be a JSON object",
      };
    return {
      kind: "Present" as const,
      snapshot: Object.freeze({
        path: settingsPath,
        bytes: bytes.success,
        mode: Number(info.success.mode) & 0o777,
        doc: parsed.success,
      }),
    };
  });
}

function compareAndReplaceSettings(
  kernel: EffectPlatformNodeProviderKernel,
  snapshot: SettingsSnapshot,
  nextText: string,
  commandPhase: NativeProviderCommandPhase,
  beforeRename: Effect.Effect<void> = Effect.void
): Effect.Effect<boolean, NativeAgentProviderFailure> {
  const mode = snapshot.mode;
  const tempPath = kernel.homePath(
    `settings.json.tmp-${process.pid}-${Date.now()}-${randomUUID()}`
  );
  const removeTemp = kernel.fs.remove(tempPath, { force: true }).pipe(Effect.ignore);
  const tempFailure = (cause: unknown) =>
    claudeError(
      "marketplace-add",
      cause instanceof Error && "code" in cause && cause.code === "ENOENT"
        ? "Missing"
        : "FilesystemFailed",
      commandPhase,
      tempPath,
      cause instanceof Error ? cause.message : String(cause)
    );
  return Effect.acquireUseRelease(
    Effect.gen(function* () {
      const handle = yield* Effect.tryPromise({
        try: () => open(tempPath, "wx", mode & 0o600),
        catch: tempFailure,
      });
      yield* Effect.tryPromise({
        try: async () => {
          try {
            await handle.writeFile(nextText);
            // File creation applies the process umask. Restore the snapshot mode on this handle.
            await handle.chmod(mode);
          } finally {
            await handle.close();
          }
        },
        catch: tempFailure,
      }).pipe(Effect.tapError(() => removeTemp));
    }),
    () =>
      Effect.gen(function* () {
        const current = yield* readRegularSettingsSnapshot(kernel);
        if (
          current.kind !== "Present" ||
          current.snapshot.mode !== snapshot.mode ||
          !Buffer.from(current.snapshot.bytes).equals(snapshot.bytes)
        ) {
          return false;
        }
        // Observe any pending interruption before the masked forward rename.
        yield* beforeRename;
        yield* kernel.fs
          .rename(tempPath, snapshot.path)
          .pipe(mapPlatform(snapshot.path, commandPhase));
        return true;
      }),
    () => removeTemp
  );
}

function matchesGitEntry(
  entry: unknown,
  url: string,
  ref: string,
  sparsePaths: readonly string[]
): boolean {
  return matchesGitOriginAndSparse(entry, url, sparsePaths) && observedEntryRef(entry) === ref;
}

function matchesGitOriginAndSparse(
  entry: unknown,
  url: string,
  sparsePaths: readonly string[]
): boolean {
  if (!isPlainRecord(entry)) return false;
  const source = Reflect.get(entry, "source");
  if (!isPlainRecord(source) || Reflect.get(source, "source") !== "git") return false;
  if (Object.keys(source).some((key) => !ALLOWED_GIT_KEYS.has(key))) return false;
  if (Reflect.get(source, "url") !== url) return false;
  const rawRef = Reflect.get(source, "ref");
  if (rawRef !== undefined && typeof rawRef !== "string") return false;
  const rawSparse = Reflect.get(source, "sparsePaths");
  if (sparsePaths.length === 0)
    return rawSparse === undefined || (Array.isArray(rawSparse) && rawSparse.length === 0);
  return (
    Array.isArray(rawSparse) &&
    rawSparse.length === sparsePaths.length &&
    rawSparse.every((item, i) => item === sparsePaths[i])
  );
}

function observedEntryRef(entry: unknown): string | null {
  const source = isPlainRecord(entry) ? Reflect.get(entry, "source") : undefined;
  const ref = isPlainRecord(source) ? Reflect.get(source, "ref") : undefined;
  return typeof ref === "string" ? ref : null;
}

function marketplaceEntry(doc: Record<string, unknown>, identity: string): unknown {
  const extra = Reflect.get(doc, "extraKnownMarketplaces");
  return isPlainRecord(extra) && Object.hasOwn(extra, identity)
    ? Reflect.get(extra, identity)
    : undefined;
}

function withMarketplaceRef(
  doc: Record<string, unknown>,
  identity: string,
  nextRef: string
): Record<string, unknown> | undefined {
  const extra = Reflect.get(doc, "extraKnownMarketplaces");
  const entry =
    isPlainRecord(extra) && Object.hasOwn(extra, identity)
      ? Reflect.get(extra, identity)
      : undefined;
  const source = isPlainRecord(entry) ? Reflect.get(entry, "source") : undefined;
  if (
    !isPlainRecord(extra) ||
    !isPlainRecord(entry) ||
    !isPlainRecord(source) ||
    Reflect.get(source, "source") !== "git"
  )
    return undefined;
  return {
    ...doc,
    extraKnownMarketplaces: {
      ...extra,
      [identity]: { ...entry, source: { ...source, ref: nextRef } },
    },
  };
}

function ordinary(policyVisibilityNote: string) {
  return Object.freeze({
    plan: Object.freeze({ kind: "OrdinaryAdd" as const, policyVisibilityNote }),
  });
}

function blocked(detail: string, policyVisibilityNote: string) {
  return Object.freeze({
    plan: Object.freeze({
      kind: "Blocked" as const,
      detail: detail.slice(0, MAX_DETAIL),
      policyVisibilityNote,
    }),
  });
}

function visibilityNote(unobserved: readonly string[]): string {
  const prefix =
    unobserved.length === 0 ? "" : `Unreadable policy file(s): ${unobserved.join(", ")}. `;
  return `${prefix}${UNOBSERVABLE_POLICY_SUFFIX}`.slice(0, MAX_DETAIL);
}

function formatToken(value: string): string {
  const clean = value.replace(/[\u0000-\u001f\u007f]/gu, "?");
  return JSON.stringify(
    clean.length > MAX_REF_TOKEN ? `${clean.slice(0, MAX_REF_TOKEN - 3)}...` : clean
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapPlatform(candidate: string, commandPhase: NativeProviderCommandPhase) {
  return <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        claudeError(
          "marketplace-add",
          cause.reason._tag === "NotFound" ? "Missing" : "FilesystemFailed",
          commandPhase,
          candidate,
          cause.message
        )
      )
    );
}

function fail(
  operation: NativeAgentProviderOperation,
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  path: string | undefined,
  detail: string
) {
  return Effect.fail(claudeError(operation, reason, commandPhase, path, detail));
}

function claudeError(
  operation: NativeAgentProviderOperation,
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  path: string | undefined,
  detail: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider: "claude",
    operation,
    reason,
    commandPhase,
    ...(path === undefined ? {} : { path }),
    detail: detail.slice(0, MAX_DETAIL),
  });
}
