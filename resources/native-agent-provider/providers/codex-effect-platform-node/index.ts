import { homedir, hostname } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { NodeServices } from "@effect/platform-node";
import type {
  CodexNativeAgentProviderResource,
  CodexNativeAgentProviderSession,
  NativeAgentProviderFailure,
  NativeLocalPluginInput,
  NativeLocalPluginRegistration,
  NativeMarketplaceSource,
  NativeProviderCapabilities,
  NativeProviderInventory,
  NativeProviderMarketplaceObservation,
  NativeProviderMcpServerObservation,
  NativeProviderPluginObservation,
  NativeProviderSessionInput,
} from "@habitat-ai/resource-native-agent-provider";
import {
  MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES,
  MAX_NATIVE_PROVIDER_MARKETPLACES,
  MAX_NATIVE_PROVIDER_PLUGINS,
  NativeLocalMarketplaceNameSchema,
  NativeProviderHomeSchema,
  NativeProviderInventorySchema,
  NativeProviderMarketplaceObservationSchema,
  NativeProviderPluginObservationSchema,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect, FileSystem, Result } from "effect";
import { type Static, Type } from "typebox";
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

type CodexProviderWithReadOnly<R = never> = CodexNativeAgentProviderResource<R> &
  Required<Pick<CodexNativeAgentProviderResource<R>, "acquireReadOnly">>;

/**
 * Constructs the platform-requiring Codex provider without choosing a runtime.
 */
export function makeCodexEffectPlatformNodeProvider(
  options: CodexEffectPlatformNodeProviderOptions = {}
): CodexProviderWithReadOnly<EffectPlatformNodeRequirements> {
  const command = options.command ?? "codex";
  const acquire = (input: NativeProviderSessionInput) =>
    acquireEffectPlatformNodeProvider("codex", command, input).pipe(
      Effect.map((kernel) => makeCodexSession(kernel, false))
    );
  const acquireReadOnly = (input: NativeProviderSessionInput) =>
    acquireEffectPlatformNodeProvider("codex", command, input, {
      acquireCommandWrapper: requireCodexReadOnlyWrapper,
    }).pipe(Effect.map((kernel) => makeCodexSession(kernel, true)));
  return Object.freeze({
    listLocalPlugins: (input: NativeLocalPluginInput) =>
      readLocalPlugins(
        "codex",
        command,
        input,
        { acquireCommandWrapper: requireCodexReadOnlyWrapper },
        observeLocalCodexPlugins
      ),
    readSkillDiscoveryScope: () => Effect.sync(() => ({ host: hostname(), userHome: homedir() })),
    acquire,
    acquireReadOnly,
  });
}

