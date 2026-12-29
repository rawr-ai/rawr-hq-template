import { NodeServices } from "@effect/platform-node";
import type {
  AntigravityBundleInputEntry,
  AntigravityNativeAgentProviderSession,
  NativeAgentProviderFailure,
  NativeAgentProviderOperation,
  NativeAgentProviderResource,
  NativeLocalPluginInput,
  NativeMarketplaceSource,
  NativeProviderCapabilities,
  NativeProviderCommandPhase,
  NativeProviderInventory,
  NativeProviderMarketplaceObservation,
  NativeProviderMarketplaceSourceObservation,
  NativeProviderMcpServerObservation,
  NativeProviderMutationResult,
  NativeProviderPluginObservation,
  NativeProviderSessionInput,
} from "@habitat-ai/resource-native-agent-provider";
import {
  CanonicalGitRepositoryUrlSchema,
  MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES,
  MAX_NATIVE_PROVIDER_PLUGIN_FILES,
  MAX_NATIVE_PROVIDER_PLUGINS,
  NativeProviderInventorySchema,
  PluginVersionSchema,
  projectAntigravityPluginBundle,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect, type PlatformError } from "effect";
import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";
import {
  acquireEffectPlatformNodeProvider,
  decodeProviderJson,
  type EffectPlatformNodeProviderKernel,
  type EffectPlatformNodeRequirements,
  type LocalPluginObservations,
  type NormalizedInventoryOptions,
  readLocalPlugins,
  readPluginFileBatchesFromListing,
  readPluginFilesAtRoot,
  requireGitMarketplaceSource,
  requireInventoryOptions,
  requireMarketplaceIdentityInput,
  requireMarketplaceSource,
  requirePluginFileBatchesReadInput,
  requirePluginFilesReadInput,
  requirePluginSelectorInput,
  shouldObserveProviderMcpConfig,
} from "#native-agent-provider-effect-platform-node";

import {
  CanonicalPluginNameSchema,
  computeDirectoryTreeSha256,
  deletePluginLedgerEntry,
  isLedgerAcceptedDigest,
  type PluginLedgerEntry,
  readLedgerKnownPluginTreeSha256,
  readPluginLedger,
  recordPendingPluginInstall,
  settlePluginInstall,
  sweepAntigravityTransientArtifacts,
} from "./ledger.js";
import {
  addAntigravityMcpServer,
  readAntigravityLiveMcpServers,
  removeAntigravityMcpServer,
} from "./mcp.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();
const MAX_MARKETPLACE_MANIFEST_BYTES = 2 * 1_024 * 1_024;

const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);
const ObservedPluginNameSchema = Type.String({
  pattern: "^[^\\u0000-\\u001f\\u007f@/\\\\]{1,256}$",
  minLength: 1,
  maxLength: 256,
});
const MarketplaceNameSchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9_-]*$",
  maxLength: 128,
});

const AntigravityPluginListSchema = Type.Array(
  Type.Object(
    {
      name: Type.String(),
      enabled: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
      version: Type.Optional(NullableStringSchema),
      source: Type.Optional(NullableStringSchema),
      path: Type.Optional(NullableStringSchema),
    },
    { additionalProperties: true }
  ),
  { maxItems: 4_096 }
);

const StagedMarketplaceRecordSchema = Type.Object(
  {
    identity: MarketplaceNameSchema,
    source: Type.Union([
      Type.Object(
        {
          kind: Type.Literal("git"),
          repositoryUrl: CanonicalGitRepositoryUrlSchema,
          revision: Type.Union([
            Type.String({ pattern: "^[^\\s#]+$", minLength: 1, maxLength: 256 }),
            Type.Null(),
          ]),
        },
        { additionalProperties: false }
      ),
      Type.Object(
        {
          kind: Type.Literal("local"),
          root: Type.String({ minLength: 1, maxLength: 16_384 }),
        },
        { additionalProperties: false }
      ),
      Type.Null(),
    ]),
    plugins: Type.Array(CanonicalPluginNameSchema, { maxItems: 4_096 }),
  },
  { additionalProperties: false }
);

const ClaudeSourceMarketplaceSchema = Type.Object(
  {
    name: MarketplaceNameSchema,
    plugins: Type.Array(
      Type.Object(
        {
          name: CanonicalPluginNameSchema,
          source: Type.String({ minLength: 1, maxLength: 1_024 }),
        },
        { additionalProperties: true }
      ),
      { minItems: 1, maxItems: 4_096 }
    ),
  },
  { additionalProperties: true }
);

const CodexSourceMarketplaceSchema = Type.Object(
  {
    name: MarketplaceNameSchema,
    plugins: Type.Array(
      Type.Object(
        {
          name: CanonicalPluginNameSchema,
          source: Type.Object(
            {
              source: Type.Literal("local"),
              path: Type.String({ minLength: 1, maxLength: 1_024 }),
            },
            { additionalProperties: true }
          ),
        },
        { additionalProperties: true }
      ),
      { minItems: 1, maxItems: 4_096 }
    ),
  },
  { additionalProperties: true }
);

type AntigravityPluginList = Static<typeof AntigravityPluginListSchema>;

interface StagedMarketplaceRecord {
  readonly identity: string;
  readonly source: NativeProviderMarketplaceSourceObservation | null;
  readonly plugins: readonly string[];
  readonly installedRoot: string;
}

interface DeclaredSourcePlugin {
  readonly name: string;
  readonly relativeSourcePath: string;
}

const ANTIGRAVITY_CAPABILITIES = [
  "marketplace-list",
  "marketplace-add",
  "marketplace-remove",
  "plugin-list",
  "plugin-install",
  "plugin-enable",
  "plugin-disable",
  "plugin-remove",
  "mcp-add",
  "mcp-remove",
] satisfies Extract<NativeProviderCapabilities, { provider: "antigravity" }>["capabilities"];

/** Overrides the ordinary Antigravity or Git command only for focused provider tests. */
export interface AntigravityEffectPlatformNodeProviderOptions {
  readonly command?: string;
  readonly gitCommand?: string;
}

/**
 * Constructs the platform-requiring Antigravity provider without choosing a runtime.
 */
export function makeAntigravityEffectPlatformNodeProvider(
  options: AntigravityEffectPlatformNodeProviderOptions = {}
): NativeAgentProviderResource<
  AntigravityNativeAgentProviderSession,
  EffectPlatformNodeRequirements
