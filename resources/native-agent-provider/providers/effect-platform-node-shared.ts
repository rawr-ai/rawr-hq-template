import { homedir } from "node:os";
import { Effect, FileSystem, Path, type PlatformError, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

import type {
  NativeAgentProviderFailure,
  NativeAgentProviderId,
  NativeAgentProviderOperation,
  NativeManagedMcpServerRecord,
  NativeMarketplaceSource,
  NativeProviderCommandPhase,
  NativeProviderInventoryOptions,
  NativeProviderMarketplaceIdentityInput,
  NativeProviderMcpServerAddInput,
  NativeProviderMcpServerRemoveInput,
  NativeProviderMutationResult,
  NativeProviderPluginFileRead,
  NativeProviderPluginFileRequest,
  NativeProviderPluginFilesReadInput,
  NativeProviderPluginSelectorInput,
  NativeProviderSessionInput,
} from "../contract";
import {
  CanonicalGitRepositoryUrlSchema,
  NativeMarketplaceSourceSchema,
  NativeProviderInventoryOptionsSchema,
  NativeProviderMarketplaceIdentityInputSchema,
  NativeProviderMcpServerAddInputSchema,
  NativeProviderMcpServerRemoveInputSchema,
  NativeProviderPluginFilesReadInputSchema,
  NativeProviderPluginSelectorInputSchema,
  NativeProviderSessionInputSchema,
} from "../contract";
import {
  HOST_MCP_LEDGER_FILENAME,
  isAlreadyExistsPlatformError,
  isProcessAlive,
  type NormalizedInventoryOptions,
  readBoundedOptionalHomeJson,
  readProviderManagedMcpLedger,
  readResilientAntigravityMcpConfigJson,
  readResilientCodexConfigToml,
  removeEmptyDirectoryNonRecursive,
  requireSupportedClaudeOAuthEnvironment,
  resolveActiveClaudeUserConfigJson,
  rollbackWriteAheadMcpLedger,
  shouldObserveProviderMcpConfig,
  shouldSweepLedgerTempFile,
  sweepTransientMcpLedgerArtifacts,
  writeProviderManagedMcpLedger,
} from "./host-mcp-ledger";

export {
  HOST_MCP_LEDGER_FILENAME,
  isAlreadyExistsPlatformError,
  isProcessAlive,
  type NormalizedInventoryOptions,
  removeEmptyDirectoryNonRecursive,
  requireSupportedClaudeOAuthEnvironment,
  rollbackWriteAheadMcpLedger,
  shouldObserveProviderMcpConfig,
  shouldSweepLedgerTempFile,
  sweepTransientMcpLedgerArtifacts,
};

const MAX_PROCESS_OUTPUT_BYTES = 4 * 1_024 * 1_024;
const PROCESS_START_TIMEOUT = "10 seconds";
const PROCESS_RUN_TIMEOUT = "2 minutes";
const PROCESS_FORCE_KILL_AFTER = "5 seconds";
const MAX_FAILURE_DETAIL = 4_096;
const processSemaphores = new Map<string, Semaphore.Semaphore>();

/** Effect Platform services required while a concrete Node provider acquires a ready session. */
export type EffectPlatformNodeRequirements =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Path.Path;

/** Optional host environment overrides accepted by concrete Node provider factories in tests. */
export interface EffectPlatformNodeProviderAcquireOptions {
  readonly hostUserHome?: string;
}

type NativeCommandOutput = Readonly<{
  stdout: string;
  stderr: string;
}>;

/** Shared, provider-neutral filesystem and process capabilities behind an acquired native session. */
export type EffectPlatformNodeProviderKernel = Readonly<{
  provider: NativeAgentProviderId;
  home: string;
  geminiRoot: string;
  fs: FileSystem.FileSystem;
  paths: Path.Path;
  serialized: <A, R>(
    operation: NativeAgentProviderOperation,
    effect: Effect.Effect<A, NativeAgentProviderFailure, R>
  ) => Effect.Effect<A, NativeAgentProviderFailure, R>;
  run: (
    operation: NativeAgentProviderOperation,
    args: readonly string[]
  ) => Effect.Effect<NativeCommandOutput, NativeAgentProviderFailure>;
  runExternalCommand: (
    operation: NativeAgentProviderOperation,
    executable: string,
    args: readonly string[],
    cwd: string,
    env?: Readonly<Record<string, string | undefined>>
  ) => Effect.Effect<NativeCommandOutput, NativeAgentProviderFailure>;
  mutation: (
    operation: NativeAgentProviderOperation,
    args: readonly string[]
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  requireLocalDirectory: (
    operation: NativeAgentProviderOperation,
    candidate: string
  ) => Effect.Effect<string, NativeAgentProviderFailure>;
  readPluginEntry: (
    operation: NativeAgentProviderOperation,
    root: string,
    input: NativeProviderPluginFileRequest
  ) => Effect.Effect<NativeProviderPluginFileRead, NativeAgentProviderFailure>;
  readOptionalHomeJson: (
    operation: NativeAgentProviderOperation,
    relativePath: string
  ) => Effect.Effect<unknown, NativeAgentProviderFailure>;
  readClaudeUserConfigJson: (
    operation: NativeAgentProviderOperation,
    commandPhase?: NativeProviderCommandPhase
  ) => Effect.Effect<unknown, NativeAgentProviderFailure>;
  readCodexConfigToml: (
    operation: NativeAgentProviderOperation,
    commandPhase?: NativeProviderCommandPhase
  ) => Effect.Effect<unknown, NativeAgentProviderFailure>;
  readAntigravityMcpConfigJson: (
    operation: NativeAgentProviderOperation,
    commandPhase?: NativeProviderCommandPhase
  ) => Effect.Effect<unknown, NativeAgentProviderFailure>;
  readManagedMcpLedger: (
    operation: NativeAgentProviderOperation
  ) => Effect.Effect<readonly NativeManagedMcpServerRecord[], NativeAgentProviderFailure>;
  writeManagedMcpLedger: (
    operation: NativeAgentProviderOperation,
    servers: readonly NativeManagedMcpServerRecord[],
    commandPhase?: NativeProviderCommandPhase
  ) => Effect.Effect<void, NativeAgentProviderFailure>;
  sweepTransientMcpLedger: (
    operation: NativeAgentProviderOperation,
    commandPhase?: NativeProviderCommandPhase
  ) => Effect.Effect<void, NativeAgentProviderFailure>;
  homePath: (...segments: readonly string[]) => string;
}>;

/**
 * Acquires the bounded Node kernel used by one provider session.
 *
 * The concrete provider fixes its ordinary command before acquisition; the
 * caller supplies only the provider-owned home for this session.
 */
export function acquireEffectPlatformNodeProvider(
  provider: NativeAgentProviderId,
  command: string,
  input: NativeProviderSessionInput,
  options: EffectPlatformNodeProviderAcquireOptions = {}
): Effect.Effect<
  EffectPlatformNodeProviderKernel,
  NativeAgentProviderFailure,
  EffectPlatformNodeRequirements
> {
  return Effect.gen(function* () {
    if (!Value.Check(NativeProviderSessionInputSchema, input)) {
      return yield* fail(
        provider,
        "acquire",
        "InvalidInput",
        "not-started",
        undefined,
        "Provider session input is invalid"
      );
    }
    const fs = yield* FileSystem.FileSystem;
    const paths = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const home = yield* requireCanonicalDirectory(fs, paths, provider, "acquire", input.home);
    const antigravityLayout =
      provider === "antigravity" ? antigravityHomeLayout(paths, home) : null;
    if (antigravityLayout !== null) {
      yield* requireNoAncestorAgentsDirectory(
        fs,
        paths,
        "acquire",
        antigravityLayout.agyProcessHome
      );
    }
    const geminiRoot = antigravityLayout !== null ? antigravityLayout.geminiRoot : home;
    const claudeUserHome =
      provider === "claude"
        ? yield* resolveClaudeDefaultUserHome(fs, paths, home, options.hostUserHome ?? homedir())
        : null;
    const claudeUserConfigRoot = claudeUserHome ?? home;
    const claudeUserConfigPath = paths.join(claudeUserConfigRoot, ".claude.json");

    if (input.disposableRoot !== undefined) {
      const disposableRoot = yield* requireCanonicalDirectory(
        fs,
        paths,
        provider,
        "acquire",
        input.disposableRoot
      );
      if (!isContained(paths, disposableRoot, home)) {
        return yield* fail(
          provider,
          "acquire",
          "InvalidInput",
          "not-started",
          home,
          "OutsideDisposableRoot: Provider home escaped the explicit disposable root"
        );
      }
      if (
        antigravityLayout !== null &&
        (!isContained(paths, disposableRoot, geminiRoot) ||
          (antigravityLayout.agyProcessHome !== disposableRoot &&
            !isContained(paths, disposableRoot, antigravityLayout.agyProcessHome)))
      ) {
        return yield* fail(
          provider,
          "acquire",
          "InvalidInput",
          "not-started",
          antigravityLayout.agyProcessHome,
          "OutsideDisposableRoot: Antigravity home layout escaped the explicit disposable root"
        );
      }
      if (
        provider === "claude" &&
        ((claudeUserHome !== null && !isContained(paths, disposableRoot, claudeUserHome)) ||
          !isContained(paths, disposableRoot, claudeUserConfigPath))
      ) {
        return yield* fail(
          provider,
          "acquire",
          "InvalidInput",
          "not-started",
          claudeUserConfigPath,
          "OutsideDisposableRoot: Claude .claude home resolves its user config outside an isolated disposable child home"
        );
      }
    }

    const semaphore = processSemaphore(provider, provider === "antigravity" ? geminiRoot : home);

    const serialized: EffectPlatformNodeProviderKernel["serialized"] = (operation, effect) =>
      semaphore.withPermits(1)(
        requireCanonicalDirectory(fs, paths, provider, operation, home).pipe(
          Effect.flatMap(() =>
            claudeUserHome === null
              ? Effect.void
              : requireCanonicalDirectory(fs, paths, provider, operation, claudeUserHome).pipe(
                  Effect.asVoid
                )
          ),
          Effect.andThen(effect)
        )
      );

    const run: EffectPlatformNodeProviderKernel["run"] = (operation, args) =>
      runCommand({ provider, operation, command, home, claudeUserHome, args, fs, paths, spawner });

    const runExternalCommand: EffectPlatformNodeProviderKernel["runExternalCommand"] = (
      operation,
      executable,
      args,
      cwd,
      env = {}
    ) =>
      spawnBoundedCommand({
        provider,
        operation,
        command: executable,
        args,
        cwd,
        env: mergeProcessEnvironment(env),
        spawner,
      });

    const mutation: EffectPlatformNodeProviderKernel["mutation"] = (operation, args) =>
      run(operation, args).pipe(
        Effect.as(
          Object.freeze({
            provider,
            operation,
            commandPhase: "command-returned",
          }) satisfies NativeProviderMutationResult
        )
      );

    const requireLocalDirectory: EffectPlatformNodeProviderKernel["requireLocalDirectory"] = (
      operation,
      candidate
    ) => requireCanonicalDirectory(fs, paths, provider, operation, candidate);

    const readPluginEntry: EffectPlatformNodeProviderKernel["readPluginEntry"] = (
      operation,
      root,
      request
    ) => readBoundedPluginFile(fs, paths, provider, operation, home, claudeUserHome, root, request);

    const readOptionalHomeJson: EffectPlatformNodeProviderKernel["readOptionalHomeJson"] = (
      operation,
      relativePath
    ) => readBoundedOptionalHomeJson(fs, paths, provider, operation, home, relativePath);

    const readClaudeUserConfigJson: EffectPlatformNodeProviderKernel["readClaudeUserConfigJson"] = (
      operation,
      commandPhase = "not-started"
    ) =>
      resolveActiveClaudeUserConfigJson(
        fs,
        paths,
        provider,
        operation,
        home,
        claudeUserConfigRoot,
        claudeUserConfigPath,
        commandPhase
      );

    const readCodexConfigToml: EffectPlatformNodeProviderKernel["readCodexConfigToml"] = (
      operation,
      commandPhase = "not-started"
    ) => readResilientCodexConfigToml(fs, paths, provider, operation, home, commandPhase);

    const readAntigravityMcpConfigJson: EffectPlatformNodeProviderKernel["readAntigravityMcpConfigJson"] =
      (operation, commandPhase = "not-started") =>
        readResilientAntigravityMcpConfigJson(
          fs,
          paths,
          provider,
          operation,
          home,
          geminiRoot,
          commandPhase
        );

    const readManagedMcpLedger: EffectPlatformNodeProviderKernel["readManagedMcpLedger"] = (
      operation
    ) => readProviderManagedMcpLedger(fs, paths, provider, operation, home, geminiRoot);

    const writeManagedMcpLedger: EffectPlatformNodeProviderKernel["writeManagedMcpLedger"] = (
      operation,
      servers,
      commandPhase = "not-started"
    ) =>
      writeProviderManagedMcpLedger(
        fs,
        paths,
        provider,
        operation,
        home,
        servers,
        commandPhase,
        geminiRoot
      );

    const sweepTransientMcpLedger: EffectPlatformNodeProviderKernel["sweepTransientMcpLedger"] = (
      operation,
      commandPhase = "not-started"
    ) =>
      sweepTransientMcpLedgerArtifacts(
        fs,
        paths,
        provider,
        operation,
        provider === "antigravity" ? paths.join(geminiRoot, "config") : home,
        commandPhase
      );

    return Object.freeze({
      provider,
      home,
      geminiRoot,
      fs,
      paths,
      serialized,
      run,
      runExternalCommand,
      mutation,
      requireLocalDirectory,
      readPluginEntry,
      readOptionalHomeJson,
      readClaudeUserConfigJson,
      readCodexConfigToml,
      readAntigravityMcpConfigJson,
      readManagedMcpLedger,
      writeManagedMcpLedger,
      sweepTransientMcpLedger,
      homePath: (...segments: readonly string[]) => paths.join(home, ...segments),
    });
  });
}

function resolveClaudeDefaultUserHome(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  home: string,
  rawHostUserHome: string
): Effect.Effect<string | null, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const effectiveHostUserHome = yield* fs
      .realPath(rawHostUserHome)
      .pipe(Effect.orElseSucceed(() => paths.normalize(rawHostUserHome)));
    const defaultClaudeHomePath = paths.join(effectiveHostUserHome, ".claude");
    const resolvedDefaultClaudeHome = yield* fs
      .realPath(defaultClaudeHomePath)
      .pipe(Effect.orElseSucceed(() => defaultClaudeHomePath));
    if (home !== resolvedDefaultClaudeHome && home !== defaultClaudeHomePath) {
      return null;
    }
    const rawClaudeConfigDir = process.env.CLAUDE_CONFIG_DIR;
    if (rawClaudeConfigDir !== undefined && rawClaudeConfigDir !== "") {
      const normalizedConfigDir = paths.normalize(rawClaudeConfigDir);
      if (
        rawClaudeConfigDir === home ||
        normalizedConfigDir === home ||
        normalizedConfigDir === defaultClaudeHomePath
      ) {
        return null;
      }
      const resolvedClaudeConfigDir = yield* fs
        .realPath(rawClaudeConfigDir)
        .pipe(Effect.orElseSucceed(() => normalizedConfigDir));
      if (resolvedClaudeConfigDir === home) {
        return null;
      }
    }
    return yield* requireCanonicalDirectory(fs, paths, "claude", "acquire", effectiveHostUserHome);
  });
}

