import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import type {
  CodexNativeAgentProviderSession,
  NativeAgentProviderFailure,
  NativeAgentProviderResource,
  NativeMarketplaceSource,
  NativeProviderCapabilities,
  NativeProviderInventory,
  NativeProviderMarketplaceObservation,
  NativeProviderMcpServerObservation,
  NativeProviderPluginFileObservation,
  NativeProviderPluginFiles,
  NativeProviderPluginObservation,
  NativeProviderSessionInput,
} from "@habitat-ai/resource-native-agent-provider";
import {
  MAX_NATIVE_PROVIDER_PLUGINS,
  NativeProviderInventorySchema,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect } from "effect";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import {
  acquireEffectPlatformNodeProvider,
  decodeProviderJson,
  type EffectPlatformNodeProviderKernel,
  type EffectPlatformNodeRequirements,
  type NormalizedInventoryOptions,
  requireGitMarketplaceSource,
  requireInventoryOptions,
  requireMarketplaceIdentityInput,
  requireMarketplaceSource,
  requirePluginFilesReadInput,
  requirePluginSelectorInput,
  shouldObserveProviderMcpConfig,
} from "#native-agent-provider-effect-platform-node";

import { addCodexMcpServer, decodeCodexMcpServers, removeCodexMcpServer } from "./mcp";

const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);
const CodexMarketplaceSourceSchema = Type.Union([
  Type.Object(
    {
      sourceType: Type.Union([Type.Literal("git"), Type.Literal("local")]),
      source: Type.String(),
    },
    { additionalProperties: true }
  ),
  Type.Null(),
]);
const CodexMarketplaceListSchema = Type.Object(
  {
    marketplaces: Type.Array(
      Type.Object(
        {
          name: Type.String(),
          root: Type.String(),
          marketplaceSource: Type.Optional(CodexMarketplaceSourceSchema),
        },
        { additionalProperties: true }
      ),
      { maxItems: 1_024 }
    ),
  },
  { additionalProperties: true }
);

const CodexPluginListSchema = Type.Object(
  {
    installed: Type.Array(
      Type.Object(
        {
          pluginId: Type.String(),
          name: Type.String(),
          marketplaceName: Type.String(),
          version: Type.Optional(NullableStringSchema),
          installed: Type.Boolean(),
          enabled: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
        },
        { additionalProperties: true }
      ),
      { maxItems: 4_096 }
    ),
  },
  { additionalProperties: true }
);

type CodexMarketplaceList = Static<typeof CodexMarketplaceListSchema>;
type CodexPluginList = Static<typeof CodexPluginListSchema>;

const CODEX_CAPABILITIES = [
  "marketplace-list",
  "marketplace-add",
  "marketplace-remove",
  "plugin-list",
  "plugin-install",
  "plugin-remove",
  "mcp-list",
  "mcp-add",
  "mcp-remove",
] satisfies Extract<NativeProviderCapabilities, { provider: "codex" }>["capabilities"];

/** Overrides the ordinary Codex command only for focused provider tests. */
export interface CodexEffectPlatformNodeProviderOptions {
  readonly command?: string;
}

/**
 * Constructs the platform-requiring Codex provider without choosing a runtime.
 */
