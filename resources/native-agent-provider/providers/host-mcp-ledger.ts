import { randomUUID } from "node:crypto";
import { rmdir } from "node:fs/promises";
import { Effect, type FileSystem, Option, type Path, type PlatformError } from "effect";
import { parse as parseToml } from "smol-toml";
import { Type } from "typebox";
import { Value } from "typebox/value";

import type {
  NativeAgentProviderFailure,
  NativeAgentProviderId,
  NativeAgentProviderOperation,
  NativeManagedMcpServerRecord,
  NativeProviderCommandPhase,
} from "../contract";
import { MAX_NATIVE_PROVIDER_MCP_SERVERS, NativeManagedMcpServerRecordSchema } from "../contract";

const MAX_HOME_JSON_FILE_BYTES = 4 * 1_024 * 1_024;
const MAX_CLAUDE_USER_CONFIG_BYTES = 64 * 1_024 * 1_024;
const MAX_CODEX_CONFIG_BYTES = 16 * 1_024 * 1_024;
const USER_CONFIG_READ_RETRIES = 2;
const USER_CONFIG_RETRY_DELAY = "25 millis";
const MAX_FAILURE_DETAIL = 4_096;

/** Reserved provider-home ledger filename outside installed plugin directories. */
export const HOST_MCP_LEDGER_FILENAME = ".habitat-host-mcp-ledger.json";
const CURRENT_SIBLING_MCP_LEDGER_TEMP_PREFIX = `${HOST_MCP_LEDGER_FILENAME}.tmp-`;
const LEGACY_MKDTEMP_MCP_LEDGER_DIR_PATTERN = /^\.habitat-host-mcp-ledger-[A-Za-z0-9]{6}$/u;
const LEDGER_TEMP_PID_SUFFIX_PATTERN = /^([1-9][0-9]{0,9})-[0-9]+-/u;
const NON_PID_LEDGER_TEMP_STALE_MS = 10 * 60_000;

/** Returns true unless `process.kill(pid, 0)` throws `ESRCH` (any non-`ESRCH` error, including `EPERM`, counts as alive). */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    const code =
      typeof cause === "object" && cause !== null ? Reflect.get(cause, "code") : undefined;
    return code !== "ESRCH";
  }
}

/**
 * Decides whether a ledger `.tmp-*` regular file is safe to sweep without deleting another
 * live process's in-flight atomic write.
 */
export function shouldSweepLedgerTempFile(
  filename: string,
  prefix: string,
  mtimeMs: number | null,
  nowMs: number = Date.now()
): boolean {
  if (!filename.startsWith(prefix)) return false;
  const suffix = filename.slice(prefix.length);
  const pidMatch = LEDGER_TEMP_PID_SUFFIX_PATTERN.exec(suffix);
  if (pidMatch !== null) {
    const pid = Number(pidMatch[1]);
    if (Number.isSafeInteger(pid) && pid > 0) {
      return !isProcessAlive(pid);
    }
  }
  return (
    mtimeMs !== null && Number.isFinite(mtimeMs) && nowMs - mtimeMs >= NON_PID_LEDGER_TEMP_STALE_MS
  );
}

/** Returns true when a PlatformError represents POSIX `EEXIST` (`AlreadyExists`) on exclusive open. */
export function isAlreadyExistsPlatformError(cause: PlatformError.PlatformError): boolean {
  if (cause.reason._tag === "AlreadyExists") return true;
  const underlying = Reflect.get(cause.reason, "cause");
  return (
    typeof underlying === "object" &&
    underlying !== null &&
    Reflect.get(underlying, "code") === "EEXIST"
  );
}

/**
 * Removes an empty directory via POSIX `rmdir(2)` without recursion or symlink traversal,
 * treating `ENOENT` and `ENOTEMPTY`/`EEXIST` as safe no-op skips.
 */
export function removeEmptyDirectoryNonRecursive(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  candidate: string,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.tryPromise({
    try: () => rmdir(candidate),
    catch: (cause) => cause,
  }).pipe(
    Effect.catchIf(
      (cause) => {
        const code =
          typeof cause === "object" && cause !== null ? Reflect.get(cause, "code") : undefined;
        return code === "ENOENT" || code === "ENOTEMPTY" || code === "EEXIST";
      },
      () => Effect.void
    ),
    Effect.mapError((cause) =>
      failure(provider, operation, "FilesystemFailed", commandPhase, candidate, errorMessage(cause))
    )
  );
}