/** Validates a marketplace source before a concrete provider constructs native arguments. */
export function requireMarketplaceSource(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  source: NativeMarketplaceSource
): Effect.Effect<NativeMarketplaceSource, NativeAgentProviderFailure> {
  return Value.Check(NativeMarketplaceSourceSchema, source)
    ? Effect.succeed(source)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Marketplace source is invalid"
      );
}

/**
 * Parses and validates one provider JSON response without exposing untyped native payloads.
 *
 * @param provider - Provider that emitted the response.
 * @param operation - Native operation whose response is being decoded.
 * @param schema - TypeBox authority for the normalized response.
 * @param text - Raw native stdout to parse and validate.
 */
export function decodeProviderJson<const Schema extends TSchema>(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  schema: Schema,
  text: string
): Effect.Effect<Static<Schema>, NativeAgentProviderFailure> {
  return Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: (cause) =>
      failure(
        provider,
        operation,
        "InvalidJson",
        "command-returned",
        undefined,
        errorMessage(cause)
      ),
  }).pipe(
    Effect.flatMap((value) =>
      Value.Check(schema, value)
        ? Effect.succeed(value)
        : fail(
            provider,
            operation,
            "ProtocolFailed",
            "command-returned",
            undefined,
            "Provider JSON did not match the expected native response schema"
          )
    )
  );
}