> {
  const command = options.command ?? "agy";
  const gitCommand = options.gitCommand ?? "git";
  return Object.freeze({
    listLocalPlugins: (input: NativeLocalPluginInput) =>
      readLocalPlugins("antigravity", command, input, {}, observeLocalAntigravityPlugins),
    acquire: (input: NativeProviderSessionInput) =>
      acquireEffectPlatformNodeProvider("antigravity", command, input).pipe(
        Effect.map((kernel): AntigravityNativeAgentProviderSession => {
          const probe: AntigravityNativeAgentProviderSession["probe"] = () =>
            kernel.serialized(
              "probe",
              Effect.gen(function* () {
                const version = yield* kernel.run("probe", ["--version"]);
                return Object.freeze({
                  provider: "antigravity",
                  home: kernel.home,
                  version: yield* requireVersion(version.stdout),
                  capabilities: [...ANTIGRAVITY_CAPABILITIES],
                }) satisfies NativeProviderCapabilities;
              })
            );

          const inventory: AntigravityNativeAgentProviderSession["inventory"] = (
            inventoryOptions
          ) =>
            kernel.serialized(
              "inventory",
              requireInventoryOptions("antigravity", inventoryOptions).pipe(
                Effect.flatMap((validated) => antigravityInventory(kernel, validated))
              )
            );

          return Object.freeze({
            provider: "antigravity",
            home: kernel.home,
            probe,
            inventory,
            readPluginFiles: (request) =>
              kernel.serialized(
                "plugin-files-read",
                requirePluginFilesReadInput("antigravity", "plugin-files-read", request).pipe(
                  Effect.flatMap((validated) =>
                    antigravityInstalledPlugins(kernel).pipe(
                      Effect.flatMap((plugins) => selectPluginRoot(plugins, validated.selector)),
                      Effect.flatMap((root) => readPluginFilesAtRoot(kernel, root, validated))
                    )
                  )
                )
              ),
            readPluginFileBatches: (request) =>
              kernel.serialized(
                "plugin-files-read",
                requirePluginFileBatchesReadInput("antigravity", "plugin-files-read", request).pipe(
                  Effect.flatMap((validated) =>
                    antigravityInstalledPlugins(kernel).pipe(
                      Effect.flatMap((plugins) =>
                        readPluginFileBatchesFromListing(kernel, validated, (selector) =>
                          selectPluginRoot(plugins, selector)
                        )
                      )
                    )
                  )
                )
              ),
            addMarketplace: (source) =>
              kernel.serialized(
                "marketplace-add",
                requireMarketplaceSource("antigravity", "marketplace-add", source).pipe(
                  Effect.flatMap((validated) =>
                    sweepAntigravityTransientArtifacts(kernel, "marketplace-add").pipe(
                      Effect.andThen(stageAntigravityMarketplace(kernel, gitCommand, validated))
                    )
                  )
                )
              ),
            removeMarketplace: (request) =>
              kernel.serialized(
                "marketplace-remove",
                requireMarketplaceIdentityInput("antigravity", "marketplace-remove", request).pipe(
                  Effect.flatMap((identity) =>
                    sweepAntigravityTransientArtifacts(kernel, "marketplace-remove").pipe(
                      Effect.andThen(removeStagedMarketplace(kernel, identity))
                    )
                  )
                )
              ),
            installPlugin: (request) =>
              kernel.serialized(
                "plugin-install",
                requirePluginSelectorInput("antigravity", "plugin-install", request).pipe(
                  Effect.flatMap((selector) =>
                    sweepAntigravityTransientArtifacts(kernel, "plugin-install").pipe(
                      Effect.andThen(installStagedPlugin(kernel, selector))
                    )
                  )
                )
              ),
            enablePlugin: (request) =>
              kernel.serialized(
                "plugin-enable",
                requirePluginSelectorInput("antigravity", "plugin-enable", request).pipe(
                  Effect.flatMap((selector) => {
                    const parsed = splitSelector(selector, "plugin-enable");
                    return parsed === null
                      ? Effect.fail(
                          providerFailure(
                            "plugin-enable",
                            "InvalidInput",
                            "not-started",
                            "Plugin selector is not canonical"
                          )
                        )
                      : sweepAntigravityTransientArtifacts(kernel, "plugin-enable").pipe(
                          Effect.andThen(
                            kernel.mutation("plugin-enable", ["plugin", "enable", parsed.name])
                          )
                        );
                  })
                )
              ),
            removePlugin: (request) =>
              kernel.serialized(
                "plugin-remove",
                requirePluginSelectorInput("antigravity", "plugin-remove", request).pipe(
                  Effect.flatMap((selector) =>
                    sweepAntigravityTransientArtifacts(kernel, "plugin-remove").pipe(
                      Effect.andThen(removeInstalledPlugin(kernel, selector))
                    )
                  )
                )
              ),
            addMcpServer: (request) => addAntigravityMcpServer(kernel, request),
            removeMcpServer: (request) => removeAntigravityMcpServer(kernel, request),
          });
        })
      ),
  });
}

/**
 * Constructs a ready Antigravity resource whose Node platform is supplied only while
 * acquiring a session.
 */
export function makeNodeAntigravityNativeAgentProviderResource(
  options: AntigravityEffectPlatformNodeProviderOptions = {}
): NativeAgentProviderResource<AntigravityNativeAgentProviderSession, never> {
  const provider = makeAntigravityEffectPlatformNodeProvider(options);
  return Object.freeze({
    listLocalPlugins: (input: NativeLocalPluginInput) =>
      provider.listLocalPlugins(input).pipe(Effect.provide(NodeServices.layer)),
    acquire: (input) => provider.acquire(input).pipe(Effect.provide(NodeServices.layer)),
  });
}

function observeLocalAntigravityPlugins(
  kernel: EffectPlatformNodeProviderKernel,
  observations: LocalPluginObservations
) {
  return Effect.gen(function* () {
    const output = yield* kernel.run("inventory", ["plugin", "list", "--json"]).pipe(
      Effect.catchIf(
        (error) =>
          error.reason === "Missing" &&
          error.commandPhase === "not-started" &&
          error.path === kernel.geminiRoot,
        () => Effect.succeed(null)
      )
    );
    if (output === null) {
      observations.issue("Uninitialized");
      return;
    }
    if (output.stderr.trim()) observations.issue("ProtocolFailed");
    const rows = yield* decodeProviderJson(
      "antigravity",
      "inventory",
      Type.Array(Type.Unknown()),
      output.stdout
    );
    if (rows.length === 0 && observations.problems === 0) observations.completed();
    if (rows.length > MAX_NATIVE_PROVIDER_PLUGINS) observations.issue("LimitExceeded");
    for (const entry of rows.slice(0, MAX_NATIVE_PROVIDER_PLUGINS)) {
      if (!Value.Check(AntigravityPluginListSchema.items, entry)) {
        observations.issue("ProtocolFailed");
        continue;
      }
      const origin = localAntigravityOrigin(entry.source);
      const accepted = observations.register({
        name: entry.name,
        marketplace: null,
        origin,
        scope: null,
        version: entry.version ?? null,
        enabled: entry.enabled ?? null,
      });
      if (accepted && origin === "unknown" && entry.source != null) {
        observations.issue("UnsupportedEntry", null, entry.name);
      }
    }
  });
}

function localAntigravityOrigin(source: string | null | undefined) {
  switch (source) {
    case "claude-code":
      return "imported-claude-code";
    case "gemini-cli":
      return "imported-gemini-cli";
    case "antigravity":
      return "marketplace";
    case "":
      return "unmanaged-local";
    default:
      return "unknown";
  }
}

function antigravityInstalledPlugins(
  kernel: EffectPlatformNodeProviderKernel
): Effect.Effect<readonly NativeProviderPluginObservation[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const pluginOutput = yield* kernel.run("plugin-files-read", ["plugin", "list", "--json"]);
    const pluginRecord = yield* decodeProviderJson(
      "antigravity",
      "inventory",
      AntigravityPluginListSchema,
      pluginOutput.stdout
    );
    const stagedMarketplaces = yield* readStagedMarketplaces(kernel);
    const pluginLedger = yield* readPluginLedger(kernel, "inventory", "command-returned");
    const ledgerByName = new Map(pluginLedger.map((entry) => [entry.name, entry] as const));
    const marketplaces: readonly NativeProviderMarketplaceObservation[] = stagedMarketplaces.map(
      (entry) =>
        Object.freeze({
          identity: entry.identity,
          source: entry.source,
          installedRoot: entry.installedRoot,
        })
    );
    const plugins = yield* Effect.forEach(
      pluginRecord,
      (entry) => normalizePlugin(kernel, ledgerByName, entry),
      { concurrency: 1 }
    );
    yield* requireUniqueInventory(marketplaces, plugins, []);
    return Object.freeze([...plugins].sort(bySelector));
  });
}

