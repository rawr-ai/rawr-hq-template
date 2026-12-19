import { NodeServices } from "@effect/platform-node";
import type {
  ClaudeNativeAgentProviderSession,
  NativeAgentProviderFailure,
  NativeAgentProviderResource,
  NativeMarketplaceSource,
  NativeProviderCapabilities,
  NativeProviderInventory,
  NativeProviderMarketplaceObservation,
  NativeProviderMcpServerObservation,
  NativeProviderPluginObservation,
  NativeProviderSessionInput,
} from "@habitat-ai/resource-native-agent-provider";
import {
  ClaudePluginRegistrationScopeSchema,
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
  type ClaudeManagedPolicyOptions,
  executeGuardedClaudeGitMarketplaceAdd,
  inspectClaudeMarketplaceAdd,
} from "./marketplace-ref";
import { addClaudeMcpServer, readClaudeLiveMcpServers, removeClaudeMcpServer } from "./mcp";

const NullableStringSchema = Type.Union([Type.String(), Type.Null()]);
const GitHubRepositorySchema = Type.String({
  pattern: "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$",
  minLength: 3,
  maxLength: 256,
});
const ClaudeMarketplaceListSchema = Type.Array(
  Type.Object(
    {
      name: Type.String(),
      source: Type.Optional(NullableStringSchema),
      url: Type.Optional(NullableStringSchema),
      repo: Type.Optional(Type.Union([GitHubRepositorySchema, Type.Null()])),
      path: Type.Optional(NullableStringSchema),
      installLocation: Type.Optional(NullableStringSchema),
      revision: Type.Optional(NullableStringSchema),
      ref: Type.Optional(NullableStringSchema),
    },
    { additionalProperties: true }
  ),
  { maxItems: 1_024 }
);

const ClaudePluginListSchema = Type.Array(
  Type.Object(
    {
      id: Type.String(),
      version: Type.Optional(NullableStringSchema),
      enabled: Type.Optional(Type.Union([Type.Boolean(), Type.Null()])),
      installPath: Type.Optional(NullableStringSchema),
      scope: Type.Optional(Type.Unknown()),
      readFromFolder: Type.Optional(Type.Unknown()),
    },
    { additionalProperties: true }
  ),
  { maxItems: 4_096 }
);

type ClaudeMarketplaceList = Static<typeof ClaudeMarketplaceListSchema>;
type ClaudePluginList = Static<typeof ClaudePluginListSchema>;

const CLAUDE_CAPABILITIES = [
  "marketplace-list",
  "marketplace-add",
  "marketplace-remove",
  "marketplace-update",
  "plugin-list",
  "plugin-install",
  "plugin-enable",
  "plugin-disable",
  "plugin-remove",
  "plugin-update",
  "mcp-list",
  "mcp-add",
  "mcp-remove",
] satisfies Extract<NativeProviderCapabilities, { provider: "claude" }>["capabilities"];

/** Overrides the ordinary Claude command, host user home, or managed policy paths only for focused provider tests. */
export interface ClaudeEffectPlatformNodeProviderOptions extends ClaudeManagedPolicyOptions {
  readonly command?: string;
  readonly hostUserHome?: string;
}

/**
 * Constructs the platform-requiring Claude provider without choosing a runtime.
 */