/** Validates one marketplace identity before native removal argument construction. */
export function requireMarketplaceIdentityInput(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  input: NativeProviderMarketplaceIdentityInput
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Value.Check(NativeProviderMarketplaceIdentityInputSchema, input)
    ? Effect.succeed(input.identity)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Marketplace identity is not canonical"
      );
}

/** Validates one provider-qualified plugin selector before native mutation. */
export function requirePluginSelectorInput(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  input: NativeProviderPluginSelectorInput
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Value.Check(NativeProviderPluginSelectorInputSchema, input)
    ? Effect.succeed(input.selector)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Plugin selector is not canonical"
      );
}

/** Validates optional inventory observation flags before native inspection runs. */
export function requireInventoryOptions(
  provider: NativeAgentProviderId,
  options: NativeProviderInventoryOptions | undefined
): Effect.Effect<NormalizedInventoryOptions, NativeAgentProviderFailure> {
  if (options === undefined) {
    return Effect.succeed(
      Object.freeze({
        observeMcpServers: true,
        observePluginConfigForMarketplace: undefined,
        relevantOwnerPluginIds: undefined,
      })
    );
  }
  return Value.Check(NativeProviderInventoryOptionsSchema, options)
    ? Effect.succeed(
        Object.freeze({
          observeMcpServers: options.observeMcpServers ?? true,
          observePluginConfigForMarketplace: options.observePluginConfigForMarketplace,
          relevantOwnerPluginIds:
            options.relevantOwnerPluginIds === undefined
              ? undefined
              : Object.freeze([...options.relevantOwnerPluginIds]),
        })
      )
    : fail(
        provider,
        "inventory",
        "InvalidInput",
        "not-started",
        undefined,
        "Provider inventory options are invalid"
      );
}