/**
 * Sweeps direct-child crash-temp MCP ledger artifacts in `ledgerDir` at the start of serialized
 * mutations without blocking on symlinks or deleting live-PID in-flight temp files:
 * - `.habitat-host-mcp-ledger.json.tmp-*` (`SymbolicLink` -> skip; `File` -> remove when dead-PID or stale; `Directory` -> non-recursive `rmdir`)
 * - on `claude` and `codex` only, legacy `mkdtemp` directories matching `/^\.habitat-host-mcp-ledger-[A-Za-z0-9]{6}$/u` (`SymbolicLink` -> skip; `Directory` -> non-recursive `rmdir`; `File` -> untouched)
 */
export function sweepTransientMcpLedgerArtifacts(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  ledgerDir: string,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const allowLegacyMkdtempSweep = provider === "claude" || provider === "codex";
    const entries = yield* fs.readDirectory(ledgerDir).pipe(
      mapPlatform(provider, operation, ledgerDir, commandPhase),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed([] as string[])
      )
    );
    const nowMs = Date.now();
    for (const name of [...entries].sort()) {
      const isSiblingTemp = name.startsWith(CURRENT_SIBLING_MCP_LEDGER_TEMP_PREFIX);
      const isLegacyMkdtemp =
        allowLegacyMkdtempSweep && LEGACY_MKDTEMP_MCP_LEDGER_DIR_PATTERN.test(name);
      if (!isSiblingTemp && !isLegacyMkdtemp) continue;

      const candidate = paths.join(ledgerDir, name);
      if (!isContained(paths, ledgerDir, candidate)) continue;

      const info = yield* fs.lstat(candidate).pipe(
        mapPlatform(provider, operation, candidate, commandPhase),
        Effect.catchIf(
          (error) => error.reason === "Missing",
          () => Effect.succeed(null)
        )
      );
      if (info === null || info.type === "SymbolicLink") continue;

      if (isSiblingTemp) {
        if (info.type === "File") {
          const mtimeMs = Option.isSome(info.mtime) ? info.mtime.value.getTime() : null;
          if (
            shouldSweepLedgerTempFile(name, CURRENT_SIBLING_MCP_LEDGER_TEMP_PREFIX, mtimeMs, nowMs)
          ) {
            yield* fs.remove(candidate).pipe(
              mapPlatform(provider, operation, candidate, commandPhase),
              Effect.catchIf(
                (error) => error.reason === "Missing",
                () => Effect.void
              )
            );
          }
        } else if (info.type === "Directory") {
          yield* removeEmptyDirectoryNonRecursive(provider, operation, candidate, commandPhase);
        }
      } else if (info.type === "Directory") {
        yield* removeEmptyDirectoryNonRecursive(provider, operation, candidate, commandPhase);
      }
    }
  });
}

/** Normalized inventory observation options validated at the resource boundary. */
export type NormalizedInventoryOptions = Readonly<{
  observeMcpServers: boolean;
  observePluginConfigForMarketplace: string | undefined;
  relevantOwnerPluginIds: readonly string[] | undefined;
}>;

const HostMcpLedgerSchema = Type.Readonly(
  Type.Object(
    {
      schemaVersion: Type.Literal(1),
      servers: Type.Readonly(
        Type.Array(NativeManagedMcpServerRecordSchema, {
          maxItems: MAX_NATIVE_PROVIDER_MCP_SERVERS,
        })
      ),
    },
    { additionalProperties: false }
  )
);

/**
 * Decides whether inventory must inspect live user-scope MCP configuration based on caller flags
 * and relevant managed ledger records.
 */
export function shouldObserveProviderMcpConfig(
  options: NormalizedInventoryOptions,
  managedMcpServers: readonly NativeManagedMcpServerRecord[]
): boolean {
  if (options.observeMcpServers) return true;
  if (options.relevantOwnerPluginIds === undefined) {
    return managedMcpServers.length > 0;
  }
  const relevantOwners = new Set<string>(options.relevantOwnerPluginIds);
  return managedMcpServers.some((entry) => relevantOwners.has(entry.ownerPluginId));
}