export function makeCodexEffectPlatformNodeProvider(
  options: CodexEffectPlatformNodeProviderOptions = {}
): NativeAgentProviderResource<CodexNativeAgentProviderSession, EffectPlatformNodeRequirements> {
  const command = options.command ?? "codex";
  return Object.freeze({
    acquire: (input: NativeProviderSessionInput) =>
      acquireEffectPlatformNodeProvider("codex", command, input).pipe(
        Effect.map((kernel): CodexNativeAgentProviderSession => {
          const probe: CodexNativeAgentProviderSession["probe"] = () =>
            kernel.serialized(
              "probe",
              Effect.gen(function* () {
                const version = yield* kernel.run("probe", ["--version"]);
                return Object.freeze({
                  provider: "codex",
                  home: kernel.home,
                  version: yield* requireVersion(version.stdout),
                  capabilities: [...CODEX_CAPABILITIES],
                }) satisfies NativeProviderCapabilities;
              })
            );

          const inventory: CodexNativeAgentProviderSession["inventory"] = (inventoryOptions) =>
            kernel.serialized(
              "inventory",
              requireInventoryOptions("codex", inventoryOptions).pipe(
                Effect.flatMap((normalized) => codexInventory(kernel, normalized))
              )
            );

          return Object.freeze({
            provider: "codex",
            home: kernel.home,
            probe,
            inventory,
            readPluginFiles: (request) =>
              kernel.serialized(
                "plugin-files-read",
                requirePluginFilesReadInput("codex", "plugin-files-read", request).pipe(
                  Effect.flatMap((validated) =>
                    codexInstalledPlugins(kernel).pipe(
                      Effect.flatMap((plugins) =>
                        selectPluginRoot(kernel, plugins, validated.selector).pipe(
                          Effect.flatMap((root) =>
                            Effect.forEach(
                              validated.files,
                              (file) =>
                                kernel.readPluginEntry("plugin-files-read", root, file).pipe(
                                  Effect.catchIf(
                                    (error) =>
                                      error.reason === "Missing" ||
                                      error.reason === "LimitExceeded",
                                    (error) => {
                                      const missing: NativeProviderPluginFileObservation =
                                        Object.freeze({
                                          kind: error.reason === "Missing" ? "Missing" : "TooLarge",
                                          relativePath: file.relativePath,
                                        });
                                      return Effect.succeed(missing);
                                    }
                                  )
                                ),
                              { concurrency: 1 }
                            ).pipe(
                              Effect.map((files) => {
                                const observed: NativeProviderPluginFiles = Object.freeze({
                                  selector: validated.selector,
                                  files: Object.freeze(files),
                                });
                                return observed;
                              })
                            )
                          )
                        )
                      )
                    )
                  )
                )
              ),
            addMarketplace: (source) =>
              kernel.serialized(
                "marketplace-add",
                requireMarketplaceSource("codex", "marketplace-add", source).pipe(
                  Effect.flatMap((validated) => codexMarketplaceAddArgs(kernel, validated)),
                  Effect.flatMap((args) => kernel.mutation("marketplace-add", args))
                )
              ),
            removeMarketplace: (request) =>
              kernel.serialized(
                "marketplace-remove",
                requireMarketplaceIdentityInput("codex", "marketplace-remove", request).pipe(
                  Effect.flatMap((identity) =>
                    kernel.mutation("marketplace-remove", [
                      "plugin",
                      "marketplace",
                      "remove",
                      identity,
                      "--json",
                    ])
                  )
                )
              ),
            installPlugin: (request) =>
              kernel.serialized(
                "plugin-install",
                requirePluginSelectorInput("codex", "plugin-install", request).pipe(
                  Effect.flatMap((selector) =>
                    kernel.mutation("plugin-install", ["plugin", "add", selector, "--json"])
                  )
                )
              ),
            removePlugin: (request) =>
              kernel.serialized(
                "plugin-remove",
                requirePluginSelectorInput("codex", "plugin-remove", request).pipe(
                  Effect.flatMap((selector) =>
                    CODEX_PLUGIN_NAME.test(selector.slice(0, selector.indexOf("@")))
                      ? kernel.mutation("plugin-remove", ["plugin", "remove", selector, "--json"])
                      : Effect.fail(
                          providerFailure(
                            "plugin-remove",
                            "InvalidInput",
                            "Codex plugin name is invalid",
                            "not-started"
                          )
                        )
                  )
                )
              ),
            addMcpServer: (request) => addCodexMcpServer(kernel, request),
            removeMcpServer: (request) => removeCodexMcpServer(kernel, request),
          });
        })
      ),
  });
}

/**
 * Constructs a ready Codex resource whose Node platform is supplied only while
 * acquiring a session.
 */
export function makeNodeCodexNativeAgentProviderResource(
  options: CodexEffectPlatformNodeProviderOptions = {}
): NativeAgentProviderResource<CodexNativeAgentProviderSession, never> {
  const provider = makeCodexEffectPlatformNodeProvider(options);
  return Object.freeze({
    acquire: (input) => provider.acquire(input).pipe(Effect.provide(NodeServices.layer)),
  });
}