/** Validates one host-scoped HTTP MCP server add request before native command construction. */
export function requireMcpServerAddInput(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  input: NativeProviderMcpServerAddInput
): Effect.Effect<NativeProviderMcpServerAddInput, NativeAgentProviderFailure> {
  return Value.Check(NativeProviderMcpServerAddInputSchema, input)
    ? Effect.succeed(input)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "MCP server add input is not canonical"
      );
}

/** Validates one MCP server name before native removal argument construction. */
export function requireMcpServerRemoveInput(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  input: NativeProviderMcpServerRemoveInput
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Value.Check(NativeProviderMcpServerRemoveInputSchema, input)
    ? Effect.succeed(input.name)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "MCP server name is not canonical"
      );
}

/** Validates one bounded point-addressed plugin-file read request. */
export function requirePluginFilesReadInput(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  input: NativeProviderPluginFilesReadInput
): Effect.Effect<NativeProviderPluginFilesReadInput, NativeAgentProviderFailure> {
  return Value.Check(NativeProviderPluginFilesReadInputSchema, input)
    ? Effect.succeed(input)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Plugin file batch request is invalid"
      );
}

/**
 * Canonicalizes the Git fields used to construct one native marketplace source.
 *
 * @param provider - Provider that will consume the marketplace source.
 * @param operation - Native operation for typed failure attribution.
 * @param repositoryUrl - Canonical HTTPS Git repository URL.
 * @param revision - Cloneable provider selector selected by the caller.
 * @param sparsePaths - Bounded provider content roots to expose natively.
 */