/**
 * Fails closed when `CLAUDE_CODE_CUSTOM_OAUTH_URL` is non-empty (untrimmed), which redirects
 * native Claude user-scope MCP commands to an OAuth-suffixed `.claude-<suffix>.json` file.
 */
export function requireSupportedClaudeOAuthEnvironment(
  operation: NativeAgentProviderOperation,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<void, NativeAgentProviderFailure> {
  const raw = process.env.CLAUDE_CODE_CUSTOM_OAUTH_URL;
  if (raw !== undefined && raw.length > 0) {
    return fail(
      "claude",
      operation,
      "InvalidInput",
      commandPhase,
      undefined,
      "Claude custom OAuth environment (CLAUDE_CODE_CUSTOM_OAUTH_URL) is unsupported for user-scope MCP convergence"
    );
  }
  return Effect.void;
}

/**
 * Restores the previous managed MCP ledger after a failed `mcp-add` whose target server is not
 * present at the desired URL, combining any rollback write error onto the originating failure.
 */
export function rollbackWriteAheadMcpLedger(
  writeLedger: (
    operation: NativeAgentProviderOperation,
    servers: readonly NativeManagedMcpServerRecord[],
    commandPhase?: NativeProviderCommandPhase
  ) => Effect.Effect<void, NativeAgentProviderFailure>,
  previousLedger: readonly NativeManagedMcpServerRecord[],
  originFailure: NativeAgentProviderFailure
): Effect.Effect<never, NativeAgentProviderFailure> {
  return Effect.result(writeLedger("mcp-add", previousLedger, originFailure.commandPhase)).pipe(
    Effect.flatMap((rollbackAttempt) => {
      if (rollbackAttempt._tag === "Success") {
        return Effect.fail(originFailure);
      }
      const combinedDetail =
        `${originFailure.detail}; ledger rollback also failed: ${rollbackAttempt.failure.detail}`.slice(
          0,
          MAX_FAILURE_DETAIL
        );
      return Effect.fail(
        Object.freeze({
          ...originFailure,
          detail: combinedDetail,
        })
      );
    })
  );
}

/**
 * Reads and validates `<home>/.habitat-host-mcp-ledger.json` (or
 * `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on Antigravity), returning an empty list
 * when absent and failing closed on aliased, oversized, or schema-invalid files.
 */
export function readProviderManagedMcpLedger(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  geminiRoot: string = home
): Effect.Effect<readonly NativeManagedMcpServerRecord[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const ledgerDir =
      provider === "antigravity"
        ? yield* resolveExistingAntigravityConfigDir(
            fs,
            paths,
            provider,
            operation,
            home,
            geminiRoot,
            "not-started"
          )
        : home;
    if (ledgerDir === null) return Object.freeze([]);
    const raw = yield* readBoundedOptionalHomeJson(
      fs,
      paths,
      provider,
      operation,
      ledgerDir,
      HOST_MCP_LEDGER_FILENAME
    );
    if (raw === null) return Object.freeze([]);
    const ledgerPath = paths.join(ledgerDir, HOST_MCP_LEDGER_FILENAME);
    if (!Value.Check(HostMcpLedgerSchema, raw)) {
      return yield* fail(
        provider,
        operation,
        "ProtocolFailed",
        "not-started",
        ledgerPath,
        "Provider host MCP ledger did not match expected schema"
      );
    }
    const names = raw.servers.map((entry) => entry.name);
    if (new Set(names).size !== names.length) {
      return yield* fail(
        provider,
        operation,
        "ProtocolFailed",
        "not-started",
        ledgerPath,
        "Provider host MCP ledger contains duplicate server names"
      );
    }
    return Object.freeze(
      [...raw.servers]
        .map((entry) => Object.freeze({ ...entry }))
        .sort((left, right) => compareText(left.name, right.name))
    );
  });
}

