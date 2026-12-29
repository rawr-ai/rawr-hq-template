import { isDeepStrictEqual } from "node:util";
import { NodeServices } from "@effect/platform-node";
import type {
  ClaudeNativeAgentProviderSession,
  ClaudePluginStagingCheck,
  ClaudePluginUpdateInput,
  NativeAgentProviderFailure,
  NativeAgentProviderResource,
  NativeLocalPluginInput,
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
  ClaudePluginUpdateInputSchema,
  MAX_NATIVE_PROVIDER_PLUGINS,
  NativeProviderInventorySchema,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect, Option } from "effect";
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
    listLocalPlugins: (input: NativeLocalPluginInput) =>
      readLocalPlugins(
        "claude",
        command,
        input,
        { hostUserHome: options.hostUserHome },
        observeLocalClaudePlugins
      ),
    acquire: (input: NativeProviderSessionInput) =>
      acquireEffectPlatformNodeProvider("claude", command, input, {
        hostUserHome: options.hostUserHome,
      }).pipe(
        Effect.map((kernel): ClaudeNativeAgentProviderSession => {
          // A new session or inspection never inherits a previous refresh's staging.
          const staged = new Map<string, StagedPlugin>();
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
            addMarketplace: (source, addOptions, checks = []) =>
              kernel.serialized(
                "marketplace-add",
                Effect.gen(function* () {
                  staged.clear();
                  const validated = yield* requireMarketplaceSource(
                    "claude",
                    "marketplace-add",
                    source
                  );
                  const args = yield* claudeMarketplaceAddArgs(kernel, validated);
                  if (!addOptions && !checks.length)
                    return yield* kernel.mutation("marketplace-add", args);
                  if (!addOptions || validated.kind !== "git") {
                    return yield* refuseRefresh(
                      "Claude marketplace-add guard options apply only to Git marketplace sources"
                    );
                  }
                  const registrations = checks.length
                    ? yield* updateRegistrations(kernel)
                    : undefined;
                  const watched = [];
                  for (const check of checks) {
                    const { update, request } = check;
                    if (
                      !isDeepStrictEqual(update.source, validated) ||
                      !update.selector.endsWith("@" + addOptions.identity) ||
                      request.selector !== update.selector ||
                      !request.verifyCompleteTree
                    ) {
                      return yield* refuseRefresh(
                        "Check the selected Claude marketplace and plugin before refresh."
                      );
                    }
                    yield* requirePluginFilesReadInput("claude", "marketplace-add", request);
                    const destination = yield* guardPluginUpdate(
                      kernel,
                      update,
                      false,
                      undefined,
                      registrations
                    );
                    watched.push({ check, destination });
                  }
                  const result = yield* executeGuardedClaudeGitMarketplaceAdd(
                    kernel,
                    validated,
                    args,
                    addOptions,
                    policyOptions
                  );
                  // Only a directory created during this successful command is eligible.
                  for (const item of watched) {
                    const slot = yield* Effect.result(kernel.fs.lstat(item.destination));
                    if (
                      slot._tag === "Success" &&
                      slot.success.type === "Directory" &&
                      Option.isSome(slot.success.ino)
                    ) {
                      staged.set(item.check.update.selector, {
                        ...item,
                        dev: slot.success.dev,
                        ino: slot.success.ino.value,
                      });
                    }
                  }
                  return result;
                })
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
            inspectPluginUpdates: (updates) =>
              Effect.gen(function* () {
                if (!updates.length) return;
                const refusal = yield* kernel
                  .serialized(
                    "plugin-update",
                    Effect.gen(function* () {
                      for (const update of updates) staged.delete(update.selector);
                      const registrations = yield* updateRegistrations(kernel);
                      for (const update of updates) {
                        const result = yield* Effect.result(
                          guardPluginUpdate(kernel, update, false, undefined, registrations)
                        );
                        if (result._tag === "Failure")
                          return { selector: update.selector, failure: result.failure };
                      }
                    })
                  )
                  .pipe(Effect.mapError((failure) => ({ failure })));
                if (refusal) return yield* Effect.fail(refusal);
              }),
            updatePlugin: (request) =>
              kernel.serialized(
                "plugin-update",
                Effect.gen(function* () {
                  const stage = staged.get(request.selector);
                  staged.delete(request.selector);
                  yield* guardPluginUpdate(kernel, request, true, stage);
                  return yield* kernel.mutation("plugin-update", [
                    "plugin",
                    "update",
                    request.selector,
                    "--scope",
                    "user",
                  ]);
                })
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
    listLocalPlugins: (input: NativeLocalPluginInput) =>
      provider.listLocalPlugins(input).pipe(Effect.provide(NodeServices.layer)),
    acquire: (input) => provider.acquire(input).pipe(Effect.provide(NodeServices.layer)),
  });
}

function observeLocalClaudePlugins(
  kernel: EffectPlatformNodeProviderKernel,
  observations: LocalPluginObservations
) {
  return Effect.gen(function* () {
    const output = yield* kernel.run("inventory", ["plugin", "list", "--json"]);
    if (output.stderr.trim()) observations.issue("ProtocolFailed");
    const rows = yield* decodeProviderJson(
      "claude",
      "inventory",
      Type.Array(Type.Unknown()),
      output.stdout
    );
    if (rows.length === 0 && observations.problems === 0) observations.completed();
    if (rows.length > MAX_NATIVE_PROVIDER_PLUGINS) observations.issue("LimitExceeded");
    for (const entry of rows.slice(0, MAX_NATIVE_PROVIDER_PLUGINS)) {
      if (!Value.Check(ClaudePluginListSchema.items, entry)) {
        observations.issue("ProtocolFailed");
        continue;
      }
      const plugin = yield* normalizePlugin(entry).pipe(
        Effect.catch((error) => {
          observations.issue(error.reason);
          return Effect.succeed(null);
        })
      );
      if (plugin === null) continue;
      // Claude uses @synced for account plugins. A suffix alone does not establish scope.
      const shared = plugin.marketplaceIdentity === "synced";
      const synced = entry.scope === "synced";
      if (synced && !shared) {
        observations.issue("ProtocolFailed");
        continue;
      }
      const marketplace =
        synced || (shared && plugin.scope === undefined) ? null : plugin.marketplaceIdentity;
      observations.register(
        {
          name: plugin.name,
          marketplace,
          origin: synced ? "claude-account" : marketplace === null ? "unknown" : "marketplace",
          scope: synced ? "synced" : (plugin.scope ?? null),
          version: plugin.version,
          enabled: plugin.enabled,
        },
        shared ? entry.id : undefined
      );
    }
  });
}

function claudeInstalledPlugins(kernel: EffectPlatformNodeProviderKernel) {
  return claudeRegistrations(kernel).pipe(Effect.map(({ plugins }) => plugins));
}

function claudeRegistrations(kernel: EffectPlatformNodeProviderKernel) {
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
    return { marketplaces, plugins: Object.freeze([...plugins].sort(bySelector)), pluginRecord };
  });
}