function antigravityInventory(
  kernel: EffectPlatformNodeProviderKernel,
  options: NormalizedInventoryOptions
): Effect.Effect<NativeProviderInventory, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const pluginOutput = yield* kernel.run("inventory", ["plugin", "list", "--json"]).pipe(
      Effect.catchIf(
        (error) =>
          error.reason === "Missing" &&
          error.commandPhase === "not-started" &&
          error.path === kernel.geminiRoot,
        () => Effect.succeed(null)
      )
    );
    if (pluginOutput === null) {
      return Object.freeze({
        provider: "antigravity" as const,
        antigravityHomeState: "Uninitialized" as const,
        marketplaces: [],
        plugins: [],
        mcpServers: [],
        managedMcpServers: [],
      });
    }
    const pluginRecord = yield* decodeProviderJson(
      "antigravity",
      "inventory",
      AntigravityPluginListSchema,
      pluginOutput.stdout
    );
    const stagedMarketplaces = yield* readStagedMarketplaces(kernel);
    const pluginLedger = yield* readPluginLedger(kernel, "inventory", "command-returned");
    const managedMcpServers = yield* kernel.readManagedMcpLedger("inventory");
    const shouldObserveMcp = shouldObserveProviderMcpConfig(options, managedMcpServers);
    const mcpServers = shouldObserveMcp
      ? yield* readAntigravityLiveMcpServers(kernel, "inventory", "not-started")
      : Object.freeze([]);
    const ledgerByName = new Map(pluginLedger.map((entry) => [entry.name, entry] as const));
    const marketplaces: readonly NativeProviderMarketplaceObservation[] = stagedMarketplaces.map(
      (entry) =>
        Object.freeze({
          identity: entry.identity,
          source: entry.source,
          installedRoot: entry.installedRoot,
        })
    );
    const plugins = yield* Effect.forEach(
      pluginRecord,
      (entry) => normalizePlugin(kernel, ledgerByName, entry),
      { concurrency: 1 }
    );
    yield* requireUniqueInventory(marketplaces, plugins, mcpServers);
    const normalized = Object.freeze({
      provider: "antigravity" as const,
      marketplaces: [...marketplaces].sort(byIdentity),
      plugins: [...plugins].sort(bySelector),
      mcpServers: [...mcpServers].sort(byMcpName),
      managedMcpServers,
    });
    return Value.Check(NativeProviderInventorySchema, normalized)
      ? normalized
      : yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "command-returned",
            "Antigravity native inventory contains non-canonical facts"
          )
        );
  });
}

function readStagedMarketplaces(
  kernel: EffectPlatformNodeProviderKernel
): Effect.Effect<readonly StagedMarketplaceRecord[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const marketplacesDir = kernel.paths.join(kernel.geminiRoot, "config", "marketplaces");
    const exists = yield* kernel.fs
      .exists(marketplacesDir)
      .pipe(mapFs("inventory", marketplacesDir, "command-returned"));
    if (!exists) return Object.freeze([]);

    const verifiedMarketplacesDir = yield* kernel.requireLocalDirectory(
      "inventory",
      marketplacesDir
    );
    if (!isContained(kernel.paths, kernel.home, verifiedMarketplacesDir)) {
      return yield* Effect.fail(
        providerFailure(
          "inventory",
          "Aliased",
          "command-returned",
          "Antigravity marketplaces directory escaped the explicit provider home",
          verifiedMarketplacesDir
        )
      );
    }

    const childNames = yield* kernel.fs
      .readDirectory(verifiedMarketplacesDir)
      .pipe(mapFs("inventory", verifiedMarketplacesDir, "command-returned"));

    const records: StagedMarketplaceRecord[] = [];
    for (const childName of [...childNames].sort(compareText)) {
      if (childName.startsWith(".")) continue;
      const entryDir = kernel.paths.join(verifiedMarketplacesDir, childName);
      const entryRoot = yield* kernel.requireLocalDirectory("inventory", entryDir);
      const manifestPath = kernel.paths.join(entryRoot, "marketplace.json");
      const rawText = yield* readBoundedRegularUtf8File(
        kernel,
        "inventory",
        entryRoot,
        manifestPath,
        MAX_MARKETPLACE_MANIFEST_BYTES,
        "command-returned"
      );
      const decoded = yield* decodeProviderJson(
        "antigravity",
        "inventory",
        StagedMarketplaceRecordSchema,
        rawText
      );
      if (decoded.identity !== childName) {
        return yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "command-returned",
            `Staged marketplace identity ${decoded.identity} does not match directory ${childName}`,
            manifestPath
          )
        );
      }
      if (new Set(decoded.plugins).size !== decoded.plugins.length) {
        return yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "command-returned",
            `Staged marketplace ${decoded.identity} contains duplicate plugin names`,
            manifestPath
          )
        );
      }
      records.push(
        Object.freeze({
          identity: decoded.identity,
          source:
            decoded.source === null
              ? null
              : decoded.source.kind === "git"
                ? Object.freeze({
                    kind: "git" as const,
                    repositoryUrl: decoded.source.repositoryUrl,
                    revision: decoded.source.revision,
                  })
                : Object.freeze({
                    kind: "local" as const,
                    root: decoded.source.root,
                  }),
          plugins: Object.freeze([...decoded.plugins]),
          installedRoot: entryRoot,
        })
      );
    }
    return Object.freeze(records);
  });
}

function normalizePlugin(
  kernel: EffectPlatformNodeProviderKernel,
  pluginLedgerByName: ReadonlyMap<string, PluginLedgerEntry>,
  entry: AntigravityPluginList[number]
): Effect.Effect<NativeProviderPluginObservation, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    if (
      !Value.Check(ObservedPluginNameSchema, entry.name) ||
      entry.name === "." ||
      entry.name === ".."
    ) {
      return yield* Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "command-returned",
          "Antigravity plugin name is not canonical"
        )
      );
    }

    const isCanonicalLowercaseName = Value.Check(CanonicalPluginNameSchema, entry.name);
    const source = entry.source ?? null;
    let marketplaceIdentity: string;
    if (source === "claude-code" || source === "gemini-cli") {
      marketplaceIdentity = `imported-${source}`;
    } else if (source === "antigravity") {
      if (!isCanonicalLowercaseName) {
        marketplaceIdentity = "antigravity-marketplace";
      } else {
        const ledgerEntry = pluginLedgerByName.get(entry.name);
        if (ledgerEntry === undefined) {
          marketplaceIdentity = "antigravity-marketplace";
        } else {
          const liveTreeSha256 = yield* readLedgerKnownPluginTreeSha256(
            kernel,
            "inventory",
            entry.path ?? null,
            "command-returned"
          );
          marketplaceIdentity = isLedgerAcceptedDigest(ledgerEntry, liveTreeSha256)
            ? ledgerEntry.marketplaceIdentity
            : "antigravity-marketplace";
        }
      }
    } else if (source === null || source === "") {
      marketplaceIdentity = "unmanaged-local";
    } else {
      return yield* Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "command-returned",
          "Antigravity plugin source kind is unsupported"
        )
      );
    }

    const rawVersion = entry.version ?? null;
    const version =
      rawVersion !== null && Value.Check(PluginVersionSchema, rawVersion) ? rawVersion : null;

    const selector = `${entry.name}@${marketplaceIdentity}`;
    return Object.freeze({
      selector,
      marketplaceIdentity,
      name: entry.name,
      installed: true,
      enabled: entry.enabled ?? null,
      version,
      root: entry.path ?? null,
    });
  });
}

