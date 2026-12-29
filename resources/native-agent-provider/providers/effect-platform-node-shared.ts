import type { Dirent } from "node:fs";
import { opendir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { Effect, FileSystem, Option, Path, type PlatformError, Semaphore, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";

import type {
  NativeAgentProviderFailure,
  NativeAgentProviderId,
  NativeAgentProviderOperation,
  NativeLocalPluginInput,
  NativeLocalPluginIssue,
  NativeLocalPluginList,
  NativeLocalPluginRegistration,
  NativeManagedMcpServerRecord,
  NativeMarketplaceSource,
  NativePluginRuntimeObservation,
  NativeProviderCommandPhase,
  NativeProviderInventoryOptions,
  NativeProviderMarketplaceIdentityInput,
  NativeProviderMcpServerAddInput,
  NativeProviderMcpServerRemoveInput,
  NativeProviderMutationResult,
  NativeProviderPluginFileBatches,
  NativeProviderPluginFileBatchesReadInput,
  NativeProviderPluginFileObservation,
  NativeProviderPluginFileRead,
  NativeProviderPluginFileRequest,
  NativeProviderPluginFiles,
  NativeProviderPluginFilesReadInput,
  NativeProviderPluginObservation,
  NativeProviderPluginSelectorInput,
  NativeProviderSessionInput,
} from "../contract";
import {
  CanonicalGitRepositoryUrlSchema,
  MAX_NATIVE_LOCAL_PLUGIN_ISSUES,
  MAX_NATIVE_PROVIDER_MARKETPLACES,
  MAX_NATIVE_PROVIDER_PLUGINS,
  NativeLocalPluginInputSchema,
  NativeLocalPluginRegistrationSchema,
  NativeMarketplaceSourceSchema,
  NativeProviderInventoryOptionsSchema,
  NativeProviderMarketplaceIdentityInputSchema,
  NativeProviderMcpServerAddInputSchema,
  NativeProviderMcpServerRemoveInputSchema,
  NativeProviderPluginFileBatchesReadInputSchema,
  NativeProviderPluginFilesReadInputSchema,
  NativeProviderPluginSelectorInputSchema,
  NativeProviderSessionInputSchema,
  PluginVersionSchema,
} from "../contract";
import {
  observePluginRuntime,
  pluginRuntimeDeclaredHookPaths,
  pluginRuntimeFileNeedsBytes,
} from "../plugin-runtime";
import {
  HOST_MCP_LEDGER_FILENAME,
  type NormalizedInventoryOptions as HostMcpInventoryOptions,
  isAlreadyExistsPlatformError,
  isProcessAlive,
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
  removeEmptyDirectoryNonRecursive,
  requireSupportedClaudeOAuthEnvironment,
  rollbackWriteAheadMcpLedger,
  shouldObserveProviderMcpConfig,
  shouldSweepLedgerTempFile,
  sweepTransientMcpLedgerArtifacts,
};

export type NormalizedInventoryOptions = HostMcpInventoryOptions &
  Readonly<{
    observeRuntimeCapabilities: boolean;
    runtimeSelectedMarketplace: string | undefined;
  }>;

const MAX_PROCESS_OUTPUT_BYTES = 4 * 1_024 * 1_024;
const PROCESS_START_TIMEOUT = "10 seconds";
const PROCESS_RUN_TIMEOUT = "2 minutes";
const CODEX_UNFILTERED_PLUGIN_LIST_RUN_TIMEOUT = "180 seconds";
const PROCESS_FORCE_KILL_AFTER = "5 seconds";
const MAX_FAILURE_DETAIL = 4_096;
const processSemaphores = new Map<string, Semaphore.Semaphore>();

/** Effect Platform services required while a concrete Node provider acquires a ready session. */
export type EffectPlatformNodeRequirements =
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path;

type NativeCommandWrapper = Readonly<{
  executable: string;
  args: readonly string[];
  env: Readonly<Record<string, string>>;
}>;

/** Host environment and launch configuration supplied by a concrete Node provider. */
export interface EffectPlatformNodeProviderAcquireOptions {
  readonly hostUserHome?: string;
  readonly localOutput?: LocalOutputBudget;
  readonly acquireCommandWrapper?: (
    home: string
  ) => Effect.Effect<
    NativeCommandWrapper,
    NativeAgentProviderFailure,
    EffectPlatformNodeRequirements
  >;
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
  requireInstalledPluginRoot: (
    operation: NativeAgentProviderOperation,
    root: string
  ) => Effect.Effect<string, NativeAgentProviderFailure>;
  matchPluginDirectoryEntries: (
    root: string,
    files: readonly NativeProviderPluginFileRequest[]
  ) => Effect.Effect<boolean, NativeAgentProviderFailure>;
  readPluginEntry: (
    operation: NativeAgentProviderOperation,
    root: string,
    input: NativeProviderPluginFileRequest
  ) => Effect.Effect<NativeProviderPluginFileRead, NativeAgentProviderFailure>;
  observePluginRuntimes: (
    provider: "codex" | "claude",
    plugins: readonly NativeProviderPluginObservation[],
    installedRoot: (plugin: NativeProviderPluginObservation) => string | null,
    selectedMarketplace: string | undefined
  ) => Effect.Effect<readonly NativeProviderPluginObservation[]>;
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

interface LocalOutputBudget {
  remaining: number;
}

// Leave room inside eight seconds for group termination, reaping and final projection.
const LOCAL_READ_TIMEOUT = "6500 millis";
const LOCAL_OUTPUT_BYTES = 3 * 1_024 * 1_024;

/** One execution retains observations across independent native scopes and interruption. */
export class LocalPluginObservations {
  private readonly markets = new Set<string>();
  private readonly selectors = new Set<string>();
  private readonly registrations: NativeLocalPluginRegistration[] = [];
  private readonly issues: NativeLocalPluginIssue[] = [];
  private usable = false;
  private issueCount = 0;
  activeMarketplace: string | null = null;

  get atCapacity(): boolean {
    return this.registrations.length >= MAX_NATIVE_PROVIDER_PLUGINS;
  }

  get problems(): number {
    return this.issueCount;
  }

  completed(): void {
    this.usable = true;
  }

  issue(
    code: NativeLocalPluginIssue["code"],
    marketplace: string | null = this.activeMarketplace,
    name: string | null = null
  ): void {
    this.issueCount++;
    if (this.issues.length < MAX_NATIVE_LOCAL_PLUGIN_ISSUES) {
      this.issues.push({ code, marketplace, name });
    } else if (this.issueCount === MAX_NATIVE_LOCAL_PLUGIN_ISSUES + 1) {
      this.issues[MAX_NATIVE_LOCAL_PLUGIN_ISSUES - 1] = {
        code: "LimitExceeded",
        marketplace: null,
        name: null,
      };
    }
  }

  marketplace(name: string): void {
    if (this.markets.size < MAX_NATIVE_PROVIDER_MARKETPLACES) this.markets.add(name);
    else if (!this.markets.has(name)) this.issue("LimitExceeded", null);
  }

  register(row: NativeLocalPluginRegistration, sharedSelector?: string): boolean {
    const version =
      row.version === null || Value.Check(PluginVersionSchema, row.version) ? row.version : null;
    const registration = { ...row, version };
    if (
      row.name === "." ||
      row.name === ".." ||
      !Value.Check(NativeLocalPluginRegistrationSchema, registration)
    ) {
      this.issue("ProtocolFailed");
      return false;
    }
    if (this.atCapacity) {
      this.issue("LimitExceeded");
      return false;
    }
    const { name, marketplace } = registration;
    if (version !== row.version) this.issue("ProtocolFailed", marketplace, name);
    if (marketplace !== null) this.marketplace(marketplace);
    // One native selector can span sources. Attribute that collision to neither marketplace.
    const key = sharedSelector ?? JSON.stringify([marketplace, name]);
    if (this.selectors.has(key)) {
      this.issue("Duplicate", sharedSelector === undefined ? marketplace : null, name);
    }
    this.selectors.add(key);
    this.registrations.push(registration);
    this.completed();
    return true;
  }

  result(provider: NativeAgentProviderId): NativeLocalPluginList {
    if (!this.usable && this.issueCount === 0) this.issue("ProtocolFailed");
    return {
      provider,
      scope: "local",
      remote: "not-checked",
      coverage: !this.usable ? "unavailable" : this.issueCount === 0 ? "complete" : "partial",
      marketplaces: [...this.markets].sort(compareText),
      registrations: this.registrations.sort(
        (a, b) =>
          compareText(a.marketplace ?? "", b.marketplace ?? "") ||
          compareText(a.name, b.name) ||
          compareText(a.scope ?? "", b.scope ?? "") ||
          compareText(a.origin, b.origin) ||
          compareText(a.version ?? "", b.version ?? "") ||
          compareText(String(a.enabled), String(b.enabled)) ||
          compareText(a.codex?.pluginSource ?? "", b.codex?.pluginSource ?? "")
      ),
      issues: this.issues.sort(
        (a, b) =>
          compareText(a.marketplace ?? "", b.marketplace ?? "") ||
          compareText(a.name ?? "", b.name ?? "") ||
          compareText(a.code, b.code)
      ),
    };
  }
}

/** Acquisition, queueing, configuration reads and every subprocess share this boundary. */
export function readLocalPlugins(
  provider: NativeAgentProviderId,
  command: string,
  input: NativeLocalPluginInput,
  options: EffectPlatformNodeProviderAcquireOptions,
  observe: (
    kernel: EffectPlatformNodeProviderKernel,
    observations: LocalPluginObservations
  ) => Effect.Effect<void, NativeAgentProviderFailure>
): Effect.Effect<
  NativeLocalPluginList,
  NativeAgentProviderFailure,
  EffectPlatformNodeRequirements
> {
  return Effect.suspend(() => {
    const observations = new LocalPluginObservations();
    if (!Value.Check(NativeLocalPluginInputSchema, input)) {
      observations.issue("InvalidInput");
      return Effect.succeed(observations.result(provider));
    }
    return acquireEffectPlatformNodeProvider(provider, command, input, {
      ...options,
      localOutput: { remaining: LOCAL_OUTPUT_BYTES },
    }).pipe(
      Effect.flatMap((kernel) => kernel.serialized("inventory", observe(kernel, observations))),
      Effect.timeoutOrElse({
        duration: LOCAL_READ_TIMEOUT,
        orElse: () => Effect.sync(() => observations.issue("CommandTimedOut")),
      }),
      Effect.catch((error) => Effect.sync(() => observations.issue(error.reason))),
      Effect.map(() => observations.result(provider))
    );
  });
}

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

    const wrapper = yield* options.acquireCommandWrapper?.(home) ?? Effect.undefined;
    const semaphore = processSemaphore(provider, provider === "antigravity" ? geminiRoot : home);

    const serialized: EffectPlatformNodeProviderKernel["serialized"] = (operation, effect) =>
      semaphore.withPermits(1)(
        requireCanonicalDirectory(fs, paths, provider, operation, home).pipe(
          Effect.flatMap(() =>
            claudeUserHome === null
              ? Effect.void
              : requireCanonicalDirectory(fs, paths, provider, operation, claudeUserHome).pipe(
                  Effect.flatMap((userHome) =>
                    operation === "plugin-update"
                      ? resolvePluginRootInput(
                          fs,
                          paths,
                          provider,
                          operation,
                          home,
                          userHome,
                          paths.join(userHome, ".claude")
                        ).pipe(Effect.asVoid)
                      : Effect.void
                  )
                )
          ),
          Effect.andThen(effect)
        )
      );

    const run: EffectPlatformNodeProviderKernel["run"] = (operation, args) =>
      runCommand({
        provider,
        operation,
        command,
        home,
        claudeUserHome,
        args,
        fs,
        paths,
        spawner,
        localOutput: options.localOutput,
        wrapper,
      });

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

    const observePluginRuntimes: EffectPlatformNodeProviderKernel["observePluginRuntimes"] = (
      runtimeProvider,
      plugins,
      installedRoot,
      selectedMarketplace
    ) =>
      observeInstalledPluginRuntimes(
        fs,
        paths,
        runtimeProvider,
        home,
        claudeUserHome,
        plugins,
        installedRoot,
        selectedMarketplace
      );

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
      requireInstalledPluginRoot: (operation: NativeAgentProviderOperation, root: string) =>
        requireInstalledPluginRoot(fs, paths, provider, operation, home, claudeUserHome, root),
      matchPluginDirectoryEntries: (
        root: string,
        files: readonly NativeProviderPluginFileRequest[]
      ) =>
        resolvePluginRootInput(
          fs,
          paths,
          provider,
          "plugin-files-read",
          home,
          claudeUserHome,
          root
        ).pipe(
          Effect.flatMap((directory) =>
            matchPluginDirectoryEntries(fs, paths, provider, home, directory, files)
          )
        ),
      observePluginRuntimes,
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
    Effect.filterOrElse(
      (value) => Value.Check(schema, value),
      () =>
        fail(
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
        observeRuntimeCapabilities: false,
        runtimeSelectedMarketplace: undefined,
        relevantOwnerPluginIds: undefined,
      })
    );
  }
  return Value.Check(NativeProviderInventoryOptionsSchema, options)
    ? Effect.succeed(
        Object.freeze({
          observeMcpServers: options.observeMcpServers ?? true,
          observePluginConfigForMarketplace: options.observePluginConfigForMarketplace,
          observeRuntimeCapabilities: options.observeRuntimeCapabilities ?? false,
          runtimeSelectedMarketplace: options.runtimeSelectedMarketplace,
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

/** Validates one aggregate-bounded read of several plugins' files. */
export function requirePluginFileBatchesReadInput(
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  input: NativeProviderPluginFileBatchesReadInput
): Effect.Effect<NativeProviderPluginFileBatchesReadInput, NativeAgentProviderFailure> {
  return Value.Check(NativeProviderPluginFileBatchesReadInputSchema, input)
    ? Effect.succeed(input)
    : fail(
        provider,
        operation,
        "InvalidInput",
        "not-started",
        undefined,
        "Plugin file batches request is invalid"
      );
}

/**
 * Reads one plugin's requested files below its already-resolved installed root.
 * Absent and oversized files remain ordinary observations; every other failure propagates.
 */
export function readPluginFilesAtRoot(
  kernel: Pick<EffectPlatformNodeProviderKernel, "readPluginEntry" | "matchPluginDirectoryEntries">,
  root: string,
  request: NativeProviderPluginFilesReadInput
): Effect.Effect<NativeProviderPluginFiles, NativeAgentProviderFailure> {
  return Effect.forEach(
    request.files,
    (file) =>
      kernel.readPluginEntry("plugin-files-read", root, file).pipe(
        Effect.catchIf(
          (error) => error.reason === "Missing" || error.reason === "LimitExceeded",
          (error) => {
            const missing: NativeProviderPluginFileObservation = Object.freeze({
              kind: error.reason === "Missing" ? "Missing" : "TooLarge",
              relativePath: file.relativePath,
            });
            return Effect.succeed(missing);
          }
        )
      ),
    { concurrency: 1 }
  ).pipe(
    Effect.flatMap((files) =>
      Effect.gen(function* () {
        const checkTree = request.verifyCompleteTree === true;
        const completeTreeMatches =
          checkTree &&
          files.every(
            (file, index) => file.kind === "Read" && file.mode === request.files[index]?.mode
          ) &&
          (yield* kernel.matchPluginDirectoryEntries(root, request.files));
        const observed: NativeProviderPluginFiles = Object.freeze({
          selector: request.selector,
          files: Object.freeze(files),
          ...(checkTree ? { completeTreeMatches } : {}),
        });
        return observed;
      })
    )
  );
}

/**
 * Reads several plugins' files against one native listing taken by the caller.
 *
 * @remarks
 * The caller lists installed plugins once and holds the session's serialized permit for the
 * whole read. Root selection and file reads then run per plugin, so a failure confined to one
 * plugin becomes that plugin's `Unavailable` outcome and the others keep their observations.
 */
export function readPluginFileBatchesFromListing(
  kernel: Pick<EffectPlatformNodeProviderKernel, "readPluginEntry" | "matchPluginDirectoryEntries">,
  input: NativeProviderPluginFileBatchesReadInput,
  selectRoot: (selector: string) => Effect.Effect<string, NativeAgentProviderFailure>
): Effect.Effect<NativeProviderPluginFileBatches> {
  return Effect.forEach(
    input.plugins,
    (request) =>
      selectRoot(request.selector).pipe(
        Effect.flatMap((root) => readPluginFilesAtRoot(kernel, root, request)),
        Effect.match({
          onSuccess: (observation) => Object.freeze({ kind: "Observed" as const, observation }),
          onFailure: (failure) =>
            Object.freeze({
              kind: "Unavailable" as const,
              selector: request.selector,
              reason: failure.reason,
              detail: failure.detail,
            }),
        })
      ),
    { concurrency: 1 }
  ).pipe(Effect.map((plugins) => Object.freeze({ plugins: Object.freeze(plugins) })));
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
  readonly localOutput?: LocalOutputBudget;
  readonly wrapper: NativeCommandWrapper | undefined;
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
  readonly localOutput?: LocalOutputBudget;
  readonly provider: NativeAgentProviderId;
  readonly operation: NativeAgentProviderOperation;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly runTimeout?:
    | typeof PROCESS_RUN_TIMEOUT
    | typeof CODEX_UNFILTERED_PLUGIN_LIST_RUN_TIMEOUT;
}

function nativeCommandRunTimeout(
  provider: NativeAgentProviderId,
  args: readonly string[]
): typeof PROCESS_RUN_TIMEOUT | typeof CODEX_UNFILTERED_PLUGIN_LIST_RUN_TIMEOUT {
  return provider === "codex" &&
    args.length === 3 &&
    args[0] === "plugin" &&
    args[1] === "list" &&
    args[2] === "--json"
    ? CODEX_UNFILTERED_PLUGIN_LIST_RUN_TIMEOUT
    : PROCESS_RUN_TIMEOUT;
}

function runCommand(
  input: CommandRunInput
): Effect.Effect<NativeCommandOutput, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const cwd =
      input.provider === "antigravity"
        ? yield* prepareAntigravityGeminiRoot(
            input.fs,
            input.paths,
            input.operation,
            input.home
          ).pipe(
            Effect.catchIf(
              (error) =>
                input.operation === "probe" &&
                input.args.length === 1 &&
                input.args[0] === "--version" &&
                error.reason === "Missing" &&
                error.path === antigravityHomeLayout(input.paths, input.home).geminiRoot,
              () => Effect.succeed(null)
            )
          )
        : input.home;
    if (cwd === null) return yield* probeAntigravityInScratchHome(input);
    const env = providerEnvironment(input.paths, input.provider, input.home, input.claudeUserHome);
    return yield* spawnBoundedCommand({
      provider: input.provider,
      operation: input.operation,
      command: input.wrapper?.executable ?? input.command,
      args:
        input.wrapper === undefined
          ? input.args
          : [...input.wrapper.args, input.command, ...input.args],
      cwd,
      env: { ...env, ...input.wrapper?.env },
      spawner: input.spawner,
      localOutput: input.localOutput,
      runTimeout: nativeCommandRunTimeout(input.provider, input.args),
    });
  });
}

function probeAntigravityInScratchHome(
  input: CommandRunInput
): Effect.Effect<NativeCommandOutput, NativeAgentProviderFailure> {
  return Effect.scoped(
    Effect.gen(function* () {
      const { fs, paths } = input;
      // A configured TMPDIR can point into a native home. Use the POSIX
      // system scratch location where available and still check containment.
      const systemTemp = process.platform === "win32" ? tmpdir() : "/tmp";
      const tempRoot = yield* fs
        .realPath(systemTemp)
        .pipe(mapPlatform("antigravity", "probe", undefined, "not-started"));
      if (tempRoot === input.home || isContained(paths, input.home, tempRoot)) {
        return yield* fail(
          "antigravity",
          "probe",
          "InvalidInput",
          "not-started",
          input.home,
          "Antigravity version probe needs a temporary directory outside the target home"
        );
      }
      const scratch = yield* fs
        .makeTempDirectoryScoped({ directory: tempRoot, prefix: "habitat-agy-version-probe-" })
        .pipe(mapPlatform("antigravity", "probe", undefined, "not-started"));
      const home = yield* requireCanonicalDirectory(fs, paths, "antigravity", "probe", scratch);
      const cwd = paths.join(home, ".gemini");
      yield* requireNoAncestorAgentsDirectory(fs, paths, "probe", home);
      yield* fs
        .makeDirectory(cwd, { mode: 0o700 })
        .pipe(mapPlatform("antigravity", "probe", undefined, "not-started"));
      const searchPath = process.env.PATH;
      return yield* spawnBoundedCommand({
        provider: "antigravity",
        operation: "probe",
        command: input.command,
        args: ["--version"],
        cwd,
        env: {
          ...(searchPath === undefined ? {} : { PATH: searchPath }),
          HOME: home,
          USERPROFILE: home,
          TMPDIR: home,
          TMP: home,
          TEMP: home,
          XDG_CONFIG_HOME: paths.join(home, ".config"),
          XDG_CACHE_HOME: paths.join(home, ".cache"),
          XDG_DATA_HOME: paths.join(home, ".local", "share"),
          XDG_STATE_HOME: paths.join(home, ".local", "state"),
        },
        spawner: input.spawner,
      });
    })
  );
}

function prepareAntigravityGeminiRoot(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  operation: NativeAgentProviderOperation,
  home: string
): Effect.Effect<string, NativeAgentProviderFailure> {
  const { agyProcessHome, geminiRoot } = antigravityHomeLayout(paths, home);
  const observeOnly =
    operation === "probe" || operation === "inventory" || operation === "plugin-files-read";
  const requireRoot = requireCanonicalDirectory(fs, paths, "antigravity", operation, geminiRoot);
  const readRoot = fs.lstat(geminiRoot).pipe(
    mapPlatform("antigravity", operation, geminiRoot, "not-started"),
    Effect.flatMap((status) =>
      status.type === "SymbolicLink"
        ? fail(
            "antigravity",
            operation,
            "Aliased",
            "not-started",
            geminiRoot,
            "Antigravity Gemini root is aliased"
          )
        : requireRoot
    ),
    Effect.catchIf(
      (error) => error.reason === "Missing",
      () =>
        fail(
          "antigravity",
          operation,
          "Missing",
          "not-started",
          geminiRoot,
          "Antigravity Gemini root has not been initialized"
        )
    )
  );
  return requireNoAncestorAgentsDirectory(fs, paths, operation, agyProcessHome).pipe(
    Effect.andThen(
      observeOnly || geminiRoot === home
        ? readRoot
        : fs
            .makeDirectory(geminiRoot, { recursive: true })
            .pipe(
              mapPlatform("antigravity", operation, geminiRoot, "not-started"),
              Effect.andThen(requireRoot)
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
  if (input.localOutput !== undefined && input.localOutput.remaining <= 0) {
    return fail(
      input.provider,
      input.operation,
      "LimitExceeded",
      "not-started",
      undefined,
      "Local listing exhausted its cumulative command output limit"
    );
  }
  const command = ChildProcess.make(input.command, input.args, {
    cwd: input.cwd,
    env: input.env,
    extendEnv: false,
    stdin: "ignore",
    forceKillAfter: input.localOutput === undefined ? PROCESS_FORCE_KILL_AFTER : "250 millis",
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
            collectBoundedOutput(
              process.stdout,
              input.provider,
              input.operation,
              "started",
              input.localOutput
            ),
            collectBoundedOutput(
              process.stderr,
              input.provider,
              input.operation,
              "started",
              input.localOutput
            ),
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
            duration: input.runTimeout ?? PROCESS_RUN_TIMEOUT,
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
  phase: NativeProviderCommandPhase,
  localOutput?: LocalOutputBudget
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
      if (localOutput !== undefined) localOutput.remaining -= chunk.byteLength;
      return bytes > MAX_PROCESS_OUTPUT_BYTES ||
        (localOutput !== undefined && localOutput.remaining < 0)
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

function requireInstalledPluginRoot(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  operation: NativeAgentProviderOperation,
  home: string,
  claudeUserHome: string | null,
  rootInput: string
): Effect.Effect<string, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const root = yield* resolvePluginRootInput(
      fs,
      paths,
      provider,
      operation,
      home,
      claudeUserHome,
      rootInput
    );
    if (!isCanonicalAbsolutePath(paths, root) || !isContained(paths, home, root)) {
      return yield* fail(
        provider,
        operation,
        "Aliased",
        "not-started",
        root,
        "Installed plugin root is outside the canonical provider home"
      );
    }
    return yield* requireCanonicalDirectory(fs, paths, provider, operation, root);
  });
}

// Runtime metadata has smaller limits than explicit plugin-file verification. An
// exhausted budget leaves an observation gap so absence cannot justify removal.
const MAX_RUNTIME_ENTRIES_PER_PLUGIN = 2_048;
const MAX_RUNTIME_ENTRIES_PER_INVENTORY = 16_384;
const MAX_RUNTIME_PATH_DEPTH = 16;
const MAX_RUNTIME_FILE_BYTES = 1024 * 1024;
const MAX_RUNTIME_BYTES_PER_PLUGIN = 8 * MAX_RUNTIME_FILE_BYTES;
const MAX_RUNTIME_BYTES_PER_INVENTORY = 32 * MAX_RUNTIME_FILE_BYTES;
const UNREAD_RUNTIME_FILE = new Uint8Array();
const SKIPPED_RUNTIME_DIRECTORIES = new Set(["node_modules", ".git"]);
const CLAUDE_MARKDOWN_ROOTS = new Set(["agents", "commands", "output-styles"]);
const UNSUPPORTED_RUNTIME_ROOTS = {
  codex: new Set([
    ".agents",
    ".codex",
    ".migrated-command-skills",
    "agents",
    "commands",
    "output-styles",
  ]),
  claude: new Set([".claude", "bin", "evals", "mods", "monitors", "themes", "workflows"]),
};

type RuntimeReadBudget = { entries: number; bytes: number };
type RuntimeReadContext = Readonly<{
  provider: "codex" | "claude";
  fs: FileSystem.FileSystem;
  paths: Path.Path;
  budget: RuntimeReadBudget;
  inventoryBudget: RuntimeReadBudget;
  files: Map<string, Uint8Array>;
  gaps: Set<string>;
}>;

function observeInstalledPluginRuntimes(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: "codex" | "claude",
  home: string,
  claudeUserHome: string | null,
  plugins: readonly NativeProviderPluginObservation[],
  installedRoot: (plugin: NativeProviderPluginObservation) => string | null,
  selectedMarketplace: string | undefined
): Effect.Effect<readonly NativeProviderPluginObservation[]> {
  return Effect.suspend(() => {
    const inventoryBudget = {
      entries: MAX_RUNTIME_ENTRIES_PER_INVENTORY,
      bytes: MAX_RUNTIME_BYTES_PER_INVENTORY,
    };
    // The selected payload has its own declarations. Foreign installed packages
    // need this finite observation budget to supply collision evidence.
    const prioritized =
      selectedMarketplace === undefined
        ? plugins
        : [...plugins].sort(
            (left, right) =>
              Number(left.marketplaceIdentity === selectedMarketplace) -
              Number(right.marketplaceIdentity === selectedMarketplace)
          );
    return Effect.forEach(prioritized, (plugin) => {
      if (!plugin.installed) return Effect.succeed(plugin);
      const context: RuntimeReadContext = {
        provider,
        fs,
        paths,
        inventoryBudget,
        budget: { entries: MAX_RUNTIME_ENTRIES_PER_PLUGIN, bytes: MAX_RUNTIME_BYTES_PER_PLUGIN },
        files: new Map(),
        gaps: new Set(),
      };
      if (plugin.enabled === null) context.gaps.add("Plugin enablement is unknown");
      const rootInput = installedRoot(plugin);
      const read =
        inventoryBudget.entries === 0
          ? Effect.fail("Plugin runtime inventory exceeded the entry limit")
          : rootInput === null
            ? Effect.fail("Installed plugin root is unknown")
            : requireInstalledPluginRoot(
                fs,
                paths,
                provider,
                "inventory",
                home,
                claudeUserHome,
                rootInput
              ).pipe(
                Effect.mapError(
                  (error) => `Installed plugin root is unavailable (${error.reason})`
                ),
                Effect.flatMap((root) =>
                  readPluginRuntimeDirectory(context, root, "").pipe(
                    Effect.andThen(readDeclaredPluginRuntimeHooks(context, root))
                  )
                )
              );
      return read.pipe(
        Effect.catch((gap) =>
          Effect.sync(() => {
            context.gaps.add(gap);
          })
        ),
        Effect.map(() => {
          const observation = observePluginRuntime(provider, plugin.name, context.files);
          const runtime: NativePluginRuntimeObservation = Object.freeze({
            ...observation,
            unobserved: Object.freeze(
              [...new Set([...context.gaps, ...observation.unobserved])].sort()
            ),
          });
          return Object.freeze({ ...plugin, runtime });
        })
      );
    }).pipe(
      Effect.map((observed) =>
        observed.sort((left, right) =>
          left.selector < right.selector ? -1 : Number(left.selector > right.selector)
        )
      )
    );
  });
}

function readPluginRuntimeDirectory(
  context: RuntimeReadContext,
  root: string,
  relative: string
): Effect.Effect<void, string> {
  return Effect.gen(function* () {
    if (relative !== "" && relative.split("/").length > MAX_RUNTIME_PATH_DEPTH) {
      return yield* Effect.fail("Plugin runtime paths exceeded the depth limit");
    }
    const directory = relative === "" ? root : context.paths.join(root, relative);
    const available = Math.min(context.budget.entries, context.inventoryBudget.entries);
    if (available === 0) return yield* Effect.fail("Plugin runtime paths exceeded the entry limit");
    const listing = yield* listPluginRuntimeEntries(context.fs, directory, available);
    context.budget.entries -= listing.names.length;
    context.inventoryBudget.entries -= listing.names.length;
    if (listing.truncated)
      return yield* Effect.fail("Plugin runtime paths exceeded the entry limit");
    for (const name of listing.names.sort()) {
      if (SKIPPED_RUNTIME_DIRECTORIES.has(name)) continue;
      const child = relative === "" ? name : `${relative}/${name}`;
      yield* readPluginRuntimeEntry(context, root, child).pipe(
        Effect.catch((gap) =>
          Effect.sync(() => {
            context.gaps.add(gap);
          })
        )
      );
    }
  });
}

function listPluginRuntimeEntries(
  fs: FileSystem.FileSystem,
  directory: string,
  limit: number
): Effect.Effect<{ names: string[]; truncated: boolean }, string> {
  return Effect.gen(function* () {
    yield* requireCanonicalRuntimePath(fs, directory);
    const listing = yield* readBoundedDirectoryEntries(directory, limit);
    yield* requireCanonicalRuntimePath(fs, directory);
    return { names: listing.entries.map((entry) => entry.name), truncated: listing.truncated };
  });
}

function readBoundedDirectoryEntries(
  directory: string,
  limit: number
): Effect.Effect<{ entries: Dirent[]; truncated: boolean }, string> {
  return Effect.tryPromise({
    try: async (signal) => {
      const handle = await opendir(directory, { bufferSize: Math.min(32, limit + 1) });
      const entries: Dirent[] = [];
      for await (const entry of handle) {
        signal.throwIfAborted();
        if (entries.length === limit) return { entries, truncated: true };
        entries.push(entry);
      }
      return { entries, truncated: false };
    },
    catch: () => "Plugin directory could not be read",
  });
}

function inspectRuntimeSubdirectory(
  context: RuntimeReadContext,
  root: string,
  relative: string
): Effect.Effect<void, string> {
  const segments = relative.split("/");
  const [directory = ""] = segments;
  const depth = segments.length;
  const markdownRoot = context.provider === "claude" && CLAUDE_MARKDOWN_ROOTS.has(directory);
  const supported =
    directory === "skills" ||
    directory === "hooks" ||
    (depth === 1 && (directory === `.${context.provider}-plugin` || markdownRoot));
  if (supported) return readPluginRuntimeDirectory(context, root, relative);
  if ((depth === 1 && UNSUPPORTED_RUNTIME_ROOTS[context.provider].has(directory)) || markdownRoot) {
    return Effect.fail(`Unobserved plugin effects in ${relative}/`);
  }
  return Effect.void;
}

function readPluginRuntimeEntry(
  context: RuntimeReadContext,
  root: string,
  relative: string,
  readDeclaredHook = false
): Effect.Effect<void, string> {
  return Effect.gen(function* () {
    if (
      canonicalRelativeFile(relative) === undefined ||
      /[\u0000-\u001f\u007f\ufffd]/u.test(relative)
    ) {
      return yield* Effect.fail("A plugin runtime entry has an unsupported path");
    }
    const { fs, paths, budget, inventoryBudget } = context;
    const candidate = paths.join(root, relative);
    yield* requireCanonicalRuntimePath(fs, candidate);
    const status = yield* fs
      .lstat(candidate)
      .pipe(Effect.mapError(() => "A plugin runtime entry could not be inspected"));
    if (status.type === "Directory") {
      if (readDeclaredHook) return yield* Effect.fail("A plugin runtime hook path is not a file");
      return yield* inspectRuntimeSubdirectory(context, root, relative);
    }
    if (status.type !== "File") {
      return yield* Effect.fail("A plugin runtime entry is not a regular file or directory");
    }
    if (!readDeclaredHook && !pluginRuntimeFileNeedsBytes(context.provider, relative)) {
      // Hook commands can use ordinary script support files without making
      // those files independent hook declarations. Keep nested runtime artifacts visible.
      if (relative.startsWith("hooks/scripts/")) {
        if (/\/SKILL\.md$/iu.test(relative)) {
          return yield* Effect.fail(`Unobserved plugin effects in ${relative}`);
        }
        if (
          !/(?:\.(?:mcpb|dxt)$|\/\.(?:codex-plugin|claude-plugin)\/plugin\.json$)/iu.test(relative)
        ) {
          return;
        }
      }
      context.files.set(relative, UNREAD_RUNTIME_FILE);
      return;
    }
    const limit = Math.min(budget.bytes, inventoryBudget.bytes, MAX_RUNTIME_FILE_BYTES);
    if (status.size < 0n || status.size > BigInt(limit)) {
      return yield* Effect.fail("Plugin runtime files exceeded the byte limit");
    }
    const size = Number(status.size);
    budget.bytes -= size;
    inventoryBudget.bytes -= size;
    const bytes = yield* readPluginRuntimeFile(fs, candidate, status, size);
    context.files.set(relative, bytes);
  });
}

function readDeclaredPluginRuntimeHooks(
  context: RuntimeReadContext,
  root: string
): Effect.Effect<void> {
  return Effect.gen(function* () {
    const manifest = context.files.get(`.${context.provider}-plugin/plugin.json`);
    for (const relative of pluginRuntimeDeclaredHookPaths(context.provider, manifest)) {
      const observed = context.files.get(relative);
      if (observed !== undefined && observed !== UNREAD_RUNTIME_FILE) continue;
      const segments = relative.split("/");
      if (segments.some((segment) => SKIPPED_RUNTIME_DIRECTORIES.has(segment))) {
        context.gaps.add("A declared plugin hook uses an excluded directory");
        continue;
      }
      if (segments.length > MAX_RUNTIME_PATH_DEPTH) {
        context.gaps.add("Plugin runtime paths exceeded the depth limit");
        continue;
      }
      if (observed === undefined) {
        if (context.budget.entries === 0 || context.inventoryBudget.entries === 0) {
          context.gaps.add("Plugin runtime paths exceeded the entry limit");
          break;
        }
        context.budget.entries -= 1;
        context.inventoryBudget.entries -= 1;
      }
      context.files.delete(relative);
      yield* readPluginRuntimeEntry(context, root, relative, true).pipe(
        Effect.catch((gap) =>
          Effect.sync(() => {
            context.gaps.add(gap);
          })
        )
      );
    }
  });
}

function requireCanonicalRuntimePath(
  fs: FileSystem.FileSystem,
  candidate: string
): Effect.Effect<void, string> {
  return fs.realPath(candidate).pipe(
    Effect.mapError(() => "A plugin runtime entry could not be resolved"),
    Effect.flatMap((resolved) =>
      resolved === candidate ? Effect.void : Effect.fail("A plugin runtime entry is aliased")
    )
  );
}

function readPluginRuntimeFile(
  fs: FileSystem.FileSystem,
  path: string,
  status: FileSystem.File.Info,
  size: number
): Effect.Effect<Uint8Array, string> {
  return Effect.gen(function* () {
    const handle = yield* fs.open(path, { flag: "r", noFollow: true });
    const opened = yield* handle.stat;
    yield* requireCanonicalRuntimePath(fs, path);
    if (!sameRuntimeFile(status, opened)) {
      return yield* Effect.fail("A plugin runtime file changed while opening");
    }
    const bytes = new Uint8Array(size + 1);
    let read = 0;
    while (read < bytes.length) {
      const count = yield* handle.read(bytes.subarray(read));
      if (count === 0) break;
      read += count;
    }
    const current = yield* fs.lstat(path);
    if (read !== size || !sameRuntimeFile(status, current)) {
      return yield* Effect.fail("A plugin runtime file changed while reading");
    }
    yield* requireCanonicalRuntimePath(fs, path);
    return bytes.subarray(0, size);
  }).pipe(
    Effect.scoped,
    Effect.mapError((error) =>
      typeof error === "string" ? error : "A plugin runtime file could not be read"
    )
  );
}

function sameRuntimeFile(left: FileSystem.File.Info, right: FileSystem.File.Info): boolean {
  return (
    right.type === "File" &&
    Option.isSome(left.ino) &&
    Option.isSome(right.ino) &&
    left.ino.value === right.ino.value &&
    left.dev === right.dev &&
    left.size === right.size &&
    Option.getOrUndefined(left.mtime)?.getTime() === Option.getOrUndefined(right.mtime)?.getTime()
  );
}

/**
 * Compare the names in every directory named by the manifest. The point reads
 * already checked each file's bytes, type and mode. Never enter an unexpected subtree.
 */
function matchPluginDirectoryEntries(
  fs: FileSystem.FileSystem,
  paths: Path.Path,
  provider: NativeAgentProviderId,
  home: string,
  root: string,
  files: readonly NativeProviderPluginFileRequest[]
): Effect.Effect<boolean, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const operation = "plugin-files-read";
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
    const directories = new Map<string, Set<string>>();
    for (const file of files) {
      let directory = root;
      for (const name of file.relativePath.split("/")) {
        let children = directories.get(directory);
        if (children === undefined) {
          children = new Set();
          directories.set(directory, children);
        }
        children.add(name);
        directory = paths.join(directory, name);
      }
    }
    for (const [directory, children] of directories) {
      yield* requireCanonicalDirectory(fs, paths, provider, operation, directory);
      const { entries, truncated } = yield* readBoundedDirectoryEntries(
        directory,
        children.size + 1
      ).pipe(
        Effect.mapError((detail) =>
          failure(provider, operation, "FilesystemFailed", "not-started", directory, detail)
        )
      );
      yield* requireCanonicalDirectory(fs, paths, provider, operation, directory);
      if (truncated) return false;
      let count = 0;
      for (const entry of entries) {
        const name = entry.name;
        if (!children.has(name)) {
          const extra = paths.join(directory, name);
          if (entry.isSymbolicLink()) {
            return yield* fail(
              provider,
              operation,
              "Aliased",
              "not-started",
              extra,
              "Unexpected plugin entry is a symbolic link"
            );
          }
          if (name === ".in_use" && directory === root && entry.isDirectory()) {
            // Antigravity reserves this directory in its projected bundles.
            if (provider === "antigravity") continue;
            if (provider === "claude") {
              yield* requireCanonicalDirectory(fs, paths, provider, operation, extra);
              const locks = yield* readBoundedDirectoryEntries(
                extra,
                MAX_RUNTIME_ENTRIES_PER_PLUGIN
              ).pipe(
                Effect.mapError((detail) =>
                  failure(provider, operation, "FilesystemFailed", "not-started", extra, detail)
                )
              );
              yield* requireCanonicalDirectory(fs, paths, provider, operation, extra);
              // Claude writes PID locks and their temporary files in this directory.
              if (
                !locks.truncated &&
                locks.entries.every(
                  (lock) => lock.isFile() && /^[1-9][0-9]*(?:\.tmp\.[0-9a-f]{8})?$/.test(lock.name)
                )
              )
                continue;
            }
          }
          return false;
        }
        count++;
      }
      if (count !== children.size) return false;
    }
    return true;
  });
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
      ...(input.mode === undefined
        ? {}
        : { mode: (Number(status.mode) & 0o100) === 0 ? ("0644" as const) : ("0755" as const) }),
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