function refuseRefresh(detail: string) {
  return Effect.fail<NativeAgentProviderFailure>({
    ...providerFailure("marketplace-add", "InvalidInput", detail),
    commandPhase: "not-started",
  });
}

function updateRegistrations(kernel: EffectPlatformNodeProviderKernel) {
  return Effect.gen(function* () {
    const help = yield* kernel.run("probe", ["plugin", "update", "--help"]);
    // Read only the choices for --scope. Other options can mention the user.
    const scopes =
      /^[ \t]*(?:-s,\s*)?--scope\s+<scope>\s+Installation scope:\s*([a-z]+(?:,\s*[a-z]+)*)[ \t]*\r?$/mu.exec(
        help.stdout
      )?.[1];
    if (!scopes?.split(/,\s*/u).includes("user")) {
      return yield* Effect.fail(
        providerFailure(
          "plugin-update",
          "InvalidInput",
          "Install a Claude CLI with user-scoped plugin update support and preview again."
        )
      );
    }
    return yield* claudeRegistrations(kernel);
  }).pipe(Effect.mapError((failure) => ({ ...failure, commandPhase: "not-started" as const })));
}

interface StagedPlugin {
  readonly destination: string;
  readonly check: ClaudePluginStagingCheck;
  readonly dev: bigint;
  readonly ino: bigint;
}