function readLivePluginListPreflight(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation
): Effect.Effect<AntigravityPluginList, NativeAgentProviderFailure> {
  return kernel.run(operation, ["plugin", "list", "--json"]).pipe(
    Effect.flatMap((output) =>
      decodeProviderJson("antigravity", operation, AntigravityPluginListSchema, output.stdout)
    ),
    Effect.mapError((error) => ({ ...error, commandPhase: "not-started" as const }))
  );
}

function readLivePluginNamesBestEffort(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation
): Effect.Effect<ReadonlySet<string> | null, never> {
  return kernel.run(operation, ["plugin", "list", "--json"]).pipe(
    Effect.flatMap((output) =>
      decodeProviderJson("antigravity", operation, AntigravityPluginListSchema, output.stdout)
    ),
    Effect.map((list): ReadonlySet<string> => new Set(list.map((entry) => entry.name))),
    Effect.orElseSucceed(() => null)
  );
}

function readInstalledPluginDirectoryNames(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation
): Effect.Effect<readonly string[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const pluginsDir = kernel.paths.join(kernel.geminiRoot, "config", "plugins");
    const exists = yield* kernel.fs
      .exists(pluginsDir)
      .pipe(mapFs(operation, pluginsDir, "not-started"));
    if (!exists) return Object.freeze([]);
    const verifiedDir = yield* kernel
      .requireLocalDirectory(operation, pluginsDir)
      .pipe(Effect.mapError((error) => ({ ...error, commandPhase: "not-started" as const })));
    if (!isContained(kernel.paths, kernel.home, verifiedDir)) {
      return yield* Effect.fail(
        providerFailure(
          operation,
          "Aliased",
          "not-started",
          "Antigravity plugins directory escaped the explicit provider home",
          verifiedDir
        )
      );
    }
    const names = yield* kernel.fs
      .readDirectory(verifiedDir)
      .pipe(mapFs(operation, verifiedDir, "not-started"));
    return Object.freeze(names.filter((name) => !name.startsWith(".")));
  });
}

function verifyInstallSlotOwnership(
  kernel: EffectPlatformNodeProviderKernel,
  parsed: Readonly<{ name: string; marketplaceIdentity: string }>
): Effect.Effect<
  Readonly<{
    existingLedger: readonly PluginLedgerEntry[];
    previousOwnedTreeSha256: string | null;
  }>,
  NativeAgentProviderFailure
> {
  return Effect.gen(function* () {
    const liveList = yield* readLivePluginListPreflight(kernel, "plugin-install");
    const existingLedger = yield* readPluginLedger(kernel, "plugin-install", "not-started");
    const ledgerEntry = existingLedger.find((entry) => entry.name === parsed.name);

    const targetLower = parsed.name.toLowerCase();
    const listMatches = liveList.filter((entry) => entry.name.toLowerCase() === targetLower);
    let previousOwnedTreeSha256: string | null = null;

    for (const match of listMatches) {
      if (
        match.name !== parsed.name ||
        (match.source ?? null) !== "antigravity" ||
        ledgerEntry === undefined ||
        ledgerEntry.marketplaceIdentity !== parsed.marketplaceIdentity
      ) {
        return yield* Effect.fail(
          providerFailure(
            "plugin-install",
            "InvalidInput",
            "not-started",
            "Refusing to overwrite unmanaged Antigravity plugin",
            match.path ?? undefined
          )
        );
      }
      const liveTreeSha256 = yield* readLedgerKnownPluginTreeSha256(
        kernel,
        "plugin-install",
        match.path ?? null,
        "not-started"
      );
      if (!isLedgerAcceptedDigest(ledgerEntry, liveTreeSha256)) {
        return yield* Effect.fail(
          providerFailure(
            "plugin-install",
            "InvalidInput",
            "not-started",
            "Refusing to overwrite unmanaged Antigravity plugin",
            match.path ?? undefined
          )
        );
      }
      previousOwnedTreeSha256 = liveTreeSha256;
    }

    if (listMatches.length === 0) {
      const dirNames = yield* readInstalledPluginDirectoryNames(kernel, "plugin-install");
      const collidingDirs = dirNames.filter((name) => name.toLowerCase() === targetLower);
      for (const dirName of collidingDirs) {
        const dirPath = kernel.paths.join(kernel.geminiRoot, "config", "plugins", dirName);
        if (
          dirName !== parsed.name ||
          ledgerEntry === undefined ||
          ledgerEntry.marketplaceIdentity !== parsed.marketplaceIdentity
        ) {
          return yield* Effect.fail(
            providerFailure(
              "plugin-install",
              "InvalidInput",
              "not-started",
              "Refusing to overwrite unmanaged Antigravity plugin",
              dirPath
            )
          );
        }
        const dirTreeSha256 = yield* readLedgerKnownPluginTreeSha256(
          kernel,
          "plugin-install",
          dirPath,
          "not-started"
        );
        if (!isLedgerAcceptedDigest(ledgerEntry, dirTreeSha256)) {
          return yield* Effect.fail(
            providerFailure(
              "plugin-install",
              "InvalidInput",
              "not-started",
              "Refusing to overwrite unmanaged Antigravity plugin",
              dirPath
            )
          );
        }
        previousOwnedTreeSha256 = dirTreeSha256;
      }
    }

    return Object.freeze({ existingLedger, previousOwnedTreeSha256 });
  });
}

function verifyRemoveSlotOwnership(
  kernel: EffectPlatformNodeProviderKernel,
  parsed: Readonly<{ name: string; marketplaceIdentity: string }>
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const liveList = yield* readLivePluginListPreflight(kernel, "plugin-remove");
    const existingLedger = yield* readPluginLedger(kernel, "plugin-remove", "not-started");
    const ledgerEntry = existingLedger.find((entry) => entry.name === parsed.name);

    const targetLower = parsed.name.toLowerCase();
    const listMatches = liveList.filter((entry) => entry.name.toLowerCase() === targetLower);

    for (const match of listMatches) {
      if (
        match.name !== parsed.name ||
        (match.source ?? null) !== "antigravity" ||
        ledgerEntry === undefined ||
        ledgerEntry.marketplaceIdentity !== parsed.marketplaceIdentity
      ) {
        return yield* Effect.fail(
          providerFailure(
            "plugin-remove",
            "InvalidInput",
            "not-started",
            "Refusing to uninstall unmanaged Antigravity plugin",
            match.path ?? undefined
          )
        );
      }
      const liveTreeSha256 = yield* readLedgerKnownPluginTreeSha256(
        kernel,
        "plugin-remove",
        match.path ?? null,
        "not-started"
      );
      if (!isLedgerAcceptedDigest(ledgerEntry, liveTreeSha256)) {
        return yield* Effect.fail(
          providerFailure(
            "plugin-remove",
            "InvalidInput",
            "not-started",
            "Refusing to uninstall unmanaged Antigravity plugin",
            match.path ?? undefined
          )
        );
      }
    }

    if (listMatches.length === 0) {
      const dirNames = yield* readInstalledPluginDirectoryNames(kernel, "plugin-remove");
      const collidingDirs = dirNames.filter((name) => name.toLowerCase() === targetLower);
      for (const dirName of collidingDirs) {
        const dirPath = kernel.paths.join(kernel.geminiRoot, "config", "plugins", dirName);
        if (
          dirName !== parsed.name ||
          ledgerEntry === undefined ||
          ledgerEntry.marketplaceIdentity !== parsed.marketplaceIdentity
        ) {
          return yield* Effect.fail(
            providerFailure(
              "plugin-remove",
              "InvalidInput",
              "not-started",
              "Refusing to uninstall unmanaged Antigravity plugin",
              dirPath
            )
          );
        }
        const dirTreeSha256 = yield* readLedgerKnownPluginTreeSha256(
          kernel,
          "plugin-remove",
          dirPath,
          "not-started"
        );
        if (!isLedgerAcceptedDigest(ledgerEntry, dirTreeSha256)) {
          return yield* Effect.fail(
            providerFailure(
              "plugin-remove",
              "InvalidInput",
              "not-started",
              "Refusing to uninstall unmanaged Antigravity plugin",
              dirPath
            )
          );
        }
      }
    }
  });
}