function makeCodexSession(
  kernel: EffectPlatformNodeProviderKernel,
  readOnly: boolean
): CodexNativeAgentProviderSession {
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

  const session: CodexNativeAgentProviderSession = {
    provider: "codex",
    home: kernel.home,
    probe,
    inventory,
    readPluginFiles: (request) =>
      kernel.serialized(
        "plugin-files-read",
        requirePluginFilesReadInput("codex", "plugin-files-read", request).pipe(
          Effect.flatMap((validated) =>
            codexInstalledPlugins(kernel, [validated.selector]).pipe(
              Effect.flatMap((plugins) => selectPluginRoot(kernel, plugins, validated.selector)),
              Effect.flatMap((root) => readPluginFilesAtRoot(kernel, root, validated))
            )
          )
        )
      ),
    readPluginFileBatches: (request) =>
      kernel.serialized(
        "plugin-files-read",
        requirePluginFileBatchesReadInput("codex", "plugin-files-read", request).pipe(
          Effect.flatMap((validated) =>
            codexInstalledPlugins(
              kernel,
              validated.plugins.map((plugin) => plugin.selector)
            ).pipe(
              Effect.flatMap((plugins) =>
                readPluginFileBatchesFromListing(kernel, validated, (selector) =>
                  selectPluginRoot(kernel, plugins, selector)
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
  };
  if (!readOnly) return Object.freeze(session);
  return Object.freeze({
    ...session,
    addMarketplace: () => codexReadOnlyMutationFailure("marketplace-add"),
    removeMarketplace: () => codexReadOnlyMutationFailure("marketplace-remove"),
    installPlugin: () => codexReadOnlyMutationFailure("plugin-install"),
    removePlugin: () => codexReadOnlyMutationFailure("plugin-remove"),
    addMcpServer: () => codexReadOnlyMutationFailure("mcp-add"),
    removeMcpServer: () => codexReadOnlyMutationFailure("mcp-remove"),
  });
}

const MACOS_SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const CODEX_READ_ONLY_SANDBOX = [
  "(version 1)",
  "(allow default)",
  '(deny file-write* (subpath (param "codex-home")) (subpath (param "user-home")))',
].join("\n");

function requireCodexReadOnlyWrapper(codexHome: string) {
  return Effect.gen(function* () {
    if (process.platform !== "darwin") {
      return yield* Effect.fail(
        providerFailure(
          "acquire",
          "CommandFailed",
          "Codex read-only preview requires the qualified macOS write guard",
          "not-started"
        )
      );
    }
    const fs = yield* FileSystem.FileSystem;
    const userHome = homedir();
    yield* requireCanonicalPreviewUserHome(fs, userHome);
    yield* fs
      .access(MACOS_SANDBOX_EXEC)
      .pipe(
        Effect.mapError(() =>
          providerFailure(
            "acquire",
            "CommandFailed",
            "The macOS write guard is unavailable for Codex read-only preview",
            "not-started"
          )
        )
      );
    return {
      executable: MACOS_SANDBOX_EXEC,
      args: [
        "-D",
        `codex-home=${codexHome}`,
        "-D",
        `user-home=${userHome}`,
        "-p",
        CODEX_READ_ONLY_SANDBOX,
      ],
      env: { HOME: userHome },
    };
  });
}

function requireCanonicalPreviewUserHome(fs: FileSystem.FileSystem, home: string) {
  const invalid = providerFailure(
    "acquire",
    "InvalidInput",
    "Codex read-only preview requires an existing canonical POSIX user home",
    "not-started"
  );
  return Effect.gen(function* () {
    if (!Value.Check(NativeProviderHomeSchema, home)) return yield* Effect.fail(invalid);
    const resolved = yield* fs.realPath(home).pipe(Effect.mapError(() => invalid));
    const status = yield* fs.stat(home).pipe(Effect.mapError(() => invalid));
    if (resolved !== home || status.type !== "Directory") {
      return yield* Effect.fail(invalid);
    }
  });
}

function codexReadOnlyMutationFailure(operation: NativeAgentProviderFailure["operation"]) {
  return Effect.fail(
    providerFailure(
      operation,
      "InvalidInput",
      "Codex read-only session cannot mutate",
      "not-started"
    )
  );
}

/**
 * Constructs a ready Codex resource whose Node platform is supplied only while
 * acquiring a session.
 */
export function makeNodeCodexNativeAgentProviderResource(
  options: CodexEffectPlatformNodeProviderOptions = {}
): CodexProviderWithReadOnly {
  const provider = makeCodexEffectPlatformNodeProvider(options);
  return Object.freeze({
    ...provider,
    listLocalPlugins: (input: NativeLocalPluginInput) =>
      provider.listLocalPlugins(input).pipe(Effect.provide(NodeServices.layer)),
    acquire: (input) => provider.acquire(input).pipe(Effect.provide(NodeServices.layer)),
    acquireReadOnly: (input) =>
      provider.acquireReadOnly(input).pipe(Effect.provide(NodeServices.layer)),
  });
}

// A configured hosted selector is outside local scope. A discovered market using
// a reserved name is ambiguous and must never become a native list argument.
const HOSTED_MARKETS = new Set([
  "openai-curated-remote",
  "workspace-directory",
  "created-by-me-remote",
  "workspace-shared-with-me",
  "workspace-shared-with-me-private",
  "workspace-shared-with-me-unlisted",
]);
const LocalMarketIdentity = Type.Object({ name: NativeLocalMarketplaceNameSchema });
const LocalMarketplaceEnvelope = Type.Object({ marketplaces: Type.Array(Type.Unknown()) });
const LocalInstalledEnvelope = Type.Object({ installed: Type.Array(Type.Unknown()) });
const LocalSourceSchema = Type.Object({
  source: Type.String(),
  path: Type.Optional(Type.String()),
});
const ConfiguredMarketSchema = Type.Object({
  source_type: Type.Union([Type.Literal("git"), Type.Literal("local")]),
  source: Type.String({ pattern: "\\S", maxLength: 16_384 }),
  ref: Type.Optional(Type.String()),
});

type LocalCodexConfig = Readonly<{
  markets: Map<string, Static<typeof ConfiguredMarketSchema>>;
  choices: Map<string, boolean | undefined>;
}>;

function localCodexConfig(
  kernel: EffectPlatformNodeProviderKernel,
  observations: LocalPluginObservations
) {
  return Effect.gen(function* () {
    const config: unknown = (yield* kernel.readCodexConfigToml("inventory")) ?? {};
    if (!Value.Check(CodexConfigTableSchema, config)) {
      observations.issue("ProtocolFailed");
      return null;
    }
    const marketplaces: unknown = config.marketplaces === undefined ? {} : config.marketplaces;
    const plugins: unknown = config.plugins === undefined ? {} : config.plugins;
    if (
      !Value.Check(CodexConfigTableSchema, marketplaces) ||
      !Value.Check(CodexConfigTableSchema, plugins)
    ) {
      observations.issue("ProtocolFailed");
      return null;
    }
    const initial = observations.problems;
    const result: LocalCodexConfig = { markets: new Map(), choices: new Map() };
    const names = Object.keys(marketplaces);
    const selectors = Object.keys(plugins).filter((selector) => selector !== "_default");
    if (
      names.length > MAX_NATIVE_PROVIDER_MARKETPLACES ||
      selectors.length > MAX_NATIVE_PROVIDER_PLUGINS
    ) {
      observations.issue("LimitExceeded");
      return null;
    }
    for (const name of names.sort(compareText)) {
      const market = marketplaces[name];
      if (!Value.Check(NativeLocalMarketplaceNameSchema, name) || HOSTED_MARKETS.has(name)) {
        observations.issue("InvalidInput");
      } else if (!Value.Check(ConfiguredMarketSchema, market)) {
        observations.issue("ProtocolFailed", name);
      } else {
        result.markets.set(name, {
          source: market.source,
          source_type: market.source_type,
          ref: market.ref,
        });
      }
    }
    for (const selector of selectors.sort(compareText)) {
      const [name, market, extra] = selector.split("@", 3);
      const choice = plugins[selector];
      if (
        !name ||
        name.length > 256 ||
        !CODEX_PLUGIN_NAME.test(name) ||
        !Value.Check(NativeLocalMarketplaceNameSchema, market) ||
        extra !== undefined
      ) {
        observations.issue("InvalidInput");
      } else if (!HOSTED_MARKETS.has(market)) {
        if (!Value.Check(CodexPluginConfigEntrySchema, choice)) {
          observations.issue("ProtocolFailed", market, name);
        } else {
          result.choices.set(selector, choice.enabled);
        }
      }
    }
    return initial === observations.problems ? result : null;
  }).pipe(
    Effect.catch((error) => {
      observations.issue(error.reason);
      return Effect.succeed(null);
    })
  );
}

function hasLocalListingDiagnostic(stderr: string): boolean {
  // sandbox-exec deliberately prevents this housekeeping write in the user home.
  const deniedAlias =
    "WARNING: proceeding, even though we could not create PATH aliases: Operation not permitted (os error 1)";
  return stderr.split(/\r?\n/u).some((line) => line.trim() !== "" && line !== deniedAlias);
}

type LocalMarket = CodexMarketplaceList["marketplaces"][number];
type CodexEvidence = NonNullable<NativeLocalPluginRegistration["codex"]>;
type LocalCodexRow = {
  pluginId: string;
  enabled: boolean | null;
  codex: {
    preference: CodexEvidence["preference"];
    pluginSource: CodexEvidence["pluginSource"];
  };
};

function observeLocalCodexPlugins(
  kernel: EffectPlatformNodeProviderKernel,
  observations: LocalPluginObservations
) {
  return Effect.gen(function* () {
    const before = yield* localCodexConfig(kernel, observations);
    const priorIssues = observations.problems;
    const output = yield* kernel.run("inventory", ["plugin", "marketplace", "list", "--json"]);
    if (hasLocalListingDiagnostic(output.stderr)) observations.issue("ProtocolFailed");
    const { marketplaces } = yield* decodeProviderJson(
      "codex",
      "inventory",
      LocalMarketplaceEnvelope,
      output.stdout
    );
    const markets = new Map<string, LocalMarket>();
    const seen = new Set<string>();
    const ambiguous = new Set<string>();
    if (marketplaces.length > MAX_NATIVE_PROVIDER_MARKETPLACES) observations.issue("LimitExceeded");
    for (const entry of marketplaces.slice(0, MAX_NATIVE_PROVIDER_MARKETPLACES)) {
      if (!Value.Check(LocalMarketIdentity, entry)) {
        observations.issue("InvalidInput");
        continue;
      }
      const { name } = entry;
      if (HOSTED_MARKETS.has(name)) {
        observations.issue("UnsupportedEntry", name);
        continue;
      }
      // Count identities before decoding metadata. Even a broken duplicate can
      // make a valid sibling unsafe to target by name.
      if (seen.has(name)) {
        observations.issue("Duplicate", name);
        ambiguous.add(name);
      }
      seen.add(name);
      if (!Value.Check(CodexMarketplaceListSchema.properties.marketplaces.items, entry)) {
        observations.issue("ProtocolFailed", name);
        continue;
      }
      markets.set(name, entry);
      observations.marketplace(name);
    }
    const discoveryComplete = observations.problems === priorIssues;
    const completed = new Set<string>();
    const rows: LocalCodexRow[] = [];
    for (const name of [...markets.keys()].sort(compareText)) {
      const market = markets.get(name);
      if (!market || ambiguous.has(name)) continue;
      if (observations.atCapacity) {
        observations.issue("LimitExceeded", name);
        break;
      }
      observations.activeMarketplace = name;
      const initial = observations.problems;
      const result = yield* Effect.result(
        observeCodexMarket(kernel, observations, market, before?.markets.get(name), rows)
      );
      observations.activeMarketplace = null;
      if (Result.isFailure(result)) {
        observations.issue(result.failure.reason, name);
        if (result.failure.reason === "LimitExceeded") break;
      } else if (observations.problems === initial) {
        observations.completed();
        if (discoveryComplete) completed.add(name);
      }
    }
    const after = yield* localCodexConfig(kernel, observations);
    if (before === null || after === null) return;
    if (!isDeepStrictEqual(before, after)) {
      observations.issue("ConfigurationChanged");
      return;
    }
    // Join by exact selector only after both snapshots agree. A discovery gap
    // blocks negative conclusions but does not erase a known row's preference.
    const installed = new Map<string, boolean | null>();
    for (const { pluginId, enabled, codex } of rows) {
      const preference = before.choices.get(pluginId);
      codex.preference = preference === undefined ? "unset" : preference ? "enabled" : "disabled";
      installed.set(pluginId, enabled);
    }
    if (!discoveryComplete) return;
    for (const name of before.markets.keys()) {
      if (!markets.has(name)) observations.issue("MissingSource", name);
    }
    for (const [selector, enabled] of before.choices) {
      const separator = selector.indexOf("@");
      const name = selector.slice(0, separator);
      const market = selector.slice(separator + 1);
      if (!markets.has(market)) {
        observations.issue("MissingSource", market, name);
      } else if (completed.has(market)) {
        if (!installed.has(selector)) observations.issue("ConfigurationOnly", market, name);
        else if (enabled !== undefined && installed.get(selector) !== enabled) {
          observations.issue("ProtocolFailed", market, name);
        }
      }
    }
    if (marketplaces.length === 0 && observations.problems === 0) observations.completed();
  });
}

function observeCodexMarket(
  kernel: EffectPlatformNodeProviderKernel,
  observations: LocalPluginObservations,
  market: LocalMarket,
  configured: Static<typeof ConfiguredMarketSchema> | undefined,
  rows: LocalCodexRow[]
) {
  return Effect.gen(function* () {
    const { name, root, marketplaceSource } = market;
    if (
      configured &&
      (configured.source_type !== marketplaceSource?.sourceType ||
        configured.source !== marketplaceSource?.source)
    ) {
      observations.issue("ProtocolFailed");
    }
    const validSource =
      marketplaceSource == null ||
      (marketplaceSource.source.trim() !== "" &&
        (marketplaceSource.sourceType !== "local" || marketplaceSource.source === root));
    if (!validSource) observations.issue("ProtocolFailed");
    const rootStatus = yield* checkLocalDirectory(kernel, observations, root, null);
    // Never reuse the file-read fallback. A missing local market cannot authorize
    // an unfiltered list, even when the native command fails.
    const filter = name.startsWith("-") ? ["--marketplace=" + name] : ["--marketplace", name];
    const output = yield* kernel.run("inventory", ["plugin", "list", ...filter, "--json"]);
    if (hasLocalListingDiagnostic(output.stderr)) observations.issue("ProtocolFailed");
    const record = yield* decodeProviderJson(
      "codex",
      "inventory",
      LocalInstalledEnvelope,
      output.stdout
    );
    if (record.installed.length > MAX_NATIVE_PROVIDER_PLUGINS) observations.issue("LimitExceeded");
    for (const entry of record.installed.slice(0, MAX_NATIVE_PROVIDER_PLUGINS)) {
      if (
        !Value.Check(CodexPluginListSchema.properties.installed.items, entry) ||
        !entry.installed ||
        entry.marketplaceName !== name ||
        !CODEX_PLUGIN_NAME.test(entry.name) ||
        entry.pluginId !== entry.name + "@" + name
      ) {
        observations.issue("ProtocolFailed");
        continue;
      }
      const source = "source" in entry ? entry.source : null;
      if (Value.Check(LocalSourceSchema, source) && source.source === "remote") {
        observations.issue("UnsupportedEntry");
        continue;
      }
      if (observations.atCapacity) {
        observations.issue("LimitExceeded");
        break;
      }
      // Register before any interruptible source check. Each duplicate owns
      // its own evidence even when its selector and effective state coincide.
      const codex: LocalCodexRow["codex"] = { preference: null, pluginSource: null };
      const enabled = entry.enabled ?? null;
      if (
        !observations.register({
          name: entry.name,
          marketplace: name,
          origin: "marketplace",
          scope: null,
          version: entry.version ?? null,
          enabled,
          codex,
        })
      )
        continue;
      rows.push({ pluginId: entry.pluginId, enabled, codex });
      const matchesMarket =
        !("marketplaceSource" in entry) ||
        isDeepStrictEqual(entry.marketplaceSource, marketplaceSource);
      if (!matchesMarket) observations.issue("ProtocolFailed", name, entry.name);
      if (!Value.Check(LocalSourceSchema, source) || !source.source.trim()) {
        observations.issue("ProtocolFailed", name, entry.name);
      } else if (source.source === "local") {
        if (!source.path || !path.isAbsolute(source.path) || !pathContains(root, source.path)) {
          observations.issue("ProtocolFailed", name, entry.name);
        } else if (validSource && matchesMarket && rootStatus === "local-directory") {
          codex.pluginSource = yield* checkLocalDirectory(
            kernel,
            observations,
            source.path,
            entry.name
          );
        }
      } else if (
        source.source === "git" ||
        source.source === "git-subdir" ||
        source.source === "npm"
      ) {
        codex.pluginSource = source.source;
      } else {
        observations.issue("UnsupportedEntry", name, entry.name);
      }
    }
  });
}

function checkLocalDirectory(
  kernel: EffectPlatformNodeProviderKernel,
  observations: LocalPluginObservations,
  directory: string,
  name: string | null
) {
  return kernel.requireLocalDirectory("inventory", directory).pipe(
    Effect.match({
      onSuccess: () => "local-directory" as const,
      onFailure: (error) => {
        observations.issue(
          error.reason === "Missing" ? "MissingSource" : error.reason,
          observations.activeMarketplace,
          name
        );
        return error.reason === "Missing" ? ("local-missing" as const) : null;
      },
    })
  );
}

function codexInstalledPlugins(
  kernel: EffectPlatformNodeProviderKernel,
  selectors: readonly string[]
): Effect.Effect<readonly NativeProviderPluginObservation[], NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const marketplaceOutput = yield* kernel.run("inventory", [
      "plugin",
      "marketplace",
      "list",
      "--json",
    ]);
    const marketplaceRecord = yield* decodeProviderJson(
      "codex",
      "inventory",
      CodexMarketplaceListSchema,
      marketplaceOutput.stdout
    );
    // Resolve requested files in their own marketplace. Collision assessment in
    // codexInventory still inspects all installed registrations, including hosted ones.
    const markets = new Set(
      selectors.map((selector) => selector.slice(selector.lastIndexOf("@") + 1))
    );
    const [market] = markets;
    const args: string[] = [...CODEX_UNFILTERED_PLUGIN_LIST_ARGS];
    // An interrupted refresh can leave installed plugins without a registration.
    if (
      markets.size === 1 &&
      market !== undefined &&
      marketplaceRecord.marketplaces.some((entry) => entry.name === market)
    ) {
      args.push("--marketplace", market);
    }
    const pluginOutput = yield* kernel.run("inventory", args);
    const pluginRecord = yield* decodeCodexPluginList(args, pluginOutput);
    const marketplaces = yield* Effect.forEach(
      marketplaceRecord.marketplaces,
      (entry) => normalizeMarketplace(entry),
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
    const pluginOutput = yield* kernel.run("inventory", CODEX_UNFILTERED_PLUGIN_LIST_ARGS);
    const managedMcpServers = yield* kernel.readManagedMcpLedger("inventory");
    const shouldObserveMcp = shouldObserveProviderMcpConfig(options, managedMcpServers);
    const pluginConfigMarketplace = options.observePluginConfigForMarketplace;
    const requireConfig = shouldObserveMcp || pluginConfigMarketplace !== undefined;
    const config: CodexConfigRead =
      requireConfig || options.observeRuntimeCapabilities
        ? yield* kernel.readCodexConfigToml("inventory").pipe(
            Effect.map((value) => ({ value })),
            Effect.catchIf(
              () => !requireConfig,
              (error) =>
                Effect.succeed({
                  value: undefined,
                  gap: error.reason === "ProtocolFailed" ? "MalformedConfig" : "UnreadableConfig",
                } as const)
            )
          )
        : { value: undefined };
    const configToml = config.value;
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
    const pluginRecord = yield* decodeCodexPluginList(
      CODEX_UNFILTERED_PLUGIN_LIST_ARGS,
      pluginOutput
    );
    const marketplaces = yield* Effect.forEach(
      marketplaceRecord.marketplaces,
      (entry) =>
        normalizeMarketplace(
          entry,
          entry.name === pluginConfigMarketplace ? configToml : undefined
        ),
      { concurrency: 1 }
    );
    const plugins = yield* Effect.forEach(pluginRecord.installed, normalizePlugin, {
      concurrency: 1,
    });
    yield* requireUniqueInventory(marketplaces, plugins, mcpServers);
    const orderedPlugins = [...plugins].sort(bySelector);
    const observedRuntime = options.observeRuntimeCapabilities
      ? yield* observeCodexPluginRuntime(
          kernel,
          orderedPlugins,
          marketplaces,
          options.runtimeSelectedMarketplace
        )
      : { plugins: orderedPlugins };
    const codexSkillOverrides = options.observeRuntimeCapabilities
      ? yield* decodeCodexSkillOverrides(kernel, config)
      : undefined;
    const normalized = Object.freeze({
      provider: "codex",
      marketplaces: [...marketplaces].sort(byIdentity),
      ...observedRuntime,
      ...(codexSkillOverrides === undefined ? {} : { codexSkillOverrides }),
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
const CODEX_UNFILTERED_PLUGIN_LIST_ARGS = ["plugin", "list", "--json"] as const;
const CODEX_REMOTE_MARKETPLACE_LIST_WARNING_PREFIX =
  "Warning: failed to list remote marketplace plugins:";

function isUnfilteredCodexPluginListArgs(args: readonly string[]): boolean {
  return (
    args.length === CODEX_UNFILTERED_PLUGIN_LIST_ARGS.length &&
    CODEX_UNFILTERED_PLUGIN_LIST_ARGS.every((value, index) => args[index] === value)
  );
}

function hasRemoteMarketplacePluginListWarning(stderr: string): boolean {
  return stderr
    .split(/\r?\n/u)
    .some((line) => line.startsWith(CODEX_REMOTE_MARKETPLACE_LIST_WARNING_PREFIX));
}

function decodeCodexPluginList(
  args: readonly string[],
  output: Readonly<{ stdout: string; stderr: string }>
): Effect.Effect<CodexPluginList, NativeAgentProviderFailure> {
  if (
    isUnfilteredCodexPluginListArgs(args) &&
    hasRemoteMarketplacePluginListWarning(output.stderr)
  ) {
    return Effect.fail(
      providerFailure(
        "inventory",
        "ProtocolFailed",
        "Codex unfiltered plugin listing reported a remote marketplace listing failure"
      )
    );
  }
  return decodeProviderJson("codex", "inventory", CodexPluginListSchema, output.stdout);
}
const CODEX_MARKETPLACE_MANIFEST = ".agents/plugins/marketplace.json";
const MAX_LOCAL_MARKETPLACE_CATALOG_READS = 16;
const NativeLocalCatalogSchema = Type.Object({
  name: Type.String(),
  plugins: Type.Array(Type.Object({ name: Type.String(), source: Type.Optional(Type.Unknown()) }), {
    maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
  }),
});
const NativeLocalCatalogPluginSourceSchema = Type.Object({
  source: Type.Literal("local"),
  path: Type.Optional(Type.Unknown()),
});

type CatalogCacheSource = NonNullable<
  NativeProviderInventory["localMarketplaceCatalogCacheOverlaps"]
>[number];
type CatalogGap = NonNullable<NativeProviderInventory["codexLocalCatalogGaps"]>[number];
type MissingCatalogSources = NonNullable<
  NativeProviderInventory["codexMissingLocalCatalogSources"]
>;
type CatalogRead = Readonly<{
  sources?: ReadonlyMap<string, string>;
  gap?: CatalogGap["reason"];
}>;
type RuntimeInventory = Readonly<{
  plugins: readonly NativeProviderPluginObservation[];
  localMarketplaceCatalogCacheOverlaps: readonly CatalogCacheSource[];
  codexLocalCatalogGaps: readonly CatalogGap[];
  codexMissingLocalCatalogSources?: MissingCatalogSources;
}>;

function observeCodexPluginRuntime(
  kernel: EffectPlatformNodeProviderKernel,
  plugins: readonly NativeProviderPluginObservation[],
  marketplaces: readonly NativeProviderMarketplaceObservation[],
  selectedMarketplace: string | undefined
): Effect.Effect<RuntimeInventory> {
  return Effect.gen(function* () {
    const localRoots = new Map(
      [...marketplaces]
        .sort(byIdentity)
        .flatMap((marketplace) =>
          Value.Check(NativeProviderMarketplaceObservationSchema, marketplace) &&
          marketplace.source?.kind === "local"
            ? [[marketplace.identity, marketplace.source.root] as const]
            : []
        )
    );
    const catalog = yield* observeCodexCatalogCacheSources(kernel, localRoots);
    const catalogBySelector = new Map(catalog.sources.map((source) => [source.selector, source]));
    const installedSelectors = new Set(
      plugins.filter((plugin) => plugin.installed).map((plugin) => plugin.selector)
    );
    const observedPlugins = yield* kernel.observePluginRuntimes(
      "codex",
      plugins,
      (plugin) => (isCanonicalObservedPlugin(plugin) ? codexPluginCacheRoot(kernel, plugin) : null),
      selectedMarketplace
    );
    const annotated = yield* Effect.forEach(observedPlugins, (plugin) => {
      const localRoot = localRoots.get(plugin.marketplaceIdentity);
      if (!plugin.installed || localRoot === undefined || !isCanonicalObservedPlugin(plugin)) {
        return Effect.succeed(plugin);
      }
      const exact = catalogBySelector.get(plugin.selector);
      if (exact !== undefined) {
        return Effect.succeed(withCodexCacheOverlap(plugin, exact.cacheRoot, exact.sourceRoot));
      }
      const cacheRoot = codexPluginCacheBase(kernel, plugin);
      if (!pathContains(cacheRoot, localRoot)) return Effect.succeed(plugin);
      return kernel.requireLocalDirectory("inventory", localRoot).pipe(
        Effect.map((canonical) => withCodexCacheOverlap(plugin, cacheRoot, canonical)),
        Effect.orElseSucceed(() => plugin)
      );
    });
    return Object.freeze({
      plugins: annotated,
      localMarketplaceCatalogCacheOverlaps: Object.freeze(
        catalog.sources.filter(({ selector }) => !installedSelectors.has(selector))
      ),
      codexLocalCatalogGaps: catalog.gaps,
      ...(catalog.missingSources === undefined
        ? {}
        : { codexMissingLocalCatalogSources: catalog.missingSources }),
    });
  });
}

function observeCodexCatalogCacheSources(
  kernel: EffectPlatformNodeProviderKernel,
  localRoots: ReadonlyMap<string, string>
): Effect.Effect<
  Readonly<{
    sources: readonly CatalogCacheSource[];
    gaps: readonly CatalogGap[];
    missingSources?: MissingCatalogSources;
  }>
> {
  return Effect.gen(function* () {
    const sources: CatalogCacheSource[] = [];
    const gaps: CatalogGap[] = [];
    const missingSelectors: string[] = [];
    let catalogsRead = 0;
    let remaining = MAX_NATIVE_PROVIDER_PLUGINS;
    for (const [marketplaceIdentity, root] of localRoots) {
      const cache = kernel.homePath("plugins", "cache", marketplaceIdentity);
      if (!pathContains(root, cache) && !pathContains(cache, root)) continue;
      if (!pathContains(kernel.home, root)) {
        gaps.push({ marketplaceIdentity, reason: "OutsideProviderHome" });
        continue;
      }
      if (catalogsRead === MAX_LOCAL_MARKETPLACE_CATALOG_READS) {
        gaps.push({ marketplaceIdentity, reason: "CatalogLimit" });
        continue;
      }
      catalogsRead += 1;
      const observed = yield* readCodexLocalCatalog(kernel, root, marketplaceIdentity);
      const reasons = new Set<CatalogGap["reason"]>();
      if (observed.gap !== undefined) reasons.add(observed.gap);
      for (const [name, source] of observed.sources ?? []) {
        if (name.length > 256 || !CODEX_PLUGIN_NAME.test(name)) continue;
        const cacheRoot = kernel.homePath("plugins", "cache", marketplaceIdentity, name);
        if (!pathContains(cacheRoot, source)) continue;
        if (remaining === 0) {
          reasons.add("SourceLimit");
          break;
        }
        remaining -= 1;
        const selector = `${name}@${marketplaceIdentity}`;
        const sourceDirectory = yield* Effect.result(
          kernel.requireLocalDirectory("inventory", source)
        );
        if (Result.isFailure(sourceDirectory)) {
          reasons.add("SourceUnavailable");
          if (sourceDirectory.failure.reason === "Missing") missingSelectors.push(selector);
          continue;
        }
        sources.push(
          Object.freeze({
            selector,
            cacheRoot,
            sourceRoot: sourceDirectory.success,
            registration: "unknown",
          })
        );
      }
      for (const reason of [...reasons].sort()) gaps.push({ marketplaceIdentity, reason });
    }
    return Object.freeze({
      sources: Object.freeze(
        sources.sort((left, right) => compareText(left.selector, right.selector))
      ),
      gaps: Object.freeze(gaps),
      ...(missingSelectors.length === 0
        ? {}
        : {
            missingSources: Object.freeze({
              selectors: Object.freeze(
                missingSelectors.sort(compareText).slice(0, MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES)
              ),
              additionalCount: Math.max(
                0,
                missingSelectors.length - MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES
              ),
            }),
          }),
    });
  });
}

function isCanonicalObservedPlugin(plugin: NativeProviderPluginObservation): boolean {
  return (
    Value.Check(NativeProviderPluginObservationSchema, plugin) &&
    CODEX_PLUGIN_NAME.test(plugin.name)
  );
}

function pathContains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function readCodexLocalCatalog(
  kernel: EffectPlatformNodeProviderKernel,
  marketplaceRoot: string,
  marketplaceName: string
): Effect.Effect<CatalogRead> {
  const manifest = path.join(marketplaceRoot, CODEX_MARKETPLACE_MANIFEST);
  const relative = path.relative(kernel.home, manifest).split(path.sep).join("/");
  return kernel.readOptionalHomeJson("inventory", relative).pipe(
    Effect.map((raw): CatalogRead => {
      if (raw === null) return { gap: "MissingCatalog" };
      if (!Value.Check(NativeLocalCatalogSchema, raw) || raw.name !== marketplaceName) {
        return { gap: "MalformedCatalog" };
      }
      if (new Set(raw.plugins.map(({ name }) => name)).size !== raw.plugins.length) {
        return { gap: "MalformedCatalog" };
      }
      const sources = new Map<string, string>();
      let invalidLocalPath = false;
      for (const plugin of raw.plugins) {
        if (!Value.Check(NativeLocalCatalogPluginSourceSchema, plugin.source)) continue;
        const source = codexLocalCatalogPath(plugin.source.path);
        if (source === undefined) invalidLocalPath = true;
        else sources.set(plugin.name, path.join(marketplaceRoot, source));
      }
      return invalidLocalPath ? { sources, gap: "UnsupportedLocalSourcePath" } : { sources };
    }),
    Effect.catch((error) =>
      Effect.succeed({
        gap: error.reason === "InvalidJson" ? "MalformedCatalog" : "UnreadableCatalog",
      } as const)
    )
  );
}

function codexLocalCatalogPath(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 1_024 || !value.startsWith("./")) {
    return undefined;
  }
  const relative = value.slice(2);
  return relative.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(relative) ||
    relative.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
    ? undefined
    : relative;
}

function withCodexCacheOverlap(
  plugin: NativeProviderPluginObservation,
  cacheRoot: string,
  sourceRoot: string
): NativeProviderPluginObservation {
  return Object.freeze({
    ...plugin,
    localMarketplaceCacheOverlap: Object.freeze({ cacheRoot, sourceRoot }),
  });
}

const CodexConfigTableSchema = Type.Record(Type.String(), Type.Unknown());
const CodexPluginConfigEntrySchema = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});
const CodexSkillsConfigSchema = Type.Object({
  config: Type.Optional(
    Type.Array(
      Type.Object({
        name: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 4096,
            pattern: "^[^\\u0000-\\u001f\\u007f]+$",
          })
        ),
        path: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 16_384,
            pattern: "^[^\\u0000-\\u001f\\u007f]+$",
          })
        ),
        enabled: Type.Boolean(),
      }),
      { maxItems: MAX_NATIVE_PROVIDER_PLUGINS }
    )
  ),
});