export function makeClaudeEffectPlatformNodeProvider(
  options: ClaudeEffectPlatformNodeProviderOptions = {}
): NativeAgentProviderResource<ClaudeNativeAgentProviderSession, EffectPlatformNodeRequirements> {
  const command = options.command ?? "claude";
  const policyOptions: ClaudeManagedPolicyOptions = Object.freeze({
    ...(options.managedSettingsRoot === undefined
      ? {}
      : { managedSettingsRoot: options.managedSettingsRoot }),
  });
  return Object.freeze({
    acquire: (input: NativeProviderSessionInput) =>
      acquireEffectPlatformNodeProvider("claude", command, input, {
        hostUserHome: options.hostUserHome,
      }).pipe(
        Effect.map((kernel): ClaudeNativeAgentProviderSession => {
          const probe: ClaudeNativeAgentProviderSession["probe"] = () =>
            kernel.serialized(
              "probe",
              Effect.gen(function* () {
                const version = yield* kernel.run("probe", ["--version"]);
                return Object.freeze({
                  provider: "claude",
                  home: kernel.home,
                  version: yield* requireVersion(version.stdout),
                  capabilities: [...CLAUDE_CAPABILITIES],
                }) satisfies NativeProviderCapabilities;
              })
            );

          const inventory: ClaudeNativeAgentProviderSession["inventory"] = (inventoryOptions) =>
            kernel.serialized(
              "inventory",
              requireInventoryOptions("claude", inventoryOptions).pipe(
                Effect.flatMap((normalized) => claudeInventory(kernel, normalized))
              )
            );

          return Object.freeze({
            provider: "claude",
            home: kernel.home,
            probe,
            inventory,
            readPluginFiles: (request) =>
              kernel.serialized(
                "plugin-files-read",
                requirePluginFilesReadInput("claude", "plugin-files-read", request).pipe(
                  Effect.flatMap((validated) =>
                    claudeInstalledPlugins(kernel).pipe(
                      Effect.flatMap((plugins) => selectPluginRoot(plugins, validated.selector)),
                      Effect.flatMap((root) => readPluginFilesAtRoot(kernel, root, validated))
                    )
                  )
                )
              ),
            readPluginFileBatches: (request) =>
              kernel.serialized(
                "plugin-files-read",
                requirePluginFileBatchesReadInput("claude", "plugin-files-read", request).pipe(
                  Effect.flatMap((validated) =>
                    claudeInstalledPlugins(kernel).pipe(
                      Effect.flatMap((plugins) =>
                        readPluginFileBatchesFromListing(kernel, validated, (selector) =>
                          selectPluginRoot(plugins, selector)
                        )
                      )
                    )
                  )
                )
              ),
            inspectMarketplaceAdd: (request) =>
              inspectClaudeMarketplaceAdd(kernel, request, policyOptions),
            addMarketplace: (source, addOptions) =>
              kernel.serialized(
                "marketplace-add",
                requireMarketplaceSource("claude", "marketplace-add", source).pipe(
                  Effect.flatMap((validated) =>
                    claudeMarketplaceAddArgs(kernel, validated).pipe(
                      Effect.flatMap((args) =>
                        addOptions === undefined
                          ? kernel.mutation("marketplace-add", args)
                          : validated.kind === "git"
                            ? executeGuardedClaudeGitMarketplaceAdd(
                                kernel,
                                validated,
                                args,
                                addOptions,
                                policyOptions
                              )
                            : Effect.fail(
                                Object.freeze({
                                  _tag: "NativeAgentProviderFailure" as const,
                                  provider: "claude" as const,
                                  operation: "marketplace-add" as const,
                                  reason: "InvalidInput" as const,
                                  commandPhase: "not-started" as const,
                                  detail:
                                    "Claude marketplace-add guard options apply only to Git marketplace sources",
                                })
                              )
                      )
                    )
                  )
                )
              ),
            removeMarketplace: (request) =>
              kernel.serialized(
                "marketplace-remove",
                requireMarketplaceIdentityInput("claude", "marketplace-remove", request).pipe(
                  Effect.flatMap((identity) =>
                    kernel.mutation("marketplace-remove", [
                      "plugin",
                      "marketplace",
                      "remove",
                      identity,
                      "--scope",
                      "user",
                    ])
                  )
                )
              ),
            installPlugin: (request) =>
              kernel.serialized(
                "plugin-install",
                requirePluginSelectorInput("claude", "plugin-install", request).pipe(
                  Effect.flatMap((selector) =>
                    pluginMutation(kernel, "plugin-install", "install", selector)
                  )
                )
              ),
            enablePlugin: (request) =>
              kernel.serialized(
                "plugin-enable",
                requirePluginSelectorInput("claude", "plugin-enable", request).pipe(
                  Effect.flatMap((selector) =>
                    pluginMutation(kernel, "plugin-enable", "enable", selector)
                  )
                )
              ),
            removePlugin: (request) =>
              kernel.serialized(
                "plugin-remove",
                requirePluginSelectorInput("claude", "plugin-remove", request).pipe(
                  Effect.flatMap((selector) =>
                    pluginMutation(kernel, "plugin-remove", "uninstall", selector)
                  )
                )
              ),
            addMcpServer: (request) => addClaudeMcpServer(kernel, request),
            removeMcpServer: (request) => removeClaudeMcpServer(kernel, request),
          });
        })
      ),
  });
}

/**
 * Constructs a ready Claude resource whose Node platform is supplied only while
 * acquiring a session.
 */