function stageAntigravityMarketplace(
  kernel: EffectPlatformNodeProviderKernel,
  gitCommand: string,
  source: NativeMarketplaceSource
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  if (source.kind === "local") {
    return kernel.requireLocalDirectory("marketplace-add", source.root).pipe(
      Effect.flatMap((localRoot) =>
        stageFromResolvedSourceRoot(kernel, {
          sourceRoot: localRoot,
          repositoryUrl: null,
          sourceObservation: Object.freeze({ kind: "local" as const, root: localRoot }),
        })
      )
    );
  }

  return requireGitMarketplaceSource(
    "antigravity",
    "marketplace-add",
    source.repositoryUrl,
    source.revision,
    source.sparsePaths
  ).pipe(
    Effect.flatMap((git) =>
      Effect.acquireUseRelease(
        kernel.fs.makeTempDirectory({ prefix: "habitat-antigravity-git-" }).pipe(
          mapFs("marketplace-add", undefined, "not-started"),
          Effect.flatMap((tempDir) =>
            kernel.fs.realPath(tempDir).pipe(mapFs("marketplace-add", tempDir, "not-started"))
          )
        ),
        (tempDir) =>
          Effect.gen(function* () {
            const gitEnv = { GIT_TERMINAL_PROMPT: "0" };
            yield* kernel.runExternalCommand(
              "marketplace-add",
              gitCommand,
              ["init", "--quiet"],
              tempDir,
              gitEnv
            );
            yield* kernel
              .runExternalCommand(
                "marketplace-add",
                gitCommand,
                [
                  "fetch",
                  "--depth",
                  "1",
                  "--quiet",
                  git.repositoryUrl,
                  `refs/tags/${git.revision}`,
                ],
                tempDir,
                gitEnv
              )
              .pipe(
                Effect.catch(() =>
                  kernel.runExternalCommand(
                    "marketplace-add",
                    gitCommand,
                    ["fetch", "--depth", "1", "--quiet", git.repositoryUrl, git.revision],
                    tempDir,
                    gitEnv
                  )
                )
              );
            yield* kernel.runExternalCommand(
              "marketplace-add",
              gitCommand,
              ["checkout", "--detach", "--force", "--quiet", "FETCH_HEAD"],
              tempDir,
              gitEnv
            );
            return yield* stageFromResolvedSourceRoot(kernel, {
              sourceRoot: tempDir,
              repositoryUrl: git.repositoryUrl,
              sourceObservation: Object.freeze({
                kind: "git" as const,
                repositoryUrl: git.repositoryUrl,
                revision: git.revision,
              }),
            });
          }),
        (tempDir) => kernel.fs.remove(tempDir, { recursive: true, force: true }).pipe(Effect.ignore)
      )
    )
  );
}

function stageFromResolvedSourceRoot(
  kernel: EffectPlatformNodeProviderKernel,
  input: Readonly<{
    sourceRoot: string;
    repositoryUrl: string | null;
    sourceObservation: NativeProviderMarketplaceSourceObservation;
  }>
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const catalog = yield* readSourceMarketplaceCatalog(kernel, input.sourceRoot);
    const marketplacesParent = kernel.paths.join(kernel.geminiRoot, "config", "marketplaces");
    yield* kernel.fs
      .makeDirectory(marketplacesParent, { recursive: true })
      .pipe(mapFs("marketplace-add", marketplacesParent, "not-started"));
    const verifiedMarketplacesParent = yield* kernel.requireLocalDirectory(
      "marketplace-add",
      marketplacesParent
    );
    if (!isContained(kernel.paths, kernel.home, verifiedMarketplacesParent)) {
      return yield* Effect.fail(
        providerFailure(
          "marketplace-add",
          "Aliased",
          "not-started",
          "Antigravity marketplaces directory escaped the explicit provider home",
          verifiedMarketplacesParent
        )
      );
    }

    const stagingName = `.staging-${catalog.identity}-${process.pid}-${Date.now()}-${Math.random()
      .toString(16)
      .slice(2, 10)}`;
    const stagingDir = kernel.paths.join(verifiedMarketplacesParent, stagingName);
    const targetDir = kernel.paths.join(verifiedMarketplacesParent, catalog.identity);

    return yield* Effect.acquireUseRelease(
      kernel.fs
        .makeDirectory(stagingDir, { recursive: true })
        .pipe(mapFs("marketplace-add", stagingDir, "not-started"), Effect.as(stagingDir)),
      () =>
        Effect.gen(function* () {
          const pluginNames: string[] = [];
          for (const declared of catalog.plugins) {
            const pluginSourceCandidate = kernel.paths.join(
              input.sourceRoot,
              ...declared.relativeSourcePath.split("/")
            );
            if (!isContained(kernel.paths, input.sourceRoot, pluginSourceCandidate)) {
              return yield* Effect.fail(
                providerFailure(
                  "marketplace-add",
                  "Aliased",
                  "not-started",
                  `Marketplace plugin ${declared.name} source escaped the marketplace root`,
                  pluginSourceCandidate
                )
              );
            }
            const pluginSourceRoot = yield* kernel.requireLocalDirectory(
              "marketplace-add",
              pluginSourceCandidate
            );
            const entries = yield* readPluginSourceTreeEntries(kernel, pluginSourceRoot);
            const projected = projectAntigravityPluginBundle({
              entries,
              repositoryUrl: input.repositoryUrl,
            });
            if (!projected.ok) {
              return yield* Effect.fail(
                providerFailure(
                  "marketplace-add",
                  "ProtocolFailed",
                  "not-started",
                  `Antigravity bundle projection failed for ${declared.name}: ${projected.detail}`,
                  pluginSourceRoot
                )
              );
            }
            if (projected.pluginName !== declared.name) {
              return yield* Effect.fail(
                providerFailure(
                  "marketplace-add",
                  "ProtocolFailed",
                  "not-started",
                  `Projected plugin manifest name ${projected.pluginName} does not match marketplace entry ${declared.name}`,
                  pluginSourceRoot
                )
              );
            }

            const stagedPluginDir = kernel.paths.join(stagingDir, "plugins", declared.name);
            yield* writeProjectedBundle(kernel, stagedPluginDir, projected.entries);
            yield* kernel.run("marketplace-add", [
              "plugin",
              "validate",
              stagedPluginDir,
              "--strict",
              "--json",
            ]);
            pluginNames.push(declared.name);
          }

          const marketplaceRecord = {
            identity: catalog.identity,
            source: input.sourceObservation,
            plugins: pluginNames,
          };
          const marketplaceJsonPath = kernel.paths.join(stagingDir, "marketplace.json");
          yield* kernel.fs
            .writeFile(
              marketplaceJsonPath,
              utf8Encoder.encode(`${JSON.stringify(marketplaceRecord, null, 2)}\n`)
            )
            .pipe(mapFs("marketplace-add", marketplaceJsonPath, "command-returned"));
          yield* kernel.fs
            .chmod(marketplaceJsonPath, 0o644)
            .pipe(mapFs("marketplace-add", marketplaceJsonPath, "command-returned"));

          const existing = yield* kernel.fs
            .exists(targetDir)
            .pipe(mapFs("marketplace-add", targetDir, "command-returned"));
          if (existing) {
            const verifiedExisting = yield* kernel.requireLocalDirectory(
              "marketplace-add",
              targetDir
            );
            yield* kernel.fs
              .remove(verifiedExisting, { recursive: true })
              .pipe(mapFs("marketplace-add", verifiedExisting, "command-returned"));
          }
          yield* kernel.fs
            .rename(stagingDir, targetDir)
            .pipe(mapFs("marketplace-add", targetDir, "command-returned"));

          return Object.freeze({
            provider: "antigravity",
            operation: "marketplace-add",
            commandPhase: "command-returned",
          }) satisfies NativeProviderMutationResult;
        }),
      (dir) => kernel.fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore)
    );
  });
}