type CodexSkillOverrides = NonNullable<NativeProviderInventory["codexSkillOverrides"]>;
type CodexSkillGap = NonNullable<CodexSkillOverrides["unobserved"]>[number];
type CodexConfigRead = Readonly<{ value: unknown; gap?: CodexSkillGap }>;
type CodexSkillPathScope =
  Readonly<{ kind: "outside" | "unknown" }> | Readonly<{ kind: "selector"; selector: string }>;

function decodeCodexSkillOverrides(
  kernel: EffectPlatformNodeProviderKernel,
  config: CodexConfigRead
): Effect.Effect<CodexSkillOverrides> {
  return Effect.gen(function* () {
    if (config.gap !== undefined) return unknownCodexSkillOverrides(config.gap);
    const value = config.value;
    if (value !== null && !Value.Check(CodexConfigTableSchema, value)) {
      return unknownCodexSkillOverrides("MalformedConfig");
    }
    const skills = value?.skills ?? {};
    if (!Value.Check(CodexSkillsConfigSchema, skills)) {
      return unknownCodexSkillOverrides("UnsupportedSkillOverrides");
    }
    const names = new Set<string>();
    const selectors = new Set<string>();
    let hasPaths = false;
    const cache = kernel.homePath("plugins", "cache");
    for (const { name, path: selector } of skills.config ?? []) {
      if (name !== undefined && selector === undefined && name.trim() !== "") {
        names.add(name.trim());
      } else if (selector !== undefined && name === undefined) {
        const scope = yield* attributeCodexSkillPath(kernel, cache, selector);
        if (scope.kind === "selector") selectors.add(scope.selector);
        else if (scope.kind === "unknown") hasPaths = true;
      } else {
        return unknownCodexSkillOverrides("UnsupportedSkillOverrides");
      }
    }
    return Object.freeze({
      names: Object.freeze([...names].sort()),
      hasPaths,
      ...(selectors.size === 0 ? {} : { selectors: Object.freeze([...selectors].sort()) }),
    });
  });
}