/** Check the actual cache layout, including dangling links, without modifying a slot. */
function guardPluginUpdate(
  kernel: EffectPlatformNodeProviderKernel,
  input: ClaudePluginUpdateInput,
  afterRepoint: boolean,
  stage?: StagedPlugin,
  registrations?: Effect.Success<ReturnType<typeof claudeRegistrations>>
): Effect.Effect<string, NativeAgentProviderFailure> {
  const refuse = (detail: string) =>
    Effect.fail({
      ...providerFailure("plugin-update", "InvalidInput", detail),
      commandPhase: "not-started" as const,
    });
  return Effect.gen(function* () {
    if (
      !Value.Check(ClaudePluginUpdateInputSchema, input) ||
      input.installedVersion === input.selectedVersion ||
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(input.selectedVersion)
    ) {
      return yield* refuse(
        "Choose a fresh, distinct Claude plugin patch version with a canonical cache name."
      );
    }
    const { selector, source, installedVersion, selectedVersion } = input;
    const { plugins, marketplaces, pluginRecord } =
      registrations ?? (yield* updateRegistrations(kernel));
    const live = plugins.find((item) => item.selector === selector);
    if (
      !live ||
      live.scope !== "user" ||
      live.version !== installedVersion ||
      pluginRecord.some((row) => row.id === selector && row.readFromFolder != null)
    ) {
      return yield* refuse(
        "Restore a single cached Claude user registration at the observed version and preview again."
      );
    }
    if (live.enabled !== input.installedEnabled) {
      return yield* refuse("Claude plugin enablement changed for " + selector + ". Preview again.");
    }
    const origin = marketplaces.find((m) => m.identity === live.marketplaceIdentity)?.source;
    if (
      origin?.kind !== "git" ||
      origin.repositoryUrl !== source.repositoryUrl ||
      !origin.revision ||
      (afterRepoint && origin.revision !== source.revision)
    ) {
      return yield* refuse(
        "Restore the selected pinned Git marketplace before refreshing the Claude plugin."
      );
    }
    const parent = ["plugins", "cache", live.marketplaceIdentity, live.name];
    const installed = [...parent, installedVersion];
    if (
      !live.root ||
      (yield* kernel.requireInstalledPluginRoot("plugin-update", live.root)) !==
        kernel.homePath(...installed)
    ) {
      return yield* refuse(
        "Verify the Claude user installation uses the native versioned plugin cache."
      );
    }
    for (let i = 1; i <= installed.length; i++) {
      const stat = yield* kernel.fs.lstat(kernel.homePath(...installed.slice(0, i)));
      if (stat.type !== "Directory")
        return yield* refuse("Restore a real directory at every level of the Claude plugin cache.");
    }
    const destination = kernel.homePath(...parent, selectedVersion);
    const slot = yield* Effect.result(kernel.fs.lstat(destination));
    if (stage) {
      if (
        !isDeepStrictEqual(stage.check.update, input) ||
        destination !== stage.destination ||
        slot._tag !== "Success" ||
        slot.success.type !== "Directory" ||
        slot.success.dev !== stage.dev ||
        Option.isNone(slot.success.ino) ||
        slot.success.ino.value !== stage.ino
      ) {
        return yield* refuse(
          "The Claude registration or staged destination changed. Preview again."
        );
      }
      const observed = yield* readPluginFilesAtRoot(kernel, destination, stage.check.request);
      if (!observed.completeTreeMatches || !stage.check.matches(observed)) {
        return yield* refuse(
          "Claude staged different files for " +
            selector +
            ". Publish a fresh plugin patch version."
        );
      }
      return destination;
    }
    if (slot._tag === "Success")
      return yield* refuse(
        "The target Claude cache slot is occupied. Publish the selected files under a fresh plugin patch version."
      );
    if (slot.failure.reason._tag !== "NotFound")
      return yield* refuse("Restore read access to the Claude plugin cache and preview again.");
    return destination;
  }).pipe(
    Effect.mapError(
      (error): NativeAgentProviderFailure =>
        error._tag === "NativeAgentProviderFailure"
          ? { ...error, commandPhase: "not-started" }
          : {
              ...providerFailure(
                "plugin-update",
                "FilesystemFailed",
                "Restore access to the Claude plugin cache and preview again."
              ),
              commandPhase: "not-started",
            }
    )
  );
}

function claudeInventory(
  kernel: EffectPlatformNodeProviderKernel,
  options: NormalizedInventoryOptions
): Effect.Effect<NativeProviderInventory, NativeAgentProviderFailure> {
  return Effect.gen(function* () {
    const {
      marketplaces,
      plugins: orderedPlugins,
      pluginRecord,
    } = yield* claudeRegistrations(kernel);
    const managedMcpServers = yield* kernel.readManagedMcpLedger("inventory");
    const shouldReadClaudeJson = shouldObserveProviderMcpConfig(options, managedMcpServers);
    const mcpServers = shouldReadClaudeJson
      ? yield* readClaudeLiveMcpServers(kernel, "inventory", "not-started")
      : Object.freeze([]);
    if (mcpServers.length) yield* requireUniqueInventory([], [], mcpServers);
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
  const seen = new Set<string>();
  for (const plugin of plugins) {
    if (seen.has(plugin.selector)) {
      return Effect.fail(
        providerFailure(
          "inventory",
          "ProtocolFailed",
          "Claude native inventory contains duplicate identities for " +
            plugin.selector.slice(0, 385) +
            ". Resolve ambiguous scopes before syncing."
        )
      );
    }
    seen.add(plugin.selector);
  }
  return new Set(marketplaces.map((entry) => entry.identity)).size === marketplaces.length &&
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