function readSourceMarketplaceCatalog(
  kernel: EffectPlatformNodeProviderKernel,
  sourceRoot: string
): Effect.Effect<
  Readonly<{ identity: string; plugins: readonly DeclaredSourcePlugin[] }>,
  NativeAgentProviderFailure
> {
  return Effect.gen(function* () {
    const claudePath = kernel.paths.join(sourceRoot, ".claude-plugin", "marketplace.json");
    const codexPath = kernel.paths.join(sourceRoot, ".agents", "plugins", "marketplace.json");

    const hasClaude = yield* kernel.fs
      .exists(claudePath)
      .pipe(mapFs("marketplace-add", claudePath, "not-started"));
    const hasCodex = yield* kernel.fs
      .exists(codexPath)
      .pipe(mapFs("marketplace-add", codexPath, "not-started"));

    if (!hasClaude && !hasCodex) {
      return yield* Effect.fail(
        providerFailure(
          "marketplace-add",
          "Missing",
          "not-started",
          "Marketplace source does not contain .claude-plugin/marketplace.json or .agents/plugins/marketplace.json",
          sourceRoot
        )
      );
    }

    const claudeCatalog = hasClaude
      ? yield* readBoundedRegularUtf8File(
          kernel,
          "marketplace-add",
          sourceRoot,
          claudePath,
          MAX_MARKETPLACE_MANIFEST_BYTES,
          "not-started"
        ).pipe(
          Effect.flatMap((text) =>
            decodeJsonWithPhase(
              "marketplace-add",
              ClaudeSourceMarketplaceSchema,
              text,
              "not-started"
            )
          )
        )
      : null;

    const codexCatalog = hasCodex
      ? yield* readBoundedRegularUtf8File(
          kernel,
          "marketplace-add",
          sourceRoot,
          codexPath,
          MAX_MARKETPLACE_MANIFEST_BYTES,
          "not-started"
        ).pipe(
          Effect.flatMap((text) =>
            decodeJsonWithPhase(
              "marketplace-add",
              CodexSourceMarketplaceSchema,
              text,
              "not-started"
            )
          )
        )
      : null;

    if (
      claudeCatalog !== null &&
      codexCatalog !== null &&
      claudeCatalog.name !== codexCatalog.name
    ) {
      return yield* Effect.fail(
        providerFailure(
          "marketplace-add",
          "ProtocolFailed",
          "not-started",
          "Claude and Codex marketplace manifests disagree on marketplace identity",
          sourceRoot
        )
      );
    }

    const identity = claudeCatalog?.name ?? codexCatalog?.name;
    if (identity === undefined) {
      return yield* Effect.fail(
        providerFailure(
          "marketplace-add",
          "ProtocolFailed",
          "not-started",
          "Marketplace manifest omitted its identity",
          sourceRoot
        )
      );
    }

    const claudePlugins =
      claudeCatalog === null
        ? null
        : yield* normalizeDeclaredSourcePlugins(
            claudeCatalog.plugins.map((entry) => ({ name: entry.name, rawPath: entry.source })),
            claudePath
          );
    const codexPlugins =
      codexCatalog === null
        ? null
        : yield* normalizeDeclaredSourcePlugins(
            codexCatalog.plugins.map((entry) => ({
              name: entry.name,
              rawPath: entry.source.path,
            })),
            codexPath
          );

    if (claudePlugins !== null && codexPlugins !== null) {
      if (
        claudePlugins.length !== codexPlugins.length ||
        claudePlugins.some((plugin, index) => {
          const other = codexPlugins[index];
          return (
            other === undefined ||
            plugin.name !== other.name ||
            plugin.relativeSourcePath !== other.relativeSourcePath
          );
        })
      ) {
        return yield* Effect.fail(
          providerFailure(
            "marketplace-add",
            "ProtocolFailed",
            "not-started",
            "Claude and Codex marketplace manifests declare different plugin sets",
            sourceRoot
          )
        );
      }
    }

    const plugins = claudePlugins ?? codexPlugins ?? [];
    return Object.freeze({ identity, plugins });
  });
}

function normalizeDeclaredSourcePlugins(
  entries: readonly Readonly<{ name: string; rawPath: string }>[],
  manifestPath: string
): Effect.Effect<readonly DeclaredSourcePlugin[], NativeAgentProviderFailure> {
  const seen = new Set<string>();
  const normalized: DeclaredSourcePlugin[] = [];
  for (const entry of entries) {
    if (seen.has(entry.name)) {
      return Effect.fail(
        providerFailure(
          "marketplace-add",
          "ProtocolFailed",
          "not-started",
          `Marketplace manifest contains duplicate plugin ${entry.name}`,
          manifestPath
        )
      );
    }
    seen.add(entry.name);
    const trimmed = entry.rawPath.startsWith("./") ? entry.rawPath.slice(2) : entry.rawPath;
    if (!isCanonicalRelativePath(trimmed)) {
      return Effect.fail(
        providerFailure(
          "marketplace-add",
          "InvalidInput",
          "not-started",
          `Marketplace plugin ${entry.name} source path is not canonical`,
          manifestPath
        )
      );
    }
    normalized.push(Object.freeze({ name: entry.name, relativeSourcePath: trimmed }));
  }
  return Effect.succeed(
    Object.freeze([...normalized].sort((left, right) => compareText(left.name, right.name)))
  );
}