export function requireGitMarketplaceSource(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  repositoryUrl: string,
  revision: string,
  sparsePaths: readonly string[]
): Effect.Effect<
  Readonly<{ repositoryUrl: string; revision: string; sparsePaths: readonly string[] }>,
  NativeAgentProviderFailure
> {
  return Effect.gen(function* () {
    if (!Value.Check(CanonicalGitRepositoryUrlSchema, repositoryUrl)) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Git marketplace repositoryUrl must be a canonical HTTPS .git URL"
      );
    }
    if (!/^[^\s#]+$/u.test(revision) || revision.length > 256) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Git marketplace revision is not canonical"
      );
    }
    if (sparsePaths.length > 64) {
      return yield* fail(
        provider,
        operation,
        "LimitExceeded",
        "not-started",
        undefined,
        "Git marketplace sparse path count exceeds the resource limit"
      );
    }
    const canonicalSparsePaths = sparsePaths.map((path) => canonicalSparsePath(path));
    if (canonicalSparsePaths.some((path) => path === undefined)) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Git marketplace sparse paths must be canonical relative POSIX paths"
      );
    }
    const present = canonicalSparsePaths.filter((path): path is string => path !== undefined);
    if (new Set(present).size !== present.length) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Git marketplace sparse paths must be unique"
      );
    }
    return Object.freeze({
      repositoryUrl,
      revision,
      sparsePaths: Object.freeze([...present].sort(compareText)),
    });
  });
}