export function makeNodeClaudeNativeAgentProviderResource(
  options: ClaudeEffectPlatformNodeProviderOptions = {}
): NativeAgentProviderResource<ClaudeNativeAgentProviderSession, never> {
  const provider = makeClaudeEffectPlatformNodeProvider(options);
  return Object.freeze({
    acquire: (input) => provider.acquire(input).pipe(Effect.provide(NodeServices.layer)),
  });
}

function claudeInstalledPlugins(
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
      "claude",
      "inventory",
      ClaudeMarketplaceListSchema,
      marketplaceOutput.stdout
    );
    const pluginRecord = yield* decodeProviderJson(
      "claude",
      "inventory",
      ClaudePluginListSchema,
      pluginOutput.stdout
    );
    const marketplaces = yield* Effect.forEach(marketplaceRecord, normalizeMarketplace, {
      concurrency: 1,
    });
    const plugins = yield* Effect.forEach(pluginRecord, normalizePlugin, { concurrency: 1 });
    yield* requireUniqueInventory(marketplaces, plugins, []);
    return Object.freeze([...plugins].sort(bySelector));
  });
}

function claudeInventory(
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
    const shouldReadClaudeJson = shouldObserveProviderMcpConfig(options, managedMcpServers);
    const mcpServers = shouldReadClaudeJson
      ? yield* readClaudeLiveMcpServers(kernel, "inventory", "not-started")
      : Object.freeze([]);
    const marketplaceRecord = yield* decodeProviderJson(
      "claude",
      "inventory",
      ClaudeMarketplaceListSchema,
      marketplaceOutput.stdout
    );
    const pluginRecord = yield* decodeProviderJson(
      "claude",
      "inventory",
      ClaudePluginListSchema,
      pluginOutput.stdout
    );
    const marketplaces = yield* Effect.forEach(marketplaceRecord, normalizeMarketplace, {
      concurrency: 1,
    });
    const plugins = yield* Effect.forEach(pluginRecord, normalizePlugin, { concurrency: 1 });
    yield* requireUniqueInventory(marketplaces, plugins, mcpServers);
    const orderedPlugins = [...plugins].sort(bySelector);
    const observedPlugins = options.observeRuntimeCapabilities
      ? yield* observeClaudePluginRuntime(
          kernel,
          pluginRecord,
          orderedPlugins,
          options.runtimeSelectedMarketplace
        )
      : orderedPlugins;
    const normalized = Object.freeze({
      provider: "claude",
      marketplaces: [...marketplaces].sort(byIdentity),
      plugins: observedPlugins,
      ...(options.observeRuntimeCapabilities
        ? { runtimeCapabilitiesScope: "provider-home" as const }
        : {}),
      mcpServers: [...mcpServers].sort(byMcpName),
      managedMcpServers,
    });
    return Value.Check(NativeProviderInventorySchema, normalized)
      ? normalized
      : yield* Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Claude native inventory contains non-canonical facts"
          )
        );
  });
}

function observeClaudePluginRuntime(
  kernel: EffectPlatformNodeProviderKernel,
  entries: ClaudePluginList,
  plugins: readonly NativeProviderPluginObservation[],
  selectedMarketplace: string | undefined
): Effect.Effect<readonly NativeProviderPluginObservation[]> {
  const runtimeRoots = new Map(
    entries.map(({ id, installPath, readFromFolder }) => {
      const root = readFromFolder ?? installPath;
      return [id, typeof root === "string" ? root : null] as const;
    })
  );
  return kernel.observePluginRuntimes(
    "claude",
    plugins,
    (plugin) => runtimeRoots.get(plugin.selector) ?? null,
    selectedMarketplace
  );
}