function readPluginSourceTreeEntries(
  kernel: EffectPlatformNodeProviderKernel,
  pluginSourceRoot: string
): Effect.Effect<readonly AntigravityBundleInputEntry[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const entries: AntigravityBundleInputEntry[] = [];
    const visit = (
      currentDir: string,
      prefix: string
    ): Effect.Effect<void, NativeAgentProviderFailure> =>
      Effect.gen(function* () {
        const names = yield* kernel.fs
          .readDirectory(currentDir)
          .pipe(mapFs("marketplace-add", currentDir, "not-started"));
        for (const name of [...names].sort(compareText)) {
          const candidate = kernel.paths.join(currentDir, name);
          const resolved = yield* kernel.fs
            .realPath(candidate)
            .pipe(mapFs("marketplace-add", candidate, "not-started"));
          if (resolved !== candidate) {
            return yield* Effect.fail(
              providerFailure(
                "marketplace-add",
                "Aliased",
                "not-started",
                "Plugin source entry is aliased",
                candidate
              )
            );
          }
          const stat = yield* kernel.fs
            .stat(candidate)
            .pipe(mapFs("marketplace-add", candidate, "not-started"));
          const relativePath = prefix === "" ? name : `${prefix}/${name}`;
          if (stat.type === "Directory") {
            yield* visit(candidate, relativePath);
            continue;
          }
          if (stat.type !== "File") {
            return yield* Effect.fail(
              providerFailure(
                "marketplace-add",
                "UnsupportedEntry",
                "not-started",
                "Plugin source entry must be a regular file or directory",
                candidate
              )
            );
          }
          if (entries.length >= MAX_NATIVE_PROVIDER_PLUGIN_FILES) {
            return yield* Effect.fail(
              providerFailure(
                "marketplace-add",
                "LimitExceeded",
                "not-started",
                "Plugin source file count exceeds the provider bound",
                pluginSourceRoot
              )
            );
          }
          const size = Number(stat.size);
          if (
            !Number.isSafeInteger(size) ||
            size < 0 ||
            size > MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES
          ) {
            return yield* Effect.fail(
              providerFailure(
                "marketplace-add",
                "LimitExceeded",
                "not-started",
                "Plugin source file exceeds the provider byte bound",
                candidate
              )
            );
          }
          const bytes = yield* kernel.fs
            .readFile(candidate)
            .pipe(mapFs("marketplace-add", candidate, "not-started"));
          const mode: 0o644 | 0o755 = (Number(stat.mode) & 0o111) !== 0 ? 0o755 : 0o644;
          entries.push(Object.freeze({ path: relativePath, mode, bytes }));
        }
      });

    yield* visit(pluginSourceRoot, "");
    return Object.freeze(entries);
  });
}

function writeProjectedBundle(
  kernel: EffectPlatformNodeProviderKernel,
  stagedPluginDir: string,
  entries: readonly Readonly<{ path: string; mode: 0o644 | 0o755; bytes: Uint8Array }>[]
): Effect.Effect<void, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    yield* kernel.fs
      .makeDirectory(stagedPluginDir, { recursive: true })
      .pipe(mapFs("marketplace-add", stagedPluginDir, "not-started"));
    for (const entry of entries) {
      const targetPath = kernel.paths.join(stagedPluginDir, ...entry.path.split("/"));
      if (!isContained(kernel.paths, stagedPluginDir, targetPath)) {
        return yield* Effect.fail(
          providerFailure(
            "marketplace-add",
            "Aliased",
            "not-started",
            "Projected bundle entry escaped the staged plugin directory",
            targetPath
          )
        );
      }
      const parentDir = kernel.paths.dirname(targetPath);
      yield* kernel.fs
        .makeDirectory(parentDir, { recursive: true })
        .pipe(mapFs("marketplace-add", parentDir, "not-started"));
      yield* kernel.fs
        .writeFile(targetPath, entry.bytes)
        .pipe(mapFs("marketplace-add", targetPath, "not-started"));
      yield* kernel.fs
        .chmod(targetPath, entry.mode)
        .pipe(mapFs("marketplace-add", targetPath, "not-started"));
    }
  });
}

function removeStagedMarketplace(
  kernel: EffectPlatformNodeProviderKernel,
  identity: string
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const targetDir = kernel.paths.join(kernel.geminiRoot, "config", "marketplaces", identity);
    if (!isContained(kernel.paths, kernel.home, targetDir)) {
      return yield* Effect.fail(
        providerFailure(
          "marketplace-remove",
          "Aliased",
          "not-started",
          "Marketplace directory escaped the explicit provider home",
          targetDir
        )
      );
    }
    const verifiedTarget = yield* kernel.requireLocalDirectory("marketplace-remove", targetDir);
    yield* kernel.fs
      .remove(verifiedTarget, { recursive: true })
      .pipe(mapFs("marketplace-remove", verifiedTarget, "not-started"));
    return Object.freeze({
      provider: "antigravity",
      operation: "marketplace-remove",
      commandPhase: "command-returned",
    }) satisfies NativeProviderMutationResult;
  });
}

function installStagedPlugin(
  kernel: EffectPlatformNodeProviderKernel,
  selector: string
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const parsed = splitSelector(selector, "plugin-install");
    if (parsed === null) {
      return yield* Effect.fail(
        providerFailure(
          "plugin-install",
          "InvalidInput",
          "not-started",
          "Plugin selector is not canonical"
        )
      );
    }
    const stagedPluginDir = kernel.paths.join(
      kernel.geminiRoot,
      "config",
      "marketplaces",
      parsed.marketplaceIdentity,
      "plugins",
      parsed.name
    );
    if (!isContained(kernel.paths, kernel.home, stagedPluginDir)) {
      return yield* Effect.fail(
        providerFailure(
          "plugin-install",
          "Aliased",
          "not-started",
          "Staged plugin directory escaped the explicit provider home",
          stagedPluginDir
        )
      );
    }
    const verifiedPluginDir = yield* kernel.requireLocalDirectory(
      "plugin-install",
      stagedPluginDir
    );
    const { existingLedger, previousOwnedTreeSha256 } = yield* verifyInstallSlotOwnership(
      kernel,
      parsed
    );
    const stagedTreeSha256 = yield* computeDirectoryTreeSha256(
      kernel,
      "plugin-install",
      kernel.home,
      verifiedPluginDir,
      "not-started"
    );
    const pending = yield* recordPendingPluginInstall(kernel, existingLedger, {
      name: parsed.name,
      marketplaceIdentity: parsed.marketplaceIdentity,
      previousTreeSha256: previousOwnedTreeSha256,
      stagedTreeSha256,
    });
    const result = yield* kernel.mutation("plugin-install", [
      "plugin",
      "install",
      verifiedPluginDir,
    ]);
    if (pending.needsPostInstallSettle) {
      yield* settlePluginInstall(kernel, {
        name: parsed.name,
        marketplaceIdentity: parsed.marketplaceIdentity,
        stagedTreeSha256,
      });
    }
    return result;
  });
}

function removeInstalledPlugin(
  kernel: EffectPlatformNodeProviderKernel,
  selector: string
): Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const parsed = splitSelector(selector, "plugin-remove");
    if (parsed === null) {
      return yield* Effect.fail(
        providerFailure(
          "plugin-remove",
          "InvalidInput",
          "not-started",
          "Plugin selector is not canonical"
        )
      );
    }
    yield* verifyRemoveSlotOwnership(kernel, parsed);
    const result = yield* kernel
      .mutation("plugin-remove", ["plugin", "uninstall", parsed.name])
      .pipe(
        Effect.tapError((error) =>
          error.commandPhase === "command-returned"
            ? readLivePluginNamesBestEffort(kernel, "plugin-remove").pipe(
                Effect.flatMap((liveNames) =>
                  liveNames !== null && !liveNames.has(parsed.name)
                    ? deletePluginLedgerEntry(kernel, "plugin-remove", parsed.name).pipe(
                        Effect.ignore
                      )
                    : Effect.void
                )
              )
            : Effect.void
        )
      );
    yield* deletePluginLedgerEntry(kernel, "plugin-remove", parsed.name);
    return result;
  });
}