/**
 * Atomically writes `<home>/.habitat-host-mcp-ledger.json` (or
 * `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on Antigravity) within the explicit
 * provider home while preserving the caller's native command phase on any filesystem failure.
 */
export function writeProviderManagedMcpLedger(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  servers: readonly NativeManagedMcpServerRecord[],
  commandPhase: NativeProviderCommandPhase = "not-started",
  geminiRoot: string = home
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const candidateLedgerDir = provider === "antigravity" ? paths.join(geminiRoot, "config") : home;
    const candidateLedgerPath = paths.join(candidateLedgerDir, HOST_MCP_LEDGER_FILENAME);
    if (!isContained(paths, home, candidateLedgerPath)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        commandPhase,
        candidateLedgerPath,
        "Provider host MCP ledger escaped the explicit provider home"
      );
    }
    const sorted = [...servers]
      .map((entry) => Object.freeze({ ...entry }))
      .sort((left, right) => compareText(left.name, right.name));
    const candidatePayload = { schemaVersion: 1 as const, servers: sorted };
    if (
      !Value.Check(HostMcpLedgerSchema, candidatePayload) ||
      new Set(sorted.map((entry) => entry.name)).size !== sorted.length
    ) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        commandPhase,
        candidateLedgerPath,
        "Provider host MCP ledger write payload is invalid"
      );
    }
    const ledgerDir =
      provider === "antigravity"
        ? yield* ensureWritableAntigravityConfigDir(
            fs,
            paths,
            provider,
            operation,
            home,
            geminiRoot,
            commandPhase
          )
        : home;
    const ledgerPath = paths.join(ledgerDir, HOST_MCP_LEDGER_FILENAME);
    const existing = yield* fs.lstat(ledgerPath).pipe(
      mapPlatform(provider, operation, ledgerPath, commandPhase),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (existing !== null) {
      if (existing.type === "SymbolicLink") {
        return yield* fail(
          provider,
          operation,
          "Aliased",
          commandPhase,
          ledgerPath,
          "Provider host MCP ledger path is aliased"
        );
      }
      if (existing.type !== "File") {
        return yield* fail(
          provider,
          operation,
          "UnsupportedEntry",
          commandPhase,
          ledgerPath,
          "Provider host MCP ledger entry is not a regular file"
        );
      }
      const resolved = yield* fs
        .realPath(ledgerPath)
        .pipe(mapPlatform(provider, operation, ledgerPath, commandPhase));
      if (resolved !== ledgerPath) {
        return yield* fail(
          provider,
          operation,
          "Aliased",
          commandPhase,
          ledgerPath,
          "Provider host MCP ledger path is aliased"
        );
      }
    }
    const serialized = `${JSON.stringify(candidatePayload, null, 2)}\n`;
    const tempName = `${HOST_MCP_LEDGER_FILENAME}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
    const tempPath = paths.join(ledgerDir, tempName);
    yield* Effect.acquireUseRelease(
      fs.writeFileString(tempPath, serialized, { flag: "wx", mode: 0o600 }).pipe(
        Effect.tapError((cause) =>
          isAlreadyExistsPlatformError(cause)
            ? Effect.void
            : fs.remove(tempPath, { force: true }).pipe(Effect.ignore)
        ),
        mapPlatform(provider, operation, tempPath, commandPhase),
        Effect.as(tempPath)
      ),
      (createdTemp) =>
        fs
          .rename(createdTemp, ledgerPath)
          .pipe(mapPlatform(provider, operation, ledgerPath, commandPhase)),
      (createdTemp) => fs.remove(createdTemp, { force: true }).pipe(Effect.ignore)
    );
  });
}

/**
 * Reads an optional bounded JSON file strictly inside the explicit provider home without following
 * symbolic links.
 */
export function readBoundedOptionalHomeJson(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  relativePathInput: string
): Effect.Effect<unknown, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const relativePath = canonicalRelativeFile(relativePathInput);
    if (relativePath === undefined) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        relativePathInput,
        "Provider home JSON path must be one canonical relative POSIX file path"
      );
    }
    const candidate = paths.join(home, ...relativePath.split("/"));
    if (!isContained(paths, home, candidate)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        candidate,
        "Provider home JSON path escaped the explicit provider home"
      );
    }
    const linkStatus = yield* fs.lstat(candidate).pipe(
      mapPlatform(provider, operation, candidate, "not-started"),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (linkStatus === null) return null;
    if (linkStatus.type === "SymbolicLink") {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        candidate,
        "Provider home JSON path is aliased"
      );
    }
    const resolved = yield* fs.realPath(candidate).pipe(
      mapPlatform(provider, operation, candidate, "not-started"),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (resolved === null) return null;
    if (resolved !== candidate) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        candidate,
        "Provider home JSON path is aliased"
      );
    }
    const status = yield* fs.stat(candidate).pipe(
      mapPlatform(provider, operation, candidate, "not-started"),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (status === null) return null;
    const size = Number(status.size);
    if (status.type !== "File") {
      return yield* fail(
        provider,
        operation,
        "UnsupportedEntry",
        "not-started",
        candidate,
        "Provider home JSON entry is not a regular file"
      );
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_HOME_JSON_FILE_BYTES) {
      return yield* fail(
        provider,
        operation,
        "LimitExceeded",
        "not-started",
        candidate,
        "Provider home JSON file exceeds bounded limit"
      );
    }
    const bytes = yield* fs.readFile(candidate).pipe(
      mapPlatform(provider, operation, candidate, "not-started"),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (bytes === null) return null;
    if (bytes.byteLength !== size) {
      return yield* fail(
        provider,
        operation,
        "FilesystemFailed",
        "not-started",
        candidate,
        "Provider home JSON file size changed while reading"
      );
    }
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: (cause) =>
        failure(
          provider,
          operation,
          "ProtocolFailed",
          "not-started",
          candidate,
          errorMessage(cause)
        ),
    });
    return yield* Effect.try({
      try: (): unknown => JSON.parse(text),
      catch: (cause) =>
        failure(provider, operation, "InvalidJson", "not-started", candidate, errorMessage(cause)),
    });
  });
}

/**
 * Dynamically resolves and reads Claude's active user-scope JSON configuration, checking OAuth
 * environment safety and honoring non-empty legacy `<home>/.config.json` precedence before
 * falling back to `<configRoot>/.claude.json`.
 */
export function resolveActiveClaudeUserConfigJson(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  primaryConfigRoot: string,
  primaryCandidate: string,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<unknown, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    yield* requireSupportedClaudeOAuthEnvironment(operation, commandPhase);
    const legacyCandidate = paths.join(home, ".config.json");
    const legacyResult = yield* readResilientConfigFile({
      fs,
      paths,
      provider,
      operation,
      configRoot: home,
      candidate: legacyCandidate,
      maxBytes: MAX_CLAUDE_USER_CONFIG_BYTES,
      label: "Claude legacy user configuration",
      commandPhase,
      treatZeroByteAsAbsent: true,
      retryOnceOnEmptyText: false,
      parse: (text) =>
        Effect.try({
          try: (): unknown => JSON.parse(text),
          catch: (cause) =>
            failure(
              provider,
              operation,
              "InvalidJson",
              commandPhase,
              legacyCandidate,
              errorMessage(cause)
            ),
        }),
    });
    if (legacyResult.present) {
      return legacyResult.value;
    }
    const primaryResult = yield* readResilientConfigFile({
      fs,
      paths,
      provider,
      operation,
      configRoot: primaryConfigRoot,
      candidate: primaryCandidate,
      maxBytes: MAX_CLAUDE_USER_CONFIG_BYTES,
      label: "Claude user configuration",
      commandPhase,
      treatZeroByteAsAbsent: false,
      retryOnceOnEmptyText: false,
      parse: (text) =>
        Effect.try({
          try: (): unknown => JSON.parse(text),
          catch: (cause) =>
            failure(
              provider,
              operation,
              "InvalidJson",
              commandPhase,
              primaryCandidate,
              errorMessage(cause)
            ),
        }),
    });
    return primaryResult.present ? primaryResult.value : null;
  });
}

/**
 * Reads Codex's `<CODEX_HOME>/config.toml` offline with a 16 MiB bound, non-symlink containment
 * checks, a single 25ms re-read when a present `config.toml` is transiently `0` bytes (or empty),
 * and bounded retries against mid-write TOML truncation.
 */
export function readResilientCodexConfigToml(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<unknown, NativeAgentProviderFailure> {
  const candidate = paths.join(home, "config.toml");
  return readResilientConfigFile({
    fs,
    paths,
    provider,
    operation,
    configRoot: home,
    candidate,
    maxBytes: MAX_CODEX_CONFIG_BYTES,
    label: "Codex configuration",
    commandPhase,
    treatZeroByteAsAbsent: false,
    retryOnceOnEmptyText: true,
    parse: (text) =>
      Effect.try({
        try: (): unknown => parseToml(text),
        catch: (cause) =>
          failure(
            provider,
            operation,
            "ProtocolFailed",
            commandPhase,
            candidate,
            errorMessage(cause)
          ),
      }),
  }).pipe(Effect.map((result) => (result.present ? result.value : null)));
}

/**
 * Reads Antigravity's `<geminiRoot>/config/mcp_config.json` offline with a 4 MiB bound,
 * non-symlink containment checks on `<geminiRoot>`, `<geminiRoot>/config`, and `mcp_config.json`,
 * and bounded 25ms retries against `0`-byte or mid-write JSON truncation, treating persistently
 * empty or whitespace-only files as absent (`null`).
 */
export function readResilientAntigravityMcpConfigJson(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  geminiRoot: string,
  commandPhase: NativeProviderCommandPhase = "not-started"
): Effect.Effect<unknown, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const configDir = yield* resolveExistingAntigravityConfigDir(
      fs,
      paths,
      provider,
      operation,
      home,
      geminiRoot,
      commandPhase
    );
    if (configDir === null) return null;
    const candidate = paths.join(configDir, "mcp_config.json");
    const result = yield* readResilientConfigFile({
      fs,
      paths,
      provider,
      operation,
      configRoot: configDir,
      candidate,
      maxBytes: MAX_HOME_JSON_FILE_BYTES,
      label: "Antigravity MCP configuration",
      commandPhase,
      treatZeroByteAsAbsent: false,
      retryOnceOnEmptyText: true,
      parse: (text) =>
        text.trim().length === 0
          ? Effect.succeed(null)
          : Effect.try({
              try: (): unknown => JSON.parse(text),
              catch: (cause) =>
                failure(
                  provider,
                  operation,
                  "InvalidJson",
                  commandPhase,
                  candidate,
                  errorMessage(cause)
                ),
            }),
    });
    return result.present ? result.value : null;
  });
}

function resolveExistingAntigravityConfigDir(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  geminiRoot: string,
  commandPhase: NativeProviderCommandPhase
): Effect.Effect<string | null, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const configDir = paths.join(geminiRoot, "config");
    if (!isContained(paths, home, configDir)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        commandPhase,
        configDir,
        "Antigravity config directory escaped the explicit provider home"
      );
    }
    const verifiedGeminiRoot = yield* verifyOptionalCanonicalDirectory(
      fs,
      provider,
      operation,
      geminiRoot,
      "Antigravity .gemini directory",
      commandPhase
    );
    if (verifiedGeminiRoot === null) return null;
    return yield* verifyOptionalCanonicalDirectory(
      fs,
      provider,
      operation,
      configDir,
      "Antigravity config directory",
      commandPhase
    );
  });
}

function ensureWritableAntigravityConfigDir(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  geminiRoot: string,
  commandPhase: NativeProviderCommandPhase
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const configDir = paths.join(geminiRoot, "config");
    if (!isContained(paths, home, configDir) || !isContained(paths, geminiRoot, configDir)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        commandPhase,
        configDir,
        "Antigravity config directory escaped the explicit provider home"
      );
    }
    yield* verifyOptionalCanonicalDirectory(
      fs,
      provider,
      operation,
      geminiRoot,
      "Antigravity .gemini directory",
      commandPhase
    );
    yield* verifyOptionalCanonicalDirectory(
      fs,
      provider,
      operation,
      configDir,
      "Antigravity config directory",
      commandPhase
    );
    yield* fs
      .makeDirectory(configDir, { recursive: true })
      .pipe(mapPlatform(provider, operation, configDir, commandPhase));
    const verifiedGeminiRoot = yield* verifyOptionalCanonicalDirectory(
      fs,
      provider,
      operation,
      geminiRoot,
      "Antigravity .gemini directory",
      commandPhase
    );
    const verifiedConfigDir = yield* verifyOptionalCanonicalDirectory(
      fs,
      provider,
      operation,
      configDir,
      "Antigravity config directory",
      commandPhase
    );
    if (verifiedGeminiRoot === null || verifiedConfigDir === null) {
      return yield* fail(
        provider,
        operation,
        "FilesystemFailed",
        commandPhase,
        configDir,
        "Antigravity config directory could not be created"
      );
    }
    return verifiedConfigDir;
  });
}

function verifyOptionalCanonicalDirectory(
  fs: FileSystem.FileSystem,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  candidate: string,
  label: string,
  commandPhase: NativeProviderCommandPhase
): Effect.Effect<string | null, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const linkStatus = yield* fs.lstat(candidate).pipe(
      mapPlatform(provider, operation, candidate, commandPhase),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (linkStatus === null) return null;
    if (linkStatus.type === "SymbolicLink") {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        commandPhase,
        candidate,
        `${label} path is aliased`
      );
    }
    if (linkStatus.type !== "Directory") {
      return yield* fail(
        provider,
        operation,
        "UnsupportedEntry",
        commandPhase,
        candidate,
        `${label} entry is not a directory`
      );
    }
    const resolved = yield* fs.realPath(candidate).pipe(
      mapPlatform(provider, operation, candidate, commandPhase),
      Effect.catchIf(
        (error) => error.reason === "Missing",
        () => Effect.succeed(null)
      )
    );
    if (resolved === null) return null;
    if (resolved !== candidate) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        commandPhase,
        candidate,
        `${label} path is aliased`
      );
    }
    return candidate;
  });
}

interface ResilientConfigReadInput {
  readonly fs: FileSystem.FileSystem;
  readonly paths: Path.Path;
  readonly provider: NativeAgentProviderId;
  readonly operation: NativeAgentProviderOperation;
  readonly configRoot: string;
  readonly candidate: string;
  readonly maxBytes: number;
  readonly label: string;
  readonly commandPhase: NativeProviderCommandPhase;
  readonly treatZeroByteAsAbsent: boolean;
  readonly retryOnceOnEmptyText: boolean;
  readonly parse: (text: string) => Effect.Effect<unknown, NativeAgentProviderFailure>;
}

type ResilientConfigReadOutcome =
  | Readonly<{ present: false }>
  | Readonly<{ present: true; value: unknown }>;

function readResilientConfigFile(
  input: ResilientConfigReadInput
): Effect.Effect<ResilientConfigReadOutcome, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const { fs, paths, provider, operation, configRoot, candidate, maxBytes, label, commandPhase } =
      input;
    if (!isContained(paths, configRoot, candidate)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        commandPhase,
        candidate,
        `${label} path escaped its resolved home`
      );
    }
    let lastError: NativeAgentProviderFailure | undefined;
    for (let attempt = 0; attempt <= USER_CONFIG_READ_RETRIES; attempt += 1) {
      if (attempt > 0) {
        yield* Effect.sleep(USER_CONFIG_RETRY_DELAY);
      }
      const linkStatus = yield* fs.lstat(candidate).pipe(
        mapPlatform(provider, operation, candidate, commandPhase),
        Effect.catchIf(
          (error) => error.reason === "Missing",
          () => Effect.succeed(null)
        )
      );
      if (linkStatus === null) return Object.freeze({ present: false as const });
      if (linkStatus.type === "SymbolicLink") {
        return yield* fail(
          provider,
          operation,
          "Aliased",
          commandPhase,
          candidate,
          `${label} path is aliased`
        );
      }
      const resolved = yield* fs.realPath(candidate).pipe(
        mapPlatform(provider, operation, candidate, commandPhase),
        Effect.catchIf(
          (error) => error.reason === "Missing",
          () => Effect.succeed(null)
        )
      );
      if (resolved === null) return Object.freeze({ present: false as const });
      if (resolved !== candidate) {
        return yield* fail(
          provider,
          operation,
          "Aliased",
          commandPhase,
          candidate,
          `${label} path is aliased`
        );
      }
      const status = yield* fs.stat(candidate).pipe(
        mapPlatform(provider, operation, candidate, commandPhase),
        Effect.catchIf(
          (error) => error.reason === "Missing",
          () => Effect.succeed(null)
        )
      );
      if (status === null) return Object.freeze({ present: false as const });
      const size = Number(status.size);
      if (status.type !== "File") {
        return yield* fail(
          provider,
          operation,
          "UnsupportedEntry",
          commandPhase,
          candidate,
          `${label} entry is not a regular file`
        );
      }
      if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
        return yield* fail(
          provider,
          operation,
          "LimitExceeded",
          commandPhase,
          candidate,
          `${label} file exceeds bounded limit`
        );
      }
      if (input.treatZeroByteAsAbsent && size === 0) {
        return Object.freeze({ present: false as const });
      }
      const bytes = yield* fs.readFile(candidate).pipe(
        mapPlatform(provider, operation, candidate, commandPhase),
        Effect.catchIf(
          (error) => error.reason === "Missing",
          () => Effect.succeed(null)
        )
      );
      if (bytes === null) return Object.freeze({ present: false as const });
      if (bytes.byteLength !== size) {
        lastError = failure(
          provider,
          operation,
          "FilesystemFailed",
          commandPhase,
          candidate,
          `${label} file size changed while reading`
        );
        continue;
      }
      const decoded = yield* Effect.result(
        Effect.try({
          try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
          catch: (cause) =>
            failure(
              provider,
              operation,
              "ProtocolFailed",
              commandPhase,
              candidate,
              errorMessage(cause)
            ),
        })
      );
      if (decoded._tag === "Failure") {
        lastError = decoded.failure;
        continue;
      }
      if (input.treatZeroByteAsAbsent && decoded.success === "") {
        return Object.freeze({ present: false as const });
      }
      if (input.retryOnceOnEmptyText && attempt === 0 && decoded.success.trim().length === 0) {
        continue;
      }
      const parsed = yield* Effect.result(input.parse(decoded.success));
      if (parsed._tag === "Success") {
        return Object.freeze({ present: true as const, value: parsed.success });
      }
      lastError = parsed.failure;
    }
    return yield* Effect.fail(
      lastError ??
        failure(
          provider,
          operation,
          "FilesystemFailed",
          commandPhase,
          candidate,
          `${label} file could not be read`
        )
    );
  });
}

function canonicalRelativeFile(input: string): string | undefined {
  if (input.length === 0 || input.length > 1_024 || input.includes("\\") || input.startsWith("/")) {
    return undefined;
  }
  const segments = input.split("/");
  return segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ? undefined
    : segments.join("/");
}

function isContained(paths: Path.Path, root: string, candidate: string): boolean {
  const relative = paths.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${paths.sep}`) &&
    !paths.isAbsolute(relative)
  );
}

function mapPlatform(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  candidate: string | undefined,
  phase: NativeProviderCommandPhase,
  fallback: NativeAgentProviderFailure["reason"] = "FilesystemFailed"
) {
  return <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        platformFailure(provider, operation, candidate, cause, fallback, phase)
      )
    );
}

function platformFailure(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  candidate: string | undefined,
  cause: PlatformError.PlatformError,
  fallback: NativeAgentProviderFailure["reason"],
  phase: NativeProviderCommandPhase
): NativeAgentProviderFailure {
  const missing = cause.reason._tag === "NotFound";
  return failure(
    provider,
    operation,
    missing ? "Missing" : fallback,
    phase,
    candidate,
    cause.message
  );
}

function fail(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  reason: NativeAgentProviderFailure["reason"],
  phase: NativeProviderCommandPhase,
  candidate: string | undefined,
  detail: string
) {
  return Effect.fail(failure(provider, operation, reason, phase, candidate, detail));
}

function failure(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  candidate: string | undefined,
  detail: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider,
    operation,
    reason,
    commandPhase,
    ...(candidate === undefined ? {} : { path: candidate }),
    detail: detail.slice(0, MAX_FAILURE_DETAIL),
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