function normalizeMarketplace(
  entry: ClaudeMarketplaceList[number]
): Effect.Effect<NativeProviderMarketplaceObservation, NativeAgentProviderFailure> {
  if (entry.source === "git") {
    const repositoryUrl = entry.url;
    const revision = entry.ref ?? entry.revision ?? null;
    return repositoryUrl !== null && repositoryUrl !== undefined
      ? Effect.succeed(
          Object.freeze({
            identity: entry.name,
            source: Object.freeze({ kind: "git" as const, repositoryUrl, revision }),
            installedRoot: entry.installLocation ?? null,
          })
        )
      : Effect.fail(
          providerFailure("inventory", "ProtocolFailed", "Claude Git marketplace omitted its URL")
        );
  }
  if (entry.source === "github") {
    const repository = entry.repo;
    return repository === null || repository === undefined
      ? Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Claude GitHub marketplace omitted its repository"
          )
        )
      : Effect.succeed(
          Object.freeze({
            identity: entry.name,
            source: Object.freeze({
              kind: "git" as const,
              repositoryUrl: `https://github.com/${repository}.git`,
              revision: entry.ref ?? entry.revision ?? null,
            }),
            installedRoot: entry.installLocation ?? null,
          })
        );
  }
  if (entry.source === "directory") {
    return entry.path === null || entry.path === undefined
      ? Effect.fail(
          providerFailure(
            "inventory",
            "ProtocolFailed",
            "Claude local marketplace omitted its source path"
          )
        )
      : Effect.succeed(
          Object.freeze({
            identity: entry.name,
            source: Object.freeze({ kind: "local" as const, root: entry.path }),
            installedRoot: entry.installLocation ?? null,
          })
        );
  }
  return entry.source === null || entry.source === undefined
    ? Effect.succeed(
        Object.freeze({
          identity: entry.name,
          source: null,
          installedRoot: entry.installLocation ?? null,
        })
      )
    : Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "Claude marketplace source kind is unsupported"
        )
      );
}

function normalizePlugin(
  entry: ClaudePluginList[number]
): Effect.Effect<NativeProviderPluginObservation, NativeAgentProviderFailure> {
  const separator = entry.id.lastIndexOf("@");
  if (separator <= 0 || separator === entry.id.length - 1) {
    return Effect.fail(
      providerFailure("inventory", "ProtocolFailed", "Claude plugin id is not one selector")
    );
  }
  const name = entry.id.slice(0, separator);
  const marketplaceIdentity = entry.id.slice(separator + 1);
  const { scope } = entry;
  return Effect.succeed(
    Object.freeze({
      selector: entry.id,
      marketplaceIdentity,
      name,
      installed: true,
      enabled: entry.enabled ?? null,
      version: entry.version ?? null,
      root: entry.installPath ?? null,
      ...(Value.Check(ClaudePluginRegistrationScopeSchema, scope) ? { scope } : {}),
    })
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
          "Claude native inventory contains duplicate identities"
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
        matches.length === 0
          ? "Claude installed plugin selector is absent"
          : "Claude installed plugin selector is ambiguous"
      )
    );
  }
  return selected.root === null
    ? Effect.fail(
        providerFailure(
          "plugin-files-read",
          "ProtocolFailed",
          "Claude installed plugin omitted its native package root"
        )
      )
    : Effect.succeed(selected.root);
}

function claudeMarketplaceAddArgs(
  kernel: EffectPlatformNodeProviderKernel,
  source: NativeMarketplaceSource
): Effect.Effect<readonly string[], NativeAgentProviderFailure> {
  if (source.kind === "local") {
    return kernel
      .requireLocalDirectory("marketplace-add", source.root)
      .pipe(
        Effect.map((root) =>
          Object.freeze(["plugin", "marketplace", "add", root, "--scope", "user"])
        )
      );
  }
  return requireGitMarketplaceSource(
    "claude",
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
        `${git.repositoryUrl}#${git.revision}`,
        "--scope",
        "user",
        ...(git.sparsePaths.length === 0 ? [] : ["--sparse", ...git.sparsePaths]),
      ])
    )
  );
}

function pluginMutation(
  kernel: EffectPlatformNodeProviderKernel,
  operation: "plugin-install" | "plugin-enable" | "plugin-remove",
  action: "install" | "enable" | "uninstall",
  selector: string
) {
  return kernel.mutation(operation, ["plugin", action, selector, "--scope", "user"]);
}

function requireVersion(stdout: string): Effect.Effect<string, NativeAgentProviderFailure> {
  const version = stdout.trim();
  return version.length > 0 && version.length <= 4_096
    ? Effect.succeed(version)
    : Effect.fail(
        providerFailure("probe", "ProtocolFailed", "Claude version output is empty or oversized")
      );
}

function providerFailure(
  operation: NativeAgentProviderFailure["operation"],
  reason: NativeAgentProviderFailure["reason"],
  detail: string
): NativeAgentProviderFailure {
  return Object.freeze({
    _tag: "NativeAgentProviderFailure",
    provider: "claude",
    operation,
    reason,
    commandPhase: "command-returned",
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