function codexInstalledPlugins(
  kernel: EffectPlatformNodeProviderKernel
): Effect.Effect<readonly NativeProviderPluginObservation[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const marketplaceOutput = yield* kernel.run("inventory", [
      "plugin",
      "marketplace",
      "list",
      "--json",
    ]);
    const pluginOutput = yield* kernel.run("inventory", ["plugin", "list", "--json"]);
    const marketplaceRecord = yield* decodeProviderJson(
      "codex",
      "inventory",
      CodexMarketplaceListSchema,
      marketplaceOutput.stdout
    );
    const pluginRecord = yield* decodeProviderJson(
      "codex",
      "inventory",
      CodexPluginListSchema,
      pluginOutput.stdout
    );
    const marketplaces = yield* Effect.forEach(
      marketplaceRecord.marketplaces,
      normalizeMarketplace,
      { concurrency: 1 }
    );
    const plugins = yield* Effect.forEach(pluginRecord.installed, normalizePlugin, {
      concurrency: 1,
    });
    yield* requireUniqueInventory(marketplaces, plugins, []);
    return Object.freeze([...plugins].sort(bySelector));
  });
}

function codexInventory(
  kernel: EffectPlatformNodeProviderKernel,
  options: NormalizedInventoryOptions
): Effect.Effect<NativeProviderInventory, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const marketplaceOutput = yield* kernel.run("inventory", [
      "plugin",
      "marketplace",
      "list",
      "--json",
    ]);
    const pluginOutput = yield* kernel.run("inventory", ["plugin", "list", "--json"]);
    const managedMcpServers = yield* kernel.readManagedMcpLedger("inventory");
    const shouldObserveMcp = shouldObserveProviderMcpConfig(options, managedMcpServers);
    const pluginConfigMarketplace = options.observePluginConfigForMarketplace;
    const configToml =
      shouldObserveMcp || pluginConfigMarketplace !== undefined
        ? yield* kernel.readCodexConfigToml("inventory")
        : null;
    const mcpServers = shouldObserveMcp
      ? yield* decodeCodexMcpServers("inventory", "not-started", configToml)
      : Object.freeze([]);
    const pluginConfig =
      pluginConfigMarketplace === undefined
        ? undefined
        : yield* decodeCodexPluginConfig(pluginConfigMarketplace, configToml);
    const marketplaceRecord = yield* decodeProviderJson(
      "codex",
      "inventory",
      CodexMarketplaceListSchema,
      marketplaceOutput.stdout
    );
    const pluginRecord = yield* decodeProviderJson(
      "codex",
      "inventory",
      CodexPluginListSchema,
      pluginOutput.stdout
    );
    const marketplaces = yield* Effect.forEach(
      marketplaceRecord.marketplaces,
      normalizeMarketplace,
      { concurrency: 1 }
    );
    const plugins = yield* Effect.forEach(pluginRecord.installed, normalizePlugin, {
      concurrency: 1,
    });
    yield* requireUniqueInventory(marketplaces, plugins, mcpServers);
    const normalized = Object.freeze({
      provider: "codex",
      marketplaces: [...marketplaces].sort(byIdentity),
      plugins: [...plugins].sort(bySelector),
      ...(pluginConfig === undefined ? {} : { pluginConfig }),
      mcpServers: [...mcpServers].sort(byMcpName),
      managedMcpServers,
    });
    return Value.Check(NativeProviderInventorySchema, normalized)
      ? normalized
      : yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Codex native inventory contains non-canonical facts"
          )
        );
  });
}

// Codex allows ASCII letters, digits, hyphens, underscores, and dots between name segments.
const CODEX_PLUGIN_NAME = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
const CodexConfigTableSchema = Type.Record(Type.String(), Type.Unknown());
const CodexPluginConfigEntrySchema = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});

function decodeCodexPluginConfig(
  marketplaceIdentity: string,
  configToml: unknown
): Effect.Effect<NonNullable<NativeProviderInventory["pluginConfig"]>, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    if (configToml !== null && !Value.Check(CodexConfigTableSchema, configToml)) {
      return yield* Effect.fail(
        providerFailure("inventory", "ProtocolFailed", "Codex config.toml must be a TOML table")
      );
    }
    const plugins = configToml?.plugins;
    if (plugins !== undefined && !Value.Check(CodexConfigTableSchema, plugins)) {
      return yield* Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "Codex config.toml plugins must be a TOML table"
        )
      );
    }

    const selectors: string[] = [];
    for (const [selector, entry] of Object.entries(plugins ?? {})) {
      const delimiter = selector.indexOf("@");
      if (delimiter < 0 || selector.slice(delimiter + 1) !== marketplaceIdentity) continue;
      if (!CODEX_PLUGIN_NAME.test(selector.slice(0, delimiter))) {
        return yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Codex config.toml contains an unsupported plugin name in the requested marketplace"
          )
        );
      }
      if (!Value.Check(CodexPluginConfigEntrySchema, entry)) {
        return yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Codex config.toml contains an invalid plugin entry in the requested marketplace"
          )
        );
      }
      if (selectors.length === MAX_NATIVE_PROVIDER_PLUGINS) {
        return yield* Effect.fail(
          providerFailure(
            "inventory",
            "LimitExceeded",
            "Codex config.toml plugin selector count exceeds the resource limit"
          )
        );
      }
      selectors.push(selector);
    }
    return Object.freeze({ marketplaceIdentity, selectors: selectors.sort(compareText) });
  });
}