function readBoundedRegularBytes(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  containmentRoot: string,
  candidatePath: string,
  maxBytes: number,
  phase: NativeProviderCommandPhase
): Effect.Effect<Uint8Array, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    if (!isContained(kernel.paths, containmentRoot, candidatePath)) {
      return yield* Effect.fail(
        providerFailure(
          operation,
          "Aliased",
          phase,
          "File path escaped its containment root",
          candidatePath
        )
      );
    }
    const resolved = yield* kernel.fs
      .realPath(candidatePath)
      .pipe(mapFs(operation, candidatePath, phase));
    if (resolved !== candidatePath) {
      return yield* Effect.fail(
        providerFailure(operation, "Aliased", phase, "File path is aliased", candidatePath)
      );
    }
    const stat = yield* kernel.fs.stat(candidatePath).pipe(mapFs(operation, candidatePath, phase));
    if (stat.type !== "File") {
      return yield* Effect.fail(
        providerFailure(
          operation,
          "UnsupportedEntry",
          phase,
          "Expected a regular file",
          candidatePath
        )
      );
    }
    const size = Number(stat.size);
    if (!Number.isSafeInteger(size) || size < 0 || size > maxBytes) {
      return yield* Effect.fail(
        providerFailure(
          operation,
          "LimitExceeded",
          phase,
          "File exceeds bounded size",
          candidatePath
        )
      );
    }
    return yield* kernel.fs.readFile(candidatePath).pipe(mapFs(operation, candidatePath, phase));
  });
}

function readBoundedRegularUtf8File(
  kernel: EffectPlatformNodeProviderKernel,
  operation: NativeAgentProviderOperation,
  containmentRoot: string,
  candidatePath: string,
  maxBytes: number,
  phase: NativeProviderCommandPhase
): Effect.Effect<string, NativeAgentProviderFailure> {
  return readBoundedRegularBytes(
    kernel,
    operation,
    containmentRoot,
    candidatePath,
    maxBytes,
    phase
  ).pipe(
    Effect.flatMap((bytes) =>
      Effect.try({
        try: () => utf8Decoder.decode(bytes),
        catch: () =>
          providerFailure(
            operation,
            "ProtocolFailed",
            phase,
            "File is not valid UTF-8",
            candidatePath
          ),
      })
    )
  );
}

function decodeJsonWithPhase<const Schema extends TSchema>(
  operation: NativeAgentProviderOperation,
  schema: Schema,
  text: string,
  phase: NativeProviderCommandPhase
): Effect.Effect<Static<Schema>, NativeAgentProviderFailure> {
  return Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: (cause) =>
      providerFailure(
        operation,
        "InvalidJson",
        phase,
        cause instanceof Error ? cause.message : String(cause)
      ),
  }).pipe(
    Effect.filterOrFail(
      (value) => Value.Check(schema, value),
      () =>
        providerFailure(
          operation,
          "ProtocolFailed",
          phase,
          "JSON document did not match the expected schema"
        )
    )
  );
}

function requireUniqueInventory(
  marketplaces: readonly NativeProviderMarketplaceObservation[],
  plugins: readonly NativeProviderPluginObservation[],
  mcpServers: readonly NativeProviderMcpServerObservation[]
): Effect.Effect<void, NativeAgentProviderFailure> {
  return new Set(marketplaces.map((entry) => entry.identity)).size === marketplaces.length &&
    new Set(plugins.map((entry) => entry.selector)).size === plugins.length &&
    new Set(mcpServers.map((entry) => entry.name)).size === mcpServers.length
    ? Effect.void
    : Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "command-returned",
          "Antigravity native inventory contains duplicate identities"
        )
      );
}

function selectPluginRoot(
  plugins: readonly NativeProviderPluginObservation[],
  selector: string
): Effect.Effect<string, NativeAgentProviderFailure> {
  const matches = plugins.filter((entry) => entry.selector === selector && entry.installed);
  const selected = matches[0];
  if (matches.length !== 1 || selected === undefined) {
    return Effect.fail(
      providerFailure(
        "plugin-files-read",
        matches.length === 0 ? "Missing" : "ProtocolFailed",
        "command-returned",
        matches.length === 0
          ? "Antigravity installed plugin selector is absent"
          : "Antigravity installed plugin selector is ambiguous"
      )
    );
  }
  return selected.root === null
    ? Effect.fail(
        providerFailure(
          "plugin-files-read",
          "ProtocolFailed",
          "command-returned",
          "Antigravity installed plugin omitted its native package root"
        )
      )
    : Effect.succeed(selected.root);
}

function splitSelector(
  selector: string,
  _operation: NativeAgentProviderOperation
): Readonly<{ name: string; marketplaceIdentity: string }> | null {
  const separator = selector.lastIndexOf("@");
  if (separator <= 0 || separator === selector.length - 1) return null;
  return Object.freeze({
    name: selector.slice(0, separator),
    marketplaceIdentity: selector.slice(separator + 1),
  });
}

function requireVersion(stdout: string): Effect.Effect<string, NativeAgentProviderFailure> {
  const version = stdout.trim();
  return version.length > 0 && version.length <= 4_096
    ? Effect.succeed(version)
    : Effect.fail(
        providerFailure(
          "probe",
          "ProtocolFailed",
          "command-returned",
          "Antigravity version output is empty or oversized"
        )
      );
}

function mapFs(
  operation: NativeAgentProviderOperation,
  candidate: string | undefined,
  phase: NativeProviderCommandPhase
) {
  return <A, R>(effect: Effect.Effect<A, PlatformError.PlatformError, R>) =>
    effect.pipe(
      Effect.mapError((cause) =>
        providerFailure(
          operation,
          cause.reason._tag === "NotFound" ? "Missing" : "FilesystemFailed",
          phase,
          cause.message,
          candidate
        )
      )
    );
}

function providerFailure(
  operation: NativeAgentProviderFailure["operation"],
  reason: NativeAgentProviderFailure["reason"],
  commandPhase: NativeProviderCommandPhase,
  detail: string,
  candidate?: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider: "antigravity",
    operation,
    reason,
    commandPhase,
    ...(candidate === undefined ? {} : { path: candidate }),
    detail: detail.slice(0, 4_096),
  });
}

function isContained(
  paths: EffectPlatformNodeProviderKernel["paths"],
  root: string,
  candidate: string
): boolean {
  const relative = paths.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${paths.sep}`) &&
    !paths.isAbsolute(relative)
  );
}

function isCanonicalRelativePath(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 1_024 &&
    !value.startsWith("/") &&
    !value.endsWith("/") &&
    !value.includes("\\") &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function byIdentity(
  left: NativeProviderMarketplaceObservation,
  right: NativeProviderMarketplaceObservation
): number {
  return compareText(left.identity, right.identity);
}

function bySelector(
  left: NativeProviderPluginObservation,
  right: NativeProviderPluginObservation
): number {
  return compareText(left.selector, right.selector);
}

function byMcpName(
  left: NativeProviderMcpServerObservation,
  right: NativeProviderMcpServerObservation
): number {
  return compareText(left.name, right.name);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
