import type {
  NativeAgentProviderFailure,
  NativeAgentProviderOperation,
  NativeProviderCommandPhase,
  NativeProviderMcpServerAddInput,
  NativeProviderMcpServerObservation,
  NativeProviderMcpServerRemoveInput,
  NativeProviderMutationResult,
} from "@habitat-ai/resource-native-agent-provider";
import {
  MAX_NATIVE_PROVIDER_MCP_SERVERS,
  ObservedMcpServerNameSchema,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect, Result } from "effect";
import { Value } from "typebox/value";
import {
  type EffectPlatformNodeProviderKernel,
  requireMcpServerAddInput,
  requireMcpServerRemoveInput,
  rollbackWriteAheadMcpLedger,
} from "#native-agent-provider-effect-platform-node";
import { sweepAntigravityTransientArtifacts } from "./ledger.js";

const MAX_OBSERVED_URL_LENGTH = 4_096;

/**
 * Reads and permissively normalizes Antigravity's offline `<geminiRoot>/config/mcp_config.json`
 * `mcpServers` entries without invoking network-probing CLI commands.
 */
export function readAntigravityLiveMcpServers(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<readonly NativeProviderMcpServerObservation[], NativeAgentProviderFailure> {
  return kernel
    .readAntigravityMcpConfigJson(operation, commandPhase)
    .pipe(
      Effect.flatMap((mcpConfig) => decodeAntigravityMcpServers(operation, commandPhase, mcpConfig))
    );
}

/**
 * Executes a serialized Antigravity user-scope HTTP MCP add (`agy mcp add --type http`) guarded by
 * preflight unmanaged-upsert checks, write-ahead ledger ownership under `<geminiRoot>/config/`,
 * and rollback on confirmed absence after a failed command.
 */
export function addAntigravityMcpServer(
  kernel: EffectPlatformNodeProviderKernel,
  request: NativeProviderMcpServerAddInput
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return kernel.serialized(
    "mcp-add",
    requireMcpServerAddInput("antigravity", "mcp-add", request).pipe(
      Effect.flatMap(({ name, url, ownerPluginId }) =>
        Effect.gen(function* () {
          yield* sweepAntigravityTransientArtifacts(kernel, "mcp-add");
          const previousLedger = yield* kernel.readManagedMcpLedger("mcp-add");
          const liveBefore = yield* readAntigravityLiveMcpServers(kernel, "mcp-add", "not-started");
          const previousEntry = previousLedger.find((entry) => entry.name === name);
          const existingLive = liveBefore.find((entry) => entry.name === name);
          if (
            existingLive !== undefined &&
            (previousEntry === undefined ||
              existingLive.transport !== "http" ||
              existingLive.url !== previousEntry.url)
          ) {
            return yield* Effect.fail(
              antigravityMcpFailure(
                "mcp-add",
                "InvalidInput",
                "not-started",
                `Refusing to overwrite unmanaged MCP server ${name}`
              )
            );
          }

          const nextLedger = [
            ...previousLedger.filter((entry) => entry.name !== name),
            Object.freeze({ name, url, ownerPluginId }),
          ];
          yield* kernel.writeManagedMcpLedger("mcp-add", nextLedger, "not-started");

          const attempt = yield* Effect.result(
            kernel.mutation("mcp-add", ["mcp", "add", "--type", "http", name, url])
          );
          if (Result.isSuccess(attempt)) {
            return attempt.success;
          }
          if (attempt.failure.commandPhase === "not-started") {
            return yield* rollbackWriteAheadMcpLedger(
              kernel.writeManagedMcpLedger,
              previousLedger,
              attempt.failure
            );
          }
          const liveAfterAttempt = yield* Effect.result(
            readAntigravityLiveMcpServers(kernel, "mcp-add", attempt.failure.commandPhase)
          );
          if (Result.isSuccess(liveAfterAttempt)) {
            const liveAfter = liveAfterAttempt.success.find((entry) => entry.name === name);
            if (
              liveAfter === undefined ||
              liveAfter.transport !== "http" ||
              liveAfter.url !== url
            ) {
              return yield* rollbackWriteAheadMcpLedger(
                kernel.writeManagedMcpLedger,
                previousLedger,
                attempt.failure
              );
            }
          }
          return yield* Effect.fail(attempt.failure);
        })
      )
    )
  );
}

/**
 * Executes a serialized Antigravity user-scope MCP removal guarded by exact ledger URL ownership
 * and prunes orphan ledger records without invoking `agy mcp remove` when already absent.
 */
export function removeAntigravityMcpServer(
  kernel: EffectPlatformNodeProviderKernel,
  request: NativeProviderMcpServerRemoveInput
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return kernel.serialized(
    "mcp-remove",
    requireMcpServerRemoveInput("antigravity", "mcp-remove", request).pipe(
      Effect.flatMap((name) =>
        Effect.gen(function* () {
          yield* sweepAntigravityTransientArtifacts(kernel, "mcp-remove");
          const currentLedger = yield* kernel.readManagedMcpLedger("mcp-remove");
          const liveBefore = yield* readAntigravityLiveMcpServers(
            kernel,
            "mcp-remove",
            "not-started"
          );
          const ledgerEntry = currentLedger.find((entry) => entry.name === name);
          const liveEntry = liveBefore.find((entry) => entry.name === name);

          if (liveEntry === undefined) {
            if (ledgerEntry !== undefined) {
              yield* kernel.writeManagedMcpLedger(
                "mcp-remove",
                currentLedger.filter((entry) => entry.name !== name),
                "not-started"
              );
            }
            return Object.freeze({
              provider: "antigravity",
              operation: "mcp-remove",
              commandPhase: "command-returned",
            }) satisfies NativeProviderMutationResult;
          }

          if (
            ledgerEntry === undefined ||
            liveEntry.transport !== "http" ||
            liveEntry.url !== ledgerEntry.url
          ) {
            return yield* Effect.fail(
              antigravityMcpFailure(
                "mcp-remove",
                "InvalidInput",
                "not-started",
                `Refusing to remove unmanaged MCP server ${name}`
              )
            );
          }

          const attempt = yield* Effect.result(
            kernel.mutation("mcp-remove", ["mcp", "remove", name])
          );
          if (Result.isSuccess(attempt)) {
            yield* pruneManagedMcpLedgerEntry(kernel, name, "command-returned");
            return attempt.success;
          }
          if (attempt.failure.commandPhase !== "command-returned") {
            return yield* Effect.fail(attempt.failure);
          }
          const liveAfterAttempt = yield* Effect.result(
            readAntigravityLiveMcpServers(kernel, "mcp-remove", "command-returned")
          );
          if (
            Result.isSuccess(liveAfterAttempt) &&
            !liveAfterAttempt.success.some((entry) => entry.name === name)
          ) {
            yield* pruneManagedMcpLedgerEntry(kernel, name, "command-returned");
            return Object.freeze({
              provider: "antigravity",
              operation: "mcp-remove",
              commandPhase: "command-returned",
            }) satisfies NativeProviderMutationResult;
          }
          return yield* Effect.fail(attempt.failure);
        })
      )
    )
  );
}

function decodeAntigravityMcpServers(
  operation: NativeAgentProviderOperation,
  commandPhase: NativeProviderCommandPhase,
  mcpConfig: unknown
): Effect.Effect<readonly NativeProviderMcpServerObservation[], NativeAgentProviderFailure> {
  if (mcpConfig === null) return Effect.succeed(Object.freeze([]));
  if (!isPlainRecord(mcpConfig)) {
    return Effect.fail(
      antigravityMcpFailure(
        operation,
        "ProtocolFailed",
        commandPhase,
        "Antigravity mcp_config.json top-level value must be a JSON object"
      )
    );
  }
  const rawServers = Reflect.get(mcpConfig, "mcpServers");
  if (rawServers === undefined || rawServers === null) {
    return Effect.succeed(Object.freeze([]));
  }
  if (!isPlainRecord(rawServers)) {
    return Effect.fail(
      antigravityMcpFailure(
        operation,
        "ProtocolFailed",
        commandPhase,
        "Antigravity mcp_config.json mcpServers must be a JSON object"
      )
    );
  }
  const entries = Object.entries(rawServers).filter(
    ([name]) => name !== "__proto__" && Value.Check(ObservedMcpServerNameSchema, name)
  );
  if (entries.length > MAX_NATIVE_PROVIDER_MCP_SERVERS) {
    return Effect.fail(
      antigravityMcpFailure(
        operation,
        "LimitExceeded",
        commandPhase,
        "Antigravity mcp_config.json MCP server count exceeds the resource limit"
      )
    );
  }
  return Effect.succeed(
    Object.freeze(entries.map(([name, entry]) => normalizeAntigravityMcpServer(name, entry)))
  );
}

const ALLOWED_HTTP_ENTRY_KEYS = new Set(["serverUrl", "url", "disabled", "type"]);

function normalizeAntigravityMcpServer(
  name: string,
  entry: unknown
): NativeProviderMcpServerObservation {
  if (!isPlainRecord(entry)) {
    return Object.freeze({
      name,
      transport: "other" as const,
      url: null,
      enabled: null,
    });
  }
  const rawDisabled = Reflect.get(entry, "disabled");
  if (rawDisabled !== undefined && typeof rawDisabled !== "boolean") {
    return Object.freeze({
      name,
      transport: "other" as const,
      url: null,
      enabled: null,
    });
  }
  const enabled = typeof rawDisabled === "boolean" ? !rawDisabled : true;

  const rawType = Reflect.get(entry, "type");
  const hasCustomConfig =
    Object.keys(entry).some((key) => !ALLOWED_HTTP_ENTRY_KEYS.has(key)) ||
    (rawType !== undefined && rawType !== "http");

  const rawServerUrl = Reflect.get(entry, "serverUrl");
  const rawUrl = Reflect.get(entry, "url");
  let validUrl: string | null = null;
  if (
    (rawServerUrl === undefined || typeof rawServerUrl === "string") &&
    (rawUrl === undefined || typeof rawUrl === "string") &&
    !(rawServerUrl !== undefined && rawUrl !== undefined && rawServerUrl !== rawUrl)
  ) {
    const candidate = rawServerUrl !== undefined ? rawServerUrl : rawUrl;
    if (
      typeof candidate === "string" &&
      candidate.length > 0 &&
      candidate.length <= MAX_OBSERVED_URL_LENGTH
    ) {
      validUrl = candidate;
    }
  }

  if (!hasCustomConfig && validUrl !== null) {
    return Object.freeze({
      name,
      transport: "http" as const,
      url: validUrl,
      enabled,
    });
  }
  return Object.freeze({
    name,
    transport: "other" as const,
    url: null,
    enabled,
  });
}

function pruneManagedMcpLedgerEntry(
  kernel: EffectPlatformNodeProviderKernel,
  name: string,
  commandPhase: NativeProviderCommandPhase
): Effect.Effect<void, NativeAgentProviderFailure> {
  return kernel.readManagedMcpLedger("mcp-remove").pipe(
    Effect.mapError((error) =>
      error.commandPhase === commandPhase ? error : Object.freeze({ ...error, commandPhase })
    ),
    Effect.flatMap((current) => {
      const next = current.filter((entry) => entry.name !== name);
      return next.length === current.length
        ? Effect.void
        : kernel.writeManagedMcpLedger("mcp-remove", next, commandPhase);
    })
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function antigravityMcpFailure(
  operation: NativeAgentProviderOperation,
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  detail: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider: "antigravity",
    operation,
    reason,
    commandPhase,
    detail,
  });
}