interface CommandRunInput {
  readonly provider: NativeAgentProviderId;
  readonly operation: NativeAgentProviderOperation;
  readonly command: string;
  readonly home: string;
  readonly claudeUserHome: string | null;
  readonly args: readonly string[];
  readonly fs: FileSystem.FileSystem;
  readonly paths: Path.Path;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}

interface BoundedSpawnInput {
  readonly provider: NativeAgentProviderId;
  readonly operation: NativeAgentProviderOperation;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
}

function runCommand(
  input: CommandRunInput
): Effect.Effect<NativeCommandOutput, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const cwd =
      input.provider === "antigravity"
        ? yield* prepareAntigravityGeminiRoot(input.fs, input.paths, input.operation, input.home)
        : input.home;
    const env = providerEnvironment(input.paths, input.provider, input.home, input.claudeUserHome);
    return yield* spawnBoundedCommand({
      provider: input.provider,
      operation: input.operation,
      command: input.command,
      args: input.args,
      cwd,
      env,
      spawner: input.spawner,
    });
  });
}

function prepareAntigravityGeminiRoot(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  operation: NativeAgentProviderOperation,
  home: string
): Effect.Effect<string, NativeAgentProviderFailure> {
  const { agyProcessHome, geminiRoot } = antigravityHomeLayout(paths, home);
  return requireNoAncestorAgentsDirectory(fs, paths, operation, agyProcessHome).pipe(
    Effect.andThen(
      geminiRoot === home
        ? Effect.succeed(geminiRoot)
        : fs
            .makeDirectory(geminiRoot, { recursive: true })
            .pipe(
              mapPlatform("antigravity", operation, geminiRoot, "not-started"),
              Effect.andThen(
                requireCanonicalDirectory(fs, paths, "antigravity", operation, geminiRoot)
              )
            )
    )
  );
}

function requireNoAncestorAgentsDirectory(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  operation: NativeAgentProviderOperation,
  agyProcessHome: string
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    let current = paths.dirname(agyProcessHome);
    while (true) {
      const candidate = paths.join(current, ".agents");
      const hasAgents = yield* fs
        .exists(candidate)
        .pipe(mapPlatform("antigravity", operation, candidate, "not-started"));
      if (hasAgents) {
        return yield* fail(
          "antigravity",
          operation,
          "InvalidInput",
          "not-started",
          agyProcessHome,
          "Antigravity target home cannot reside beneath an ancestor .agents directory"
        );
      }
      const parent = paths.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  });
}

function spawnBoundedCommand(
  input: BoundedSpawnInput
): Effect.Effect<NativeCommandOutput, NativeAgentProviderFailure> {
  const command = ChildProcess.make(input.command, input.args, {
    cwd: input.cwd,
    env: input.env,
    extendEnv: false,
    stdin: "ignore",
    forceKillAfter: PROCESS_FORCE_KILL_AFTER,
  });
  return Effect.scoped(
    input.spawner.spawn(command).pipe(
      Effect.mapError((cause) =>
        platformFailure(
          input.provider,
          input.operation,
          undefined,
          cause,
          "CommandFailed",
          "not-started"
        )
      ),
      Effect.timeoutOrElse({
        duration: PROCESS_START_TIMEOUT,
        orElse: () =>
          fail(
            input.provider,
            input.operation,
            "CommandTimedOut",
            "not-started",
            undefined,
            "Provider command did not start within its bounded timeout"
          ),
      }),
      Effect.flatMap((process) =>
        Effect.all(
          [
            collectBoundedOutput(process.stdout, input.provider, input.operation, "started"),
            collectBoundedOutput(process.stderr, input.provider, input.operation, "started"),
            process.exitCode.pipe(
              Effect.mapError((cause) =>
                platformFailure(
                  input.provider,
                  input.operation,
                  undefined,
                  cause,
                  "CommandFailed",
                  "started"
                )
              )
            ),
          ],
          { concurrency: "unbounded" }
        ).pipe(
          Effect.timeoutOrElse({
            duration: PROCESS_RUN_TIMEOUT,
            orElse: () =>
              fail(
                input.provider,
                input.operation,
                "CommandTimedOut",
                "started",
                undefined,
                "Provider command exceeded its bounded execution timeout"
              ),
          })
        )
      ),
      Effect.flatMap(([stdout, stderr, exitCode]) =>
        Number(exitCode) === 0
          ? Effect.succeed(Object.freeze({ stdout, stderr }))
          : fail(
              input.provider,
              input.operation,
              "CommandFailed",
              "command-returned",
              undefined,
              `Provider command exited ${Number(exitCode)}: ${stderr.trim() || stdout.trim()}`
            )
      )
    )
  );
}