function normalizeMarketplace(
  entry: CodexMarketplaceList["marketplaces"][number]
): Effect.Effect<NativeProviderMarketplaceObservation, NativeAgentProviderFailure> {
  const nativeSource = entry.marketplaceSource;
  if (nativeSource === null || nativeSource === undefined) {
    return Effect.succeed(
      Object.freeze({ identity: entry.name, source: null, installedRoot: entry.root })
    );
  }
  const source =
    nativeSource.sourceType === "git" && nativeSource.source.startsWith("https://")
      ? Object.freeze({
          kind: "git" as const,
          repositoryUrl: nativeSource.source,
          revision: null,
        })
      : nativeSource.sourceType === "local" && path.isAbsolute(nativeSource.source)
        ? Object.freeze({ kind: "local" as const, root: nativeSource.source })
        : undefined;
  return source === undefined
    ? Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "Codex marketplace source is incomplete or non-canonical"
        )
      )
    : Effect.succeed(Object.freeze({ identity: entry.name, source, installedRoot: entry.root }));
}

function normalizePlugin(
  entry: CodexPluginList["installed"][number]
): Effect.Effect<NativeProviderPluginObservation, NativeAgentProviderFailure> {
  const expectedSelector = `${entry.name}@${entry.marketplaceName}`;
  return entry.pluginId === expectedSelector
    ? Effect.succeed(
        Object.freeze({
          selector: entry.pluginId,
          marketplaceIdentity: entry.marketplaceName,
          name: entry.name,
          installed: entry.installed,
          enabled: entry.enabled ?? null,
          version: entry.version ?? null,
          root: null,
        })
      )
    : Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "Codex plugin identity fields do not describe one selector"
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
          "Codex native inventory contains duplicate identities"
        )
      );
}

function selectPluginRoot(
  kernel: EffectPlatformNodeProviderKernel,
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
        matches.length === 0
          ? "Codex installed plugin selector is absent"
          : "Codex installed plugin selector is ambiguous"
      )
    );
  }
  if (selected.version === null) {
    return Effect.fail(
      providerFailure(
        "plugin-files-read",
        "ProtocolFailed",
        "Codex installed plugin omitted its version"
      )
    );
  }
  return Effect.succeed(
    kernel.homePath(
      "plugins",
      "cache",
      selected.marketplaceIdentity,
      selected.name,
      selected.version
    )
  );
}

function codexMarketplaceAddArgs(
  kernel: EffectPlatformNodeProviderKernel,
  source: NativeMarketplaceSource
): Effect.Effect<readonly string[], NativeAgentProviderFailure> {
  if (source.kind === "local") {
    return kernel
      .requireLocalDirectory("marketplace-add", source.root)
      .pipe(Effect.map((root) => Object.freeze(["plugin", "marketplace", "add", root, "--json"])));
  }
  return requireGitMarketplaceSource(
    "codex",
    "marketplace-add",
    source.repositoryUrl,
    source.revision,
    source.sparsePaths
  ).pipe(
    Effect.map((git) =>
      Object.freeze([
        "plugin",
        "marketplace",
        "add",
        git.repositoryUrl,
        "--ref",
        git.revision,
        ...git.sparsePaths.flatMap((path) => ["--sparse", path]),
        "--json",
      ])
    )
  );
}

function requireVersion(stdout: string): Effect.Effect<string, NativeAgentProviderFailure> {
  const version = stdout.trim();
  return version.length > 0 && version.length <= 4_096
    ? Effect.succeed(version)
    : Effect.fail(
        providerFailure("probe", "ProtocolFailed", "Codex version output is empty or oversized")
      );
}

function providerFailure(
  operation: NativeAgentProviderFailure["operation"],
  reason: NativeAgentProviderFailure["reason"],
  detail: string,
  commandPhase: NativeAgentProviderFailure["commandPhase"] = "command-returned"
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