function unknownCodexSkillOverrides(gap: CodexSkillGap): CodexSkillOverrides {
  return Object.freeze({ names: [], hasPaths: false, unobserved: Object.freeze([gap]) });
}

function attributeCodexSkillPath(
  kernel: EffectPlatformNodeProviderKernel,
  cache: string,
  selector: string
): Effect.Effect<CodexSkillPathScope> {
  if (!path.isAbsolute(selector)) return Effect.succeed({ kind: "unknown" });
  // Codex canonicalizes path selectors before matching and falls back to the
  // specified path for a missing file. Resolve aliases without opening the file.
  return kernel.fs.realPath(selector).pipe(
    Effect.match({
      onSuccess: (canonical): CodexSkillPathScope => {
        if (!pathContains(cache, canonical)) return { kind: "outside" };
        const [marketplace, name, insideBase] = path.relative(cache, canonical).split(path.sep);
        return marketplace !== undefined &&
          /^[a-z0-9][a-z0-9_-]{0,127}$/u.test(marketplace) &&
          name !== undefined &&
          name.length <= 256 &&
          CODEX_PLUGIN_NAME.test(name) &&
          insideBase !== undefined
          ? { kind: "selector", selector: `${name}@${marketplace}` }
          : { kind: "unknown" };
      },
      onFailure: (error): CodexSkillPathScope =>
        error.reason._tag === "NotFound" && !pathContains(cache, selector)
          ? { kind: "outside" }
          : { kind: "unknown" },
    })
  );
}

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

    const configuredPlugins = plugins ?? {};
    const selectors: string[] = [];
    const disabledSelectors: string[] = [];
    for (const selector of Object.keys(configuredPlugins)) {
      const delimiter = selector.indexOf("@");
      if (
        delimiter < 0 ||
        selector.slice(delimiter + 1) !== marketplaceIdentity ||
        !CODEX_PLUGIN_NAME.test(selector.slice(0, delimiter))
      ) {
        continue;
      }
      const entry = configuredPlugins[selector];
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
      if (entry.enabled === false) disabledSelectors.push(selector);
    }
    return Object.freeze({
      marketplaceIdentity,
      selectors: selectors.sort(compareText),
      disabledSelectors: disabledSelectors.sort(compareText),
    });
  });
}