function collectBoundedOutput(
  stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  phase: NativeProviderCommandPhase
): Effect.Effect<string, NativeAgentProviderFailure> {
  type OutputState = Readonly<{ chunks: readonly Uint8Array[]; bytes: number }>;
  const initial: OutputState = Object.freeze({ chunks: Object.freeze([]), bytes: 0 });
  return Stream.runFoldEffect(
    stream.pipe(
      Stream.mapError((cause) =>
        platformFailure(provider, operation, undefined, cause, "CommandFailed", phase)
      )
    ),
    () => initial,
    (state, chunk): Effect.Effect<OutputState, NativeAgentProviderFailure> => {
      const bytes = state.bytes + chunk.byteLength;
      return bytes > MAX_PROCESS_OUTPUT_BYTES
        ? fail(
            provider,
            operation,
            "LimitExceeded",
            phase,
            undefined,
            "Provider command exceeded its bounded output limit"
          )
        : Effect.succeed(Object.freeze({ chunks: Object.freeze([...state.chunks, chunk]), bytes }));
    }
  ).pipe(
    Effect.flatMap((state) =>
      Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(concatenate(state.chunks)),
        catch: (cause) =>
          failure(provider, operation, "ProtocolFailed", phase, undefined, errorMessage(cause)),
      })
    )
  );
}

function resolvePluginRootInput(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  claudeUserHome: string | null,
  rootInput: string
): Effect.Effect<string, NativeAgentProviderFailure> {
  if (
    provider !== "claude" ||
    claudeUserHome === null ||
    !isCanonicalAbsolutePath(paths, rootInput)
  ) {
    return Effect.succeed(rootInput);
  }
  const claudeDefaultHomeAlias = paths.join(claudeUserHome, ".claude");
  if (
    rootInput !== claudeDefaultHomeAlias &&
    !isContained(paths, claudeDefaultHomeAlias, rootInput)
  ) {
    return Effect.succeed(rootInput);
  }
  return fs.realPath(claudeDefaultHomeAlias).pipe(
    mapPlatform(provider, operation, claudeDefaultHomeAlias, "not-started"),
    Effect.flatMap((resolvedAlias) =>
      resolvedAlias === home
        ? Effect.succeed(
            rootInput === claudeDefaultHomeAlias
              ? home
              : paths.join(home, paths.relative(claudeDefaultHomeAlias, rootInput))
          )
        : fail(
            provider,
            operation,
            "Aliased",
            "not-started",
            rootInput,
            "Directory path is aliased"
          )
    )
  );
}

function readBoundedPluginFile(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  claudeUserHome: string | null,
  rootInput: string,
  input: NativeProviderPluginFileRequest
): Effect.Effect<NativeProviderPluginFileRead, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const relativePath = canonicalRelativeFile(input.relativePath);
    if (relativePath === undefined) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        input.relativePath,
        "Plugin file path must be one canonical relative POSIX file path"
      );
    }
    const normalizedRootInput = yield* resolvePluginRootInput(
      fs,
      paths,
      provider,
      operation,
      home,
      claudeUserHome,
      rootInput
    );
    const root = yield* requireCanonicalDirectory(
      fs,
      paths,
      provider,
      operation,
      normalizedRootInput
    );
    if (!isContained(paths, home, root)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        root,
        "Installed plugin root escaped the explicit provider home"
      );
    }
    const candidate = paths.join(root, ...relativePath.split("/"));
    if (!isContained(paths, root, candidate)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        candidate,
        "Plugin file path escaped its installed package root"
      );
    }
    const resolved = yield* fs
      .realPath(candidate)
      .pipe(mapPlatform(provider, operation, candidate, "not-started"));
    if (resolved !== candidate) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        candidate,
        "Plugin file path is aliased"
      );
    }
    const status = yield* fs
      .stat(candidate)
      .pipe(mapPlatform(provider, operation, candidate, "not-started"));
    const size = Number(status.size);
    if (status.type !== "File") {
      return yield* fail(
        provider,
        operation,
        "UnsupportedEntry",
        "not-started",
        candidate,
        "Plugin package entry is not a regular file"
      );
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > input.maxBytes) {
      return yield* fail(
        provider,
        operation,
        "LimitExceeded",
        "not-started",
        candidate,
        "Plugin package file exceeds maxBytes"
      );
    }
    const bytes = yield* fs
      .readFile(candidate)
      .pipe(mapPlatform(provider, operation, candidate, "not-started"));
    if (bytes.byteLength !== size) {
      return yield* fail(
        provider,
        operation,
        "FilesystemFailed",
        "not-started",
        candidate,
        "Plugin package file size changed while reading"
      );
    }
    return Object.freeze({
      kind: "Read",
      relativePath,
      byteLength: bytes.byteLength,
      contentBase64: Buffer.from(bytes).toString("base64"),
    });
  });
}

