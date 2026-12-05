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

const MAX_OBSERVED_URL_LENGTH = 4_096;

/**
 * Reads and permissively normalizes Codex's offline `<CODEX_HOME>/config.toml` `[mcp_servers]`
 * table without triggering network-probing `codex mcp list` commands.
 */
function readCodexLiveMcpServers(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<readonly NativeProviderMcpServerObservation[], NativeAgentProviderFailure> {
  return kernel
    .readCodexConfigToml(operation, commandPhase)
    .pipe(
      Effect.flatMap((configToml) => decodeCodexMcpServers(operation, commandPhase, configToml))
    );
}

/**
 * Executes a serialized Codex user-scope HTTP MCP add with write-ahead ledger ownership and
 * rollback on confirmed absence after a failed command.
 */
export function addCodexMcpServer(
  kernel: EffectPlatformNodeProviderKernel,
  request: NativeProviderMcpServerAddInput
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return kernel.serialized(
    "mcp-add",
    requireMcpServerAddInput("codex", "mcp-add", request).pipe(
      Effect.flatMap(({ name, url, ownerPluginId }) =>
        Effect.gen(function* () {
          yield* kernel.sweepTransientMcpLedger("mcp-add", "not-started");
          const previousLedger = yield* kernel.readManagedMcpLedger("mcp-add");
          const liveBefore = yield* readCodexLiveMcpServers(kernel, "mcp-add", "not-started");
          const previousEntry = previousLedger.find((entry) => entry.name === name);
          const existingLive = liveBefore.find((entry) => entry.name === name);
          if (
            existingLive !== undefined &&
            (previousEntry === undefined ||
              existingLive.transport !== "http" ||
              existingLive.url !== previousEntry.url)
          ) {
            return yield* Effect.fail(
              codexMcpFailure(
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
            kernel.mutation("mcp-add", ["mcp", "add", name, "--url", url])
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
            readCodexLiveMcpServers(kernel, "mcp-add", attempt.failure.commandPhase)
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
 * Executes a serialized Codex user-scope MCP removal guarded by exact ledger URL ownership and
 * prunes orphan ledger records without invoking the native CLI when already absent.
 */
export function removeCodexMcpServer(
  kernel: EffectPlatformNodeProviderKernel,
  request: NativeProviderMcpServerRemoveInput
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return kernel.serialized(
    "mcp-remove",
    requireMcpServerRemoveInput("codex", "mcp-remove", request).pipe(
      Effect.flatMap((name) =>
        Effect.gen(function* () {
          yield* kernel.sweepTransientMcpLedger("mcp-remove", "not-started");
          const currentLedger = yield* kernel.readManagedMcpLedger("mcp-remove");
          const liveBefore = yield* readCodexLiveMcpServers(kernel, "mcp-remove", "not-started");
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
              provider: "codex",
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
              codexMcpFailure(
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
            readCodexLiveMcpServers(kernel, "mcp-remove", "command-returned")
          );
          if (
            Result.isSuccess(liveAfterAttempt) &&
            !liveAfterAttempt.success.some((entry) => entry.name === name)
          ) {
            yield* pruneManagedMcpLedgerEntry(kernel, name, "command-returned");
            return Object.freeze({
              provider: "codex",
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

/** Normalizes the MCP table from an already-read Codex user configuration. */
export function decodeCodexMcpServers(
  operation: NativeAgentProviderOperation,
  commandPhase: NativeProviderCommandPhase,
  configToml: unknown
): Effect.Effect<readonly NativeProviderMcpServerObservation[], NativeAgentProviderFailure> {
  if (configToml === null) return Effect.succeed(Object.freeze([]));
  if (!isPlainRecord(configToml)) {
    return Effect.fail(
      codexMcpFailure(
        operation,
        "ProtocolFailed",
        commandPhase,
        "Codex config.toml top-level value must be a TOML table"
      )
    );
  }
  const rawServers = Reflect.get(configToml, "mcp_servers");
  if (rawServers === undefined || rawServers === null) {
    return Effect.succeed(Object.freeze([]));
  }
  if (!isPlainRecord(rawServers)) {
    return Effect.fail(
      codexMcpFailure(
        operation,
        "ProtocolFailed",
        commandPhase,
        "Codex config.toml mcp_servers must be a TOML table"
      )
    );
  }
  const entries = Object.entries(rawServers).filter(([name]) =>
    Value.Check(ObservedMcpServerNameSchema, name)
  );
  if (entries.length > MAX_NATIVE_PROVIDER_MCP_SERVERS) {
    return Effect.fail(
      codexMcpFailure(
        operation,
        "LimitExceeded",
        commandPhase,
        "Codex config.toml MCP server count exceeds the resource limit"
      )
    );
  }
  return Effect.succeed(
    Object.freeze(entries.map(([name, entry]) => normalizeCodexMcpServer(name, entry)))
  );
}

function normalizeCodexMcpServer(name: string, entry: unknown): NativeProviderMcpServerObservation {
  if (!isPlainRecord(entry)) {
    return Object.freeze({
      name,
      transport: "other" as const,
      url: null,
      enabled: true,
    });
  }
  const rawEnabled = Reflect.get(entry, "enabled");
  const hasValidEnabled = rawEnabled === undefined || typeof rawEnabled === "boolean";
  const enabled = typeof rawEnabled === "boolean" ? rawEnabled : true;
  const rawCommand = Reflect.get(entry, "command");
  const rawUrl = Reflect.get(entry, "url");
  const validUrl =
    typeof rawUrl === "string" && rawUrl.length > 0 && rawUrl.length <= MAX_OBSERVED_URL_LENGTH
      ? rawUrl
      : null;
  if (rawCommand === undefined && validUrl !== null && hasValidEnabled) {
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

function codexMcpFailure(
  operation: NativeAgentProviderOperation,
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  detail: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider: "codex",
    operation,
    reason,
    commandPhase,
    detail,
  });
}