function normalizeMarketplace(
  entry: CodexMarketplaceList["marketplaces"][number],
  configToml?: unknown
): Effect.Effect<NativeProviderMarketplaceObservation, NativeAgentProviderFailure> {
  const nativeSource = entry.marketplaceSource;
  if (nativeSource === null || nativeSource === undefined) {
    return Effect.succeed(
      Object.freeze({ identity: entry.name, source: null, installedRoot: entry.root })
    );
  }
  // The native list supplies the registration identity and URL. Codex stores the
  // requested ref separately in this home's marketplace configuration.
  let revision: string | null = null;
  if (nativeSource.sourceType === "git" && Value.Check(CodexConfigTableSchema, configToml)) {
    const registrations = configToml.marketplaces;
    if (
      Value.Check(CodexConfigTableSchema, registrations) &&
      Object.hasOwn(registrations, entry.name)
    ) {
      const registration = registrations[entry.name];
      if (
        !Value.Check(CodexConfigTableSchema, registration) ||
        registration.source_type !== "git" ||
        registration.source !== nativeSource.source
      ) {
        return Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Codex marketplace config and native listing disagree"
          )
        );
      }
      if (typeof registration.ref === "string") revision = registration.ref;
    }
  }
  const source =
    nativeSource.sourceType === "git" && nativeSource.source.startsWith("https://")
      ? Object.freeze({
          kind: "git" as const,
          repositoryUrl: nativeSource.source,
          revision,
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
  const root = codexPluginCacheRoot(kernel, selected);
  if (root === null) {
    return Effect.fail(
      providerFailure(
        "plugin-files-read",
        "ProtocolFailed",
        "Codex installed plugin omitted its version"
      )
    );
  }
  return Effect.succeed(root);
}

function codexPluginCacheRoot(
  kernel: EffectPlatformNodeProviderKernel,
  plugin: NativeProviderPluginObservation
): string | null {
  return plugin.version === null
    ? null
    : path.join(codexPluginCacheBase(kernel, plugin), plugin.version);
}

function codexPluginCacheBase(
  kernel: EffectPlatformNodeProviderKernel,
  plugin: NativeProviderPluginObservation
): string {
  return kernel.homePath("plugins", "cache", plugin.marketplaceIdentity, plugin.name);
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