function requireCanonicalDirectory(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  candidate: string
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    if (!isCanonicalAbsolutePath(paths, candidate)) {
      return yield* fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        candidate,
        "Directory must be an explicit canonical absolute path"
      );
    }
    const resolved = yield* fs
      .realPath(candidate)
      .pipe(mapPlatform(provider, operation, candidate, "not-started"));
    if (resolved !== candidate) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        candidate,
        "Directory path is aliased"
      );
    }
    const status = yield* fs
      .stat(candidate)
      .pipe(mapPlatform(provider, operation, candidate, "not-started"));
    if (status.type !== "Directory") {
      return yield* fail(
        provider,
        operation,
        "UnsupportedEntry",
        "not-started",
        candidate,
        "Path must be one existing directory"
      );
    }
    return candidate;
  });
}

function canonicalSparsePath(input: string): string | undefined {
  if (input.length === 0 || input.length > 1_024 || input.includes("\\") || input.startsWith("/")) {
    return undefined;
  }
  const segments = input.split("/");
  return segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ? undefined
    : segments.join("/");
}

function canonicalRelativeFile(input: string): string | undefined {
  return canonicalSparsePath(input);
}

function isCanonicalAbsolutePath(paths: Path.Path, candidate: string): boolean {
  return (
    candidate.length <= 16_384 &&
    paths.isAbsolute(candidate) &&
    paths.normalize(candidate) === candidate &&
    candidate !== paths.parse(candidate).root
  );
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

function antigravityHomeLayout(
  paths: Path.Path,
  home: string
): Readonly<{ agyProcessHome: string; geminiRoot: string }> {
  return paths.basename(home) === ".gemini"
    ? Object.freeze({ agyProcessHome: paths.dirname(home), geminiRoot: home })
    : Object.freeze({ agyProcessHome: home, geminiRoot: paths.join(home, ".gemini") });
}

function copyDefinedProcessEnv(skipKey?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key === skipKey) continue;
    env[key] = value;
  }
  return env;
}

function mergeProcessEnvironment(
  overrides: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  const env = copyDefinedProcessEnv();
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  return env;
}

function providerEnvironment(
  paths: Path.Path,
  provider: NativeAgentProviderId,
  home: string,
  claudeUserHome: string | null
): Record<string, string> {
  const env = copyDefinedProcessEnv(
    provider === "claude" && claudeUserHome !== null ? "CLAUDE_CONFIG_DIR" : undefined
  );
  if (provider === "codex") {
    env.CODEX_HOME = home;
  } else if (provider === "antigravity") {
    env.HOME = antigravityHomeLayout(paths, home).agyProcessHome;
  } else if (claudeUserHome !== null) {
    env.HOME = claudeUserHome;
  } else {
    env.CLAUDE_CONFIG_DIR = home;
  }
  return env;
}

function processSemaphore(provider: NativeAgentProviderId, home: string): Semaphore.Semaphore {
  const key = `${provider}\u0000${home}`;
  const existing = processSemaphores.get(key);
  if (existing !== undefined) return existing;
  const created = Semaphore.makeUnsafe(1);
  processSemaphores.set(key, created);
  return created;
}

function concatenate(chunks: readonly Uint8Array[]): Uint8Array {
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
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
