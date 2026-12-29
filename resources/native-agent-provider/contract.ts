import type { Effect } from "effect";
import { ReadonlyObject, Refine, type Static, Type } from "typebox";
import { Value } from "typebox/value";

export type {
  AntigravityBundleInputEntry,
  AntigravityBundleProjectionResult,
  AntigravityOmittedMcpServer,
  AntigravityOmittedMcpServerReason,
  AntigravityProjectedEntry,
} from "./antigravity-projection.js";
export {
  boundOmittedMcpServerName,
  projectAntigravityPluginBundle,
  translateAgentMarkdown,
} from "./antigravity-projection.js";

const BoundedTextSchema = Type.String({ minLength: 1, maxLength: 4_096 });
const ProviderDiagnosticPathSchema = Type.String({
  minLength: 1,
  maxLength: 16_384,
  description:
    "Bounded path text observed or rejected by one native provider operation; it need not be canonical.",
});
const CanonicalProviderPathSchema = Refine(
  Type.String({
    minLength: 1,
    maxLength: 16_384,
    description: "Canonical non-root absolute path accepted by a native provider operation.",
  }),
  isCanonicalAbsolutePath,
  () => "Expected a canonical non-root absolute path"
);
const MarketplaceIdentitySchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9_-]*$",
  maxLength: 128,
});
const PluginSelectorSchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9._-]*@[a-z0-9][a-z0-9_-]*$",
  maxLength: 256,
});
const ObservedPluginNameSchema = Type.String({
  pattern: "^[^\\u0000-\\u001f\\u007f@/\\\\]{1,256}$",
  minLength: 1,
  maxLength: 256,
});
const ObservedPluginSelectorSchema = Type.String({
  pattern: "^[^\\u0000-\\u001f\\u007f@/\\\\]{1,256}@[a-z0-9][a-z0-9_-]*$",
  minLength: 3,
  maxLength: 385,
});
const RevisionSchema = Type.String({
  pattern: "^[^\\s#]+$",
  minLength: 1,
  maxLength: 256,
});
const SparsePathSchema = Refine(
  Type.String({ minLength: 1, maxLength: 1_024 }),
  isCanonicalRelativePath,
  () => "Expected one canonical relative POSIX path"
);
const SparsePathsSchema = Type.Unsafe<readonly Static<typeof SparsePathSchema>[]>(
  Refine(
    Type.Array(SparsePathSchema, { maxItems: 64 }),
    isCanonicalDistinctOrder,
    () => "Expected distinct code-unit-sorted sparse paths"
  )
);
const NullablePathSchema = Type.Union([CanonicalProviderPathSchema, Type.Null()]);

/** Admits a canonical provider-reported plugin version string. */
export const PluginVersionSchema = Type.String({
  pattern: "^[0-9A-Za-z][0-9A-Za-z.+_-]*$",
  maxLength: 256,
});

const NullablePluginVersionSchema = Type.Union([PluginVersionSchema, Type.Null()]);
const McpServerIdentitySchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9_-]*$",
  minLength: 1,
  maxLength: 128,
});
const OwnerPluginIdSchema = Type.String({
  pattern: "^[a-z0-9][a-z0-9._-]*$",
  minLength: 1,
  maxLength: 512,
});
/** Admits bounded MCP server names observed in live user-scope provider configuration. */
export const ObservedMcpServerNameSchema = Type.String({
  pattern: "^[^\\u0000-\\u001f\\u007f]+$",
  minLength: 1,
  maxLength: 256,
});

/**
 * Admits credential-free HTTPS Git locators that native marketplace adapters can reproduce exactly.
 * The canonical form prevents provider-specific URL normalization from changing source identity.
 */
export const CanonicalGitRepositoryUrlSchema = Refine(
  Type.String({ minLength: 14, maxLength: 2_048 }),
  isCanonicalHttpsGitUrl,
  () => "Expected a canonical HTTPS Git repository URL"
);

/**
 * Admits credential-free loopback HTTP URLs with an explicit non-default port for host-scoped MCP
 * servers. Canonical formatting keeps native MCP observations comparable across provider homes.
 */
export const CanonicalLoopbackHttpUrlSchema = Refine(
  Type.String({ minLength: 14, maxLength: 2_048 }),
  isCanonicalLoopbackHttpUrl,
  () => "Expected a canonical loopback HTTP URL with an explicit non-default port"
);

/** Identifies one native agent provider supported by the closed resource catalog. */
export const NativeAgentProviderIdSchema = Type.Union(
  [Type.Literal("claude"), Type.Literal("codex"), Type.Literal("antigravity")],
  {
    description: "Identity of one supported native agent provider.",
  }
);

/**
 * Defines the closed operation vocabulary carried through provider execution and diagnostics.
 * Provider kernels and lifecycle consumers use these identifiers to preserve operation ownership.
 */
export const NativeAgentProviderOperationSchema = Type.Union([
  Type.Literal("acquire"),
  Type.Literal("probe"),
  Type.Literal("inventory"),
  Type.Literal("marketplace-add"),
  Type.Literal("marketplace-remove"),
  Type.Literal("plugin-files-read"),
  Type.Literal("plugin-install"),
  Type.Literal("plugin-update"),
  Type.Literal("plugin-enable"),
  Type.Literal("plugin-remove"),
  Type.Literal("mcp-add"),
  Type.Literal("mcp-remove"),
]);

/**
 * Records how far a native command progressed when an operation fails.
 * Lifecycle policy uses this evidence to distinguish safe preflight failures from uncertain
 * mutation outcomes.
 */
export const NativeProviderCommandPhaseSchema = Type.Union([
  Type.Literal("not-started"),
  Type.Literal("started"),
  Type.Literal("command-returned"),
]);

/**
 * Defines provider-neutral mechanical failure categories for native operations.
 * Concrete adapters translate CLI and filesystem errors into this vocabulary before failures
 * cross into the lifecycle service.
 */
export const NativeAgentProviderFailureReasonSchema = Type.Union([
  Type.Literal("InvalidInput"),
  Type.Literal("Missing"),
  Type.Literal("Aliased"),
  Type.Literal("UnsupportedEntry"),
  Type.Literal("LimitExceeded"),
  Type.Literal("CommandFailed"),
  Type.Literal("CommandTimedOut"),
  Type.Literal("InvalidJson"),
  Type.Literal("ProtocolFailed"),
  Type.Literal("FilesystemFailed"),
]);

/**
 * Validates the typed failure envelope shared by native adapters and lifecycle operations.
 * Provider, operation, and command-phase evidence preserve enough context for service-owned
 * classification without leaking vendor exceptions.
 */
export const NativeAgentProviderFailureSchema = Type.Readonly(
  Type.Object(
    {
      _tag: Type.Literal("NativeAgentProviderFailure"),
      provider: NativeAgentProviderIdSchema,
      operation: NativeAgentProviderOperationSchema,
      reason: NativeAgentProviderFailureReasonSchema,
      commandPhase: NativeProviderCommandPhaseSchema,
      path: Type.Optional(ProviderDiagnosticPathSchema),
      detail: BoundedTextSchema,
    },
    { additionalProperties: false }
  )
);

/** Validates the explicit provider home supplied for one acquired native session. */
export const NativeProviderHomeSchema = CanonicalProviderPathSchema;

/** Admits the explicit home and optional disposable-root boundary for one native-provider session. */
export const NativeProviderSessionInputSchema = Type.Readonly(
  Type.Object(
    {
      home: NativeProviderHomeSchema,
      disposableRoot: Type.Optional(CanonicalProviderPathSchema),
    },
    { additionalProperties: false }
  )
);

/** Caps marketplace inventory accepted from one native provider command. */
export const MAX_NATIVE_PROVIDER_MARKETPLACES = 1_024;
/** Caps plugin inventory accepted from one native provider command. */
export const MAX_NATIVE_PROVIDER_PLUGINS = 4_096;
/** Caps the reported selectors for observed missing Codex local catalog sources. */
export const MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES = 512;
/** Caps user-scope MCP server inventory accepted from one native provider observation. */
export const MAX_NATIVE_PROVIDER_MCP_SERVERS = 1_024;

/**
 * Admits optional observation controls for one native inventory read.
 * Callers may skip reading user-scope MCP configuration when neither desired content nor a
 * relevant managed MCP ledger owner requires MCP server observation. Codex can also report
 * user-config plugin selectors for one marketplace, including selectors its catalog omits.
 * Codex and Claude can inspect installed plugin runtime capabilities on request.
 */
export const NativeProviderInventoryOptionsSchema = Type.Readonly(
  Type.Object(
    {
      observeMcpServers: Type.Optional(Type.Boolean()),
      observePluginConfigForMarketplace: Type.Optional(MarketplaceIdentitySchema),
      observeRuntimeCapabilities: Type.Optional(Type.Boolean()),
      runtimeSelectedMarketplace: Type.Optional(MarketplaceIdentitySchema),
      relevantOwnerPluginIds: Type.Optional(
        Type.Readonly(
          Type.Array(OwnerPluginIdSchema, {
            maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
          })
        )
      ),
    },
    { additionalProperties: false }
  )
);

/** Admits an explicit Git marketplace source for native marketplace operations. */
export const NativeGitMarketplaceSourceSchema = Type.Readonly(
  Type.Object(
    {
      kind: Type.Literal("git"),
      repositoryUrl: CanonicalGitRepositoryUrlSchema,
      revision: RevisionSchema,
      sparsePaths: SparsePathsSchema,
    },
    { additionalProperties: false }
  )
);

/**
 * Admits an explicit Git or local source for a native marketplace-add operation.
 * Provider adapters consume this neutral request and own its translation to vendor command
 * arguments.
 */
export const NativeMarketplaceSourceSchema = Type.Union([
  NativeGitMarketplaceSourceSchema,
  Type.Readonly(
    Type.Object(
      {
        kind: Type.Literal("local"),
        root: CanonicalProviderPathSchema,
      },
      { additionalProperties: false }
    )
  ),
]);

/** Input for Claude-only read-only marketplace-add preflight inspection. */
export const ClaudeMarketplaceAddPlanInputSchema = ReadonlyObject(
  Type.Object({
    identity: MarketplaceIdentitySchema,
    source: NativeGitMarketplaceSourceSchema,
    authorizedPreviousRevision: Type.Optional(RevisionSchema),
  }),
  { additionalProperties: false }
);

/** Narrow Claude-only preflight classification for one Git marketplace-add target. */
export const ClaudeMarketplaceAddPlanSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("OrdinaryAdd"),
      policyVisibilityNote: Type.Optional(BoundedTextSchema),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("RotatePinnedUserRef"),
      previousRevision: RevisionSchema,
      policyVisibilityNote: Type.Optional(BoundedTextSchema),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("Blocked"),
      detail: BoundedTextSchema,
      policyVisibilityNote: Type.Optional(BoundedTextSchema),
    }),
    { additionalProperties: false }
  ),
]);

/** Optional guard passed to Claude `addMarketplace` for canonical Git targets. */
export const ClaudeMarketplaceAddOptionsSchema = ReadonlyObject(
  Type.Object({
    identity: MarketplaceIdentitySchema,
    authorizedPreviousRevision: Type.Optional(RevisionSchema),
  }),
  { additionalProperties: false }
);

/**
 * Names the native marketplace and plugin operations a provider may report.
 * The lifecycle service gates optional mutations against this advertised capability vocabulary.
 */
export const NativeProviderCapabilitySchema = Type.Union([
  Type.Literal("marketplace-list"),
  Type.Literal("marketplace-add"),
  Type.Literal("marketplace-remove"),
  Type.Literal("marketplace-update"),
  Type.Literal("plugin-list"),
  Type.Literal("plugin-install"),
  Type.Literal("plugin-enable"),
  Type.Literal("plugin-disable"),
  Type.Literal("plugin-remove"),
  Type.Literal("plugin-update"),
  Type.Literal("mcp-list"),
  Type.Literal("mcp-add"),
  Type.Literal("mcp-remove"),
]);

const CodexNativeProviderCapabilitySchema = Type.Union([
  Type.Literal("marketplace-list"),
  Type.Literal("marketplace-add"),
  Type.Literal("marketplace-remove"),
  Type.Literal("plugin-list"),
  Type.Literal("plugin-install"),
  Type.Literal("plugin-remove"),
  Type.Literal("mcp-list"),
  Type.Literal("mcp-add"),
  Type.Literal("mcp-remove"),
]);

const ClaudeNativeProviderCapabilitySchema = NativeProviderCapabilitySchema;

const AntigravityNativeProviderCapabilitySchema = Type.Union([
  Type.Literal("marketplace-list"),
  Type.Literal("marketplace-add"),
  Type.Literal("marketplace-remove"),
  Type.Literal("plugin-list"),
  Type.Literal("plugin-install"),
  Type.Literal("plugin-enable"),
  Type.Literal("plugin-disable"),
  Type.Literal("plugin-remove"),
  Type.Literal("mcp-add"),
  Type.Literal("mcp-remove"),
]);

const nativeCapabilityProperties = {
  home: CanonicalProviderPathSchema,
  version: BoundedTextSchema,
} as const;

/**
 * Validates provider-discriminated capability evidence returned by session probing.
 * Provider-specific constraints keep lifecycle orchestration from assuming operations an adapter
 * cannot implement.
 */
export const NativeProviderCapabilitiesSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      ...nativeCapabilityProperties,
      provider: Type.Literal("codex"),
      capabilities: Refine(
        Type.Array(CodexNativeProviderCapabilitySchema, { maxItems: 9 }),
        (capabilities) => new Set(capabilities).size === capabilities.length,
        () => "Codex capabilities must be distinct"
      ),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...nativeCapabilityProperties,
      provider: Type.Literal("claude"),
      capabilities: Refine(
        Type.Array(ClaudeNativeProviderCapabilitySchema, { maxItems: 13 }),
        (capabilities) =>
          capabilities.includes("plugin-enable") &&
          new Set(capabilities).size === capabilities.length,
        () => "Claude capabilities must include distinct plugin enablement"
      ),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...nativeCapabilityProperties,
      provider: Type.Literal("antigravity"),
      capabilities: Refine(
        Type.Array(AntigravityNativeProviderCapabilitySchema, { maxItems: 10 }),
        (capabilities) =>
          capabilities.includes("plugin-enable") &&
          new Set(capabilities).size === capabilities.length,
        () => "Antigravity capabilities must include distinct plugin enablement"
      ),
    }),
    { additionalProperties: false }
  ),
]);

/**
 * Describes the source evidence a native provider actually reports for an installed marketplace.
 * Inventory consumers compare these observations with curated intent without treating them as
 * release authority.
 */
export const NativeProviderMarketplaceSourceObservationSchema = Type.Union([
  ReadonlyObject(
    Type.Object(
      {
        kind: Type.Literal("git"),
        repositoryUrl: CanonicalGitRepositoryUrlSchema,
        revision: Type.Union([RevisionSchema, Type.Null()]),
      },
      { additionalProperties: false }
    ),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object(
      {
        kind: Type.Literal("local"),
        root: CanonicalProviderPathSchema,
      },
      { additionalProperties: false }
    ),
    { additionalProperties: false }
  ),
]);

/**
 * Validates one marketplace entry from live native-provider inventory.
 * Its source and installed root remain observations for lifecycle convergence, not desired state.
 */
export const NativeProviderMarketplaceObservationSchema = Type.Readonly(
  Type.Object(
    {
      identity: MarketplaceIdentitySchema,
      source: Type.Union([NativeProviderMarketplaceSourceObservationSchema, Type.Null()]),
      installedRoot: Type.Union([CanonicalProviderPathSchema, Type.Null()]),
    },
    { additionalProperties: false }
  )
);

const NativePluginRuntimeCapabilitySchema = ReadonlyObject(
  Type.Object(
    {
      surface: Type.Union([
        Type.Literal("skill"),
        Type.Literal("agent"),
        Type.Literal("output-style"),
        Type.Literal("hook-loader"),
        Type.Literal("mcp"),
      ]),
      name: BoundedTextSchema,
    },
    { additionalProperties: false }
  )
);

const NativePluginRuntimeHookSchema = ReadonlyObject(
  Type.Object({
    event: Type.String({ minLength: 1, maxLength: 128 }),
    matcher: Type.Union([Type.String({ maxLength: 4_096 }), Type.Null()]),
    actionDigest: Type.Union([
      Type.String({ pattern: "^[0-9a-f]{64}$", maxLength: 64 }),
      Type.Null(),
    ]),
    comparableAcrossPackages: Type.Optional(Type.Literal(true)),
    invocationUnobserved: Type.Optional(
      Type.Union([
        Type.Literal("shell-command"),
        Type.Literal("environment-launcher"),
        Type.Literal("argument-substitution"),
      ])
    ),
  }),
  { additionalProperties: false }
);

const CodexLocalCatalogCacheOverlapSchema = ReadonlyObject(
  Type.Object({
    selector: ObservedPluginSelectorSchema,
    cacheRoot: CanonicalProviderPathSchema,
    sourceRoot: CanonicalProviderPathSchema,
    registration: Type.Literal("unknown"),
  }),
  { additionalProperties: false }
);

/** Names still-declared cache-backed sources observed missing in Codex local catalogs. */
export const CodexMissingLocalCatalogSourcesSchema = Refine(
  ReadonlyObject(
    Type.Object({
      selectors: ReadonlyObject(
        Type.Array(ObservedPluginSelectorSchema, {
          minItems: 1,
          maxItems: MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES,
        })
      ),
      additionalCount: Type.Integer({
        minimum: 0,
        maximum: MAX_NATIVE_PROVIDER_PLUGINS - MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES,
        description: "Additional observed missing sources beyond the returned selectors.",
      }),
    }),
    { additionalProperties: false }
  ),
  ({ selectors, additionalCount }) =>
    selectors.length >= 1 &&
    selectors.length <= MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES &&
    isCanonicalDistinctOrder(selectors) &&
    (additionalCount === 0 || selectors.length === MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES),
  () =>
    `Expected 1 to ${MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES} distinct ordered selectors with omissions counted only at the limit`
);

const CodexLocalCatalogGapSchema = ReadonlyObject(
  Type.Object({
    marketplaceIdentity: MarketplaceIdentitySchema,
    reason: Type.Union([
      Type.Literal("OutsideProviderHome"),
      Type.Literal("CatalogLimit"),
      Type.Literal("MissingCatalog"),
      Type.Literal("UnreadableCatalog"),
      Type.Literal("MalformedCatalog"),
      Type.Literal("UnsupportedLocalSourcePath"),
      Type.Literal("SourceUnavailable"),
      Type.Literal("SourceLimit"),
    ]),
  }),
  { additionalProperties: false }
);

/** Reports native lookup names found in an installed package and gaps in that observation. */
export const NativePluginRuntimeObservationSchema = Type.Readonly(
  Type.Object(
    {
      capabilities: Type.Readonly(
        Type.Unsafe<readonly Static<typeof NativePluginRuntimeCapabilitySchema>[]>(
          Type.Array(NativePluginRuntimeCapabilitySchema)
        )
      ),
      unobserved: Type.Readonly(Type.Unsafe<readonly string[]>(Type.Array(BoundedTextSchema))),
      hooks: Type.Optional(
        ReadonlyObject(Type.Array(NativePluginRuntimeHookSchema, { maxItems: 256 }))
      ),
      hookExecutionTrust: Type.Optional(Type.Literal("unobserved")),
    },
    { additionalProperties: false }
  )
);

/** Claude registration scopes recognized by the release inventory. */
export const ClaudePluginRegistrationScopeSchema = Type.Union([
  Type.Literal("user"),
  Type.Literal("project"),
  Type.Literal("local"),
  Type.Literal("managed"),
]);

/** Local reads have no disposable root or mutation options. */
export const NativeLocalPluginInputSchema = ReadonlyObject(
  Type.Object({ home: NativeProviderHomeSchema }),
  { additionalProperties: false }
);
export type NativeLocalPluginInput = Static<typeof NativeLocalPluginInputSchema>;

/** Caps issues in one local report, including the notice when issues are truncated. */
export const MAX_NATIVE_LOCAL_PLUGIN_ISSUES = 256;

/** Validates the spelling of a reported marketplace name before provider-specific scope checks. */
export const NativeLocalMarketplaceNameSchema = Type.String({
  pattern: "^[A-Za-z0-9_-]+$",
  maxLength: 128,
});
const LocalPluginNameSchema = Type.String({
  pattern: "^[^\\u0000-\\u001f\\u007f-\\u009f\\u2028-\\u202e\\u2066-\\u2069@/\\\\]{1,256}$",
  minLength: 1,
  maxLength: 256,
});
const LocalMarketplaceSchema = Type.Union([NativeLocalMarketplaceNameSchema, Type.Null()]);

const LocalCodexEvidenceSchema = ReadonlyObject(
  Type.Object({
    preference: Type.Union([
      Type.Literal("enabled"),
      Type.Literal("disabled"),
      Type.Literal("unset"),
      Type.Null(),
    ]),
    pluginSource: Type.Union([
      Type.Literal("local-directory"),
      Type.Literal("local-missing"),
      Type.Literal("git"),
      Type.Literal("git-subdir"),
      Type.Literal("npm"),
      Type.Null(),
    ]),
  }),
  { additionalProperties: false }
);

/** Facts reported by a native list. Version does not attest to installed bytes. */
export const NativeLocalPluginRegistrationSchema = ReadonlyObject(
  Type.Object({
    name: LocalPluginNameSchema,
    marketplace: LocalMarketplaceSchema,
    origin: Type.Union([
      Type.Literal("marketplace"),
      Type.Literal("claude-account"),
      Type.Literal("imported-claude-code"),
      Type.Literal("imported-gemini-cli"),
      Type.Literal("unmanaged-local"),
      Type.Literal("unknown"),
    ]),
    scope: Type.Union([ClaudePluginRegistrationScopeSchema, Type.Literal("synced"), Type.Null()]),
    codex: Type.Optional(LocalCodexEvidenceSchema),
    version: NullablePluginVersionSchema,
    enabled: Type.Union([Type.Boolean(), Type.Null()]),
  }),
  { additionalProperties: false }
);
export type NativeLocalPluginRegistration = Static<typeof NativeLocalPluginRegistrationSchema>;

/** Only validated identifiers and fixed codes may cross the local inspection boundary. */
export const NativeLocalPluginIssueSchema = ReadonlyObject(
  Type.Object({
    code: Type.Union([
      NativeAgentProviderFailureReasonSchema,
      Type.Literal("Duplicate"),
      Type.Literal("ConfigurationChanged"),
      Type.Literal("ConfigurationOnly"),
      Type.Literal("MissingSource"),
      Type.Literal("Uninitialized"),
    ]),
    marketplace: LocalMarketplaceSchema,
    name: Type.Union([LocalPluginNameSchema, Type.Null()]),
  }),
  { additionalProperties: false }
);
export type NativeLocalPluginIssue = Static<typeof NativeLocalPluginIssueSchema>;

/** Local observations cannot stand in for full release inventory or active session state. */
export const NativeLocalPluginListSchema = ReadonlyObject(
  Type.Object({
    provider: NativeAgentProviderIdSchema,
    scope: Type.Literal("local"),
    remote: Type.Literal("not-checked"),
    coverage: Type.Union([
      Type.Literal("complete"),
      Type.Literal("partial"),
      Type.Literal("unavailable"),
    ]),
    marketplaces: Type.Readonly(
      Type.Array(NativeLocalMarketplaceNameSchema, { maxItems: MAX_NATIVE_PROVIDER_MARKETPLACES })
    ),
    registrations: Type.Readonly(
      Type.Array(NativeLocalPluginRegistrationSchema, { maxItems: MAX_NATIVE_PROVIDER_PLUGINS })
    ),
    issues: Type.Readonly(
      Type.Array(NativeLocalPluginIssueSchema, { maxItems: MAX_NATIVE_LOCAL_PLUGIN_ISSUES })
    ),
  }),
  { additionalProperties: false }
);
export type NativeLocalPluginList = Static<typeof NativeLocalPluginListSchema>;

/**
 * Validates one plugin entry from live native-provider inventory.
 * Installation, enablement, version, and root evidence feed status, sync, and disposable test
 * decisions owned by the lifecycle service.
 */
export const NativeProviderPluginObservationSchema = Type.Readonly(
  Type.Object(
    {
      selector: ObservedPluginSelectorSchema,
      marketplaceIdentity: MarketplaceIdentitySchema,
      name: ObservedPluginNameSchema,
      installed: Type.Boolean(),
      enabled: Type.Union([Type.Boolean(), Type.Null()]),
      version: NullablePluginVersionSchema,
      root: NullablePathSchema,
      scope: Type.Optional(ClaudePluginRegistrationScopeSchema),
      runtime: Type.Optional(NativePluginRuntimeObservationSchema),
      localMarketplaceCacheOverlap: Type.Optional(
        ReadonlyObject(
          Type.Object({
            cacheRoot: CanonicalProviderPathSchema,
            sourceRoot: CanonicalProviderPathSchema,
          }),
          {
            additionalProperties: false,
            description:
              "A Codex local marketplace source within this installed plugin's cache base.",
          }
        )
      ),
    },
    { additionalProperties: false }
  )
);

/**
 * Validates one user-scope MCP server entry from live native-provider inventory.
 * Transport, URL, and enablement feed collision safety and host-scoped HTTP MCP convergence
 * while preserving unmanaged foreign entries in the explicit home.
 */
export const NativeProviderMcpServerObservationSchema = Type.Readonly(
  Type.Object(
    {
      name: ObservedMcpServerNameSchema,
      transport: Type.Union([Type.Literal("http"), Type.Literal("other")]),
      url: Type.Union([BoundedTextSchema, Type.Null()]),
      enabled: Type.Union([Type.Boolean(), Type.Null()]),
    },
    { additionalProperties: false }
  )
);

/**
 * Validates one Habitat-managed host-scoped HTTP MCP ownership record persisted in
 * `<home>/.habitat-host-mcp-ledger.json` (or `<geminiRoot>/config/.habitat-host-mcp-ledger.json`
 * on Antigravity) outside installed plugin directories.
 */
export const NativeManagedMcpServerRecordSchema = Type.Readonly(
  Type.Object(
    {
      name: McpServerIdentitySchema,
      url: CanonicalLoopbackHttpUrlSchema,
      ownerPluginId: OwnerPluginIdSchema,
    },
    { additionalProperties: false }
  )
);

/**
 * Validates a complete, canonically ordered native-provider inventory snapshot.
 * Stable ordering and distinct identities make provider observations deterministic for lifecycle
 * comparison and diagnostics.
 */
export const NativeProviderInventorySchema = Refine(
  Type.Readonly(
    Type.Object(
      {
        provider: NativeAgentProviderIdSchema,
        marketplaces: Type.Readonly(
          Type.Array(NativeProviderMarketplaceObservationSchema, {
            maxItems: MAX_NATIVE_PROVIDER_MARKETPLACES,
          })
        ),
        plugins: Type.Readonly(
          Type.Array(NativeProviderPluginObservationSchema, {
            maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
          })
        ),
        runtimeCapabilitiesScope: Type.Optional(
          Type.Literal("provider-home", {
            description: "The native runtime view from the provider home's working directory.",
          })
        ),
        antigravityHomeState: Type.Optional(Type.Literal("Uninitialized")),
        localMarketplaceCatalogCacheOverlaps: Type.Optional(
          ReadonlyObject(
            Type.Array(CodexLocalCatalogCacheOverlapSchema, {
              maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
            }),
            {
              description:
                "Codex catalog sources in the matching cache base with no installed row.",
            }
          )
        ),
        codexMissingLocalCatalogSources: Type.Optional(CodexMissingLocalCatalogSourcesSchema),
        codexLocalCatalogGaps: Type.Optional(
          ReadonlyObject(
            Type.Array(CodexLocalCatalogGapSchema, {
              maxItems: 8 * MAX_NATIVE_PROVIDER_MARKETPLACES,
            }),
            { description: "Limits on evidence from the relevant Codex local catalogs." }
          )
        ),
        codexSkillOverrides: Type.Optional(
          ReadonlyObject(
            Type.Object({
              names: ReadonlyObject(
                Type.Array(BoundedTextSchema, { maxItems: MAX_NATIVE_PROVIDER_PLUGINS })
              ),
              hasPaths: Type.Boolean(),
              selectors: Type.Optional(
                ReadonlyObject(
                  Type.Array(ObservedPluginSelectorSchema, {
                    maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
                  })
                )
              ),
              unobserved: Type.Optional(
                ReadonlyObject(
                  Type.Array(
                    Type.Union([
                      Type.Literal("MalformedConfig"),
                      Type.Literal("UnreadableConfig"),
                      Type.Literal("UnsupportedSkillOverrides"),
                    ]),
                    { minItems: 1, maxItems: 3 }
                  )
                )
              ),
            }),
            {
              additionalProperties: false,
              description:
                "Obstruction evidence from Codex user-home skills.config. An absent value or explicit gaps leave the override view unknown.",
            }
          )
        ),
        pluginConfig: Type.Optional(
          Type.Readonly(
            Type.Object(
              {
                marketplaceIdentity: MarketplaceIdentitySchema,
                selectors: Type.Readonly(
                  Type.Array(ObservedPluginSelectorSchema, {
                    maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
                  })
                ),
                disabledSelectors: Type.Optional(
                  Type.Readonly(
                    Type.Array(ObservedPluginSelectorSchema, {
                      maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
                      description: "Configured selectors with an explicit enabled = false.",
                    })
                  )
                ),
              },
              { additionalProperties: false }
            )
          )
        ),
        mcpServers: Type.Readonly(
          Type.Array(NativeProviderMcpServerObservationSchema, {
            maxItems: MAX_NATIVE_PROVIDER_MCP_SERVERS,
          })
        ),
        managedMcpServers: Type.Readonly(
          Type.Array(NativeManagedMcpServerRecordSchema, {
            maxItems: MAX_NATIVE_PROVIDER_MCP_SERVERS,
          })
        ),
      },
      { additionalProperties: false }
    )
  ),
  (inventory) => {
    const {
      pluginConfig,
      localMarketplaceCatalogCacheOverlaps,
      codexLocalCatalogGaps,
      codexMissingLocalCatalogSources,
      codexSkillOverrides,
      antigravityHomeState,
    } = inventory;
    return (
      isCanonicalDistinctOrder(inventory.marketplaces.map((marketplace) => marketplace.identity)) &&
      isCanonicalDistinctOrder(inventory.plugins.map((plugin) => plugin.selector)) &&
      (antigravityHomeState === undefined ||
        (inventory.provider === "antigravity" &&
          inventory.marketplaces.length === 0 &&
          inventory.plugins.length === 0 &&
          inventory.mcpServers.length === 0 &&
          inventory.managedMcpServers.length === 0)) &&
      (localMarketplaceCatalogCacheOverlaps === undefined ||
        (inventory.provider === "codex" &&
          isCanonicalDistinctOrder(
            localMarketplaceCatalogCacheOverlaps.map((source) => source.selector)
          ))) &&
      (codexMissingLocalCatalogSources === undefined || inventory.provider === "codex") &&
      (codexLocalCatalogGaps === undefined ||
        (inventory.provider === "codex" &&
          isCanonicalDistinctOrder(
            codexLocalCatalogGaps.map((gap) => `${gap.marketplaceIdentity}\0${gap.reason}`)
          ))) &&
      (codexSkillOverrides === undefined ||
        (inventory.provider === "codex" &&
          isCanonicalDistinctOrder(codexSkillOverrides.names) &&
          (codexSkillOverrides.selectors === undefined ||
            isCanonicalDistinctOrder(codexSkillOverrides.selectors)))) &&
      (pluginConfig === undefined ||
        (isCanonicalDistinctOrder(pluginConfig.selectors) &&
          pluginConfig.selectors.every(
            (selector) =>
              selector.slice(selector.indexOf("@") + 1) === pluginConfig.marketplaceIdentity
          ) &&
          (pluginConfig.disabledSelectors === undefined ||
            (isCanonicalDistinctOrder(pluginConfig.disabledSelectors) &&
              pluginConfig.disabledSelectors.every((selector) =>
                pluginConfig.selectors.includes(selector)
              ))))) &&
      isCanonicalDistinctOrder(inventory.mcpServers.map((server) => server.name)) &&
      isCanonicalDistinctOrder(inventory.managedMcpServers.map((server) => server.name))
    );
  },
  () =>
    "Expected canonical distinct marketplace identities, scoped plugin selectors, MCP server names, and managed MCP server names"
);

/**
 * Admits the marketplace identity for one explicit native removal.
 * The narrow request prevents mutation adapters from receiving unrelated lifecycle state.
 */
export const NativeProviderMarketplaceIdentityInputSchema = Type.Readonly(
  Type.Object({ identity: MarketplaceIdentitySchema }, { additionalProperties: false })
);

/**
 * Admits the canonical plugin selector used by native install, enable, and removal operations.
 * Provider adapters translate this shared selector into their vendor-specific commands.
 */
export const NativeProviderPluginSelectorInputSchema = Type.Readonly(
  Type.Object({ selector: PluginSelectorSchema }, { additionalProperties: false })
);

/** A retained user registration and the selected Git plugin version. */
export const ClaudePluginUpdateInputSchema = ReadonlyObject(
  Type.Object({
    selector: PluginSelectorSchema,
    source: NativeGitMarketplaceSourceSchema,
    installedVersion: PluginVersionSchema,
    installedEnabled: Type.Union([Type.Boolean(), Type.Null()]),
    selectedVersion: PluginVersionSchema,
  }),
  { additionalProperties: false }
);

export type ClaudePluginUpdateInput = Static<typeof ClaudePluginUpdateInputSchema>;

/**
 * Admits the canonical server name, loopback HTTP URL, and owning plugin identity for one native
 * MCP add operation. Provider adapters record ownership in `<home>/.habitat-host-mcp-ledger.json`
 * (or `<geminiRoot>/config/.habitat-host-mcp-ledger.json` on Antigravity) before running their
 * user-scoped HTTP MCP command.
 */
export const NativeProviderMcpServerAddInputSchema = Type.Readonly(
  Type.Object(
    {
      name: McpServerIdentitySchema,
      url: CanonicalLoopbackHttpUrlSchema,
      ownerPluginId: OwnerPluginIdSchema,
    },
    { additionalProperties: false }
  )
);

/**
 * Admits the canonical server name for one explicit native MCP removal operation.
 * The narrow request prevents adapters from receiving unrelated lifecycle state.
 */
export const NativeProviderMcpServerRemoveInputSchema = Type.Readonly(
  Type.Object({ name: McpServerIdentitySchema }, { additionalProperties: false })
);

/** Caps the number of installed plugin files observed in one provider request. */
export const MAX_NATIVE_PROVIDER_PLUGIN_FILES = 16_384;
/** Caps the bytes admitted for any single installed plugin file. */
export const MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES = 64 * 1_024 * 1_024;
/** Caps aggregate requested plugin-file bytes to bound one provider observation. */
export const MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES = 64 * 1_024 * 1_024;
const MAX_NATIVE_PROVIDER_PLUGIN_FILE_BASE64_LENGTH =
  4 * Math.ceil(MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES / 3);

/**
 * Admits one canonical relative file path and caller-selected byte ceiling.
 * Native sessions use this request to inspect installed content without granting unbounded
 * filesystem reads.
 */
export const NativeProviderPluginFileRequestSchema = Type.Readonly(
  Type.Object(
    {
      relativePath: Refine(
        Type.String({ minLength: 1, maxLength: 1_024 }),
        isCanonicalRelativePath,
        () => "Expected one canonical relative POSIX file path"
      ),
      mode: Type.Optional(Type.Union([Type.Literal("0644"), Type.Literal("0755")])),
      maxBytes: Type.Integer({
        minimum: 0,
        maximum: MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES,
      }),
    },
    { additionalProperties: false }
  )
);

/**
 * Validates a deterministic, aggregate-bounded batch of installed plugin file reads.
 * Canonical ordering lets providers return results that lifecycle comparison can match by
 * position without reinterpreting paths. A complete-tree request also supplies each
 * expected file mode so the adapter can compare directory membership and executable bits.
 */
export const NativeProviderPluginFilesReadInputSchema = Refine(
  Type.Readonly(
    Type.Object(
      {
        selector: PluginSelectorSchema,
        verifyCompleteTree: Type.Optional(Type.Literal(true)),
        files: Type.Unsafe<readonly Static<typeof NativeProviderPluginFileRequestSchema>[]>(
          Type.Array(NativeProviderPluginFileRequestSchema, {
            minItems: 1,
            maxItems: MAX_NATIVE_PROVIDER_PLUGIN_FILES,
          })
        ),
      },
      { additionalProperties: false }
    )
  ),
  hasBoundedDistinctFileRequests,
  () => "Expected distinct plugin files in canonical order within the batch byte limit"
);

/**
 * Carries one successfully read installed plugin file across the resource boundary.
 * Base64 content preserves exact bytes for lifecycle verification while remaining schema-safe.
 */
export const NativeProviderPluginFileReadSchema = Type.Readonly(
  Type.Object(
    {
      kind: Type.Literal("Read"),
      mode: Type.Optional(Type.Union([Type.Literal("0644"), Type.Literal("0755")])),
      relativePath: SparsePathSchema,
      byteLength: Type.Integer({
        minimum: 0,
        maximum: MAX_NATIVE_PROVIDER_PLUGIN_FILE_BYTES,
      }),
      contentBase64: Type.String({ maxLength: MAX_NATIVE_PROVIDER_PLUGIN_FILE_BASE64_LENGTH }),
    },
    { additionalProperties: false }
  )
);

/**
 * Reports that an explicitly requested installed plugin file was absent.
 * Missing files remain ordinary observation results so lifecycle policy can classify drift.
 */
export const NativeProviderPluginFileMissingSchema = Type.Readonly(
  Type.Object(
    {
      kind: Type.Literal("Missing"),
      relativePath: SparsePathSchema,
    },
    { additionalProperties: false }
  )
);

/**
 * Reports that an installed plugin file exceeded its caller-selected read bound.
 * The provider preserves this evidence without allocating or returning the oversized content.
 */
export const NativeProviderPluginFileTooLargeSchema = Type.Readonly(
  Type.Object(
    {
      kind: Type.Literal("TooLarge"),
      relativePath: SparsePathSchema,
    },
    { additionalProperties: false }
  )
);

/**
 * Unifies read, missing, and bounded-too-large outcomes for one requested plugin file.
 * Native sessions return this closed result set to lifecycle verification.
 */
export const NativeProviderPluginFileObservationSchema = Type.Union([
  NativeProviderPluginFileReadSchema,
  NativeProviderPluginFileMissingSchema,
  NativeProviderPluginFileTooLargeSchema,
]);

/**
 * Validates a bounded, canonically ordered set of distinct file observations for one plugin.
 * Service policy separately correlates observations with requested paths and verifies bytes.
 * For a complete-tree request the adapter also reports agreement on paths and modes.
 */
export const NativeProviderPluginFilesSchema = Refine(
  Type.Readonly(
    Type.Object(
      {
        selector: PluginSelectorSchema,
        completeTreeMatches: Type.Optional(Type.Boolean()),
        files: Type.Unsafe<readonly Static<typeof NativeProviderPluginFileObservationSchema>[]>(
          Type.Array(NativeProviderPluginFileObservationSchema, {
            minItems: 1,
            maxItems: MAX_NATIVE_PROVIDER_PLUGIN_FILES,
          })
        ),
      },
      { additionalProperties: false }
    )
  ),
  (input) => isCanonicalDistinctOrder(input.files.map((file) => file.relativePath)),
  () => "Expected one canonical observation per plugin file"
);

/**
 * Validates one aggregate-bounded read of several installed plugins' files.
 * A provider resolves every listed plugin from one fresh native listing, so the listing cost
 * does not grow with the number of plugins. Each plugin keeps its own point-addressed request.
 */
export const NativeProviderPluginFileBatchesReadInputSchema = Refine(
  Type.Readonly(
    Type.Object(
      {
        plugins: Type.Unsafe<readonly Static<typeof NativeProviderPluginFilesReadInputSchema>[]>(
          Type.Array(NativeProviderPluginFilesReadInputSchema, {
            minItems: 1,
            maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
          })
        ),
      },
      { additionalProperties: false }
    )
  ),
  hasBoundedDistinctPluginFileBatches,
  () => "Expected distinct plugin selectors within the aggregate file-count and byte limits"
);

/**
 * Reports one plugin of a multi-plugin read whose files could not be observed.
 * The failure stays local to that plugin so the remaining plugins keep their observations.
 */
export const NativeProviderPluginFilesUnavailableSchema = Type.Readonly(
  Type.Object(
    {
      kind: Type.Literal("Unavailable"),
      selector: PluginSelectorSchema,
      reason: NativeAgentProviderFailureReasonSchema,
      detail: BoundedTextSchema,
    },
    { additionalProperties: false }
  )
);

/** Carries the file observations of one plugin of a multi-plugin read. */
export const NativeProviderPluginFilesObservedSchema = Type.Readonly(
  Type.Object(
    {
      kind: Type.Literal("Observed"),
      observation: NativeProviderPluginFilesSchema,
    },
    { additionalProperties: false }
  )
);

/**
 * Validates one outcome per requested plugin, in request order.
 * Service policy separately correlates each outcome with its requested selector.
 */
export const NativeProviderPluginFileBatchesSchema = Type.Readonly(
  Type.Object(
    {
      plugins: Type.Unsafe<
        readonly (
          | Static<typeof NativeProviderPluginFilesObservedSchema>
          | Static<typeof NativeProviderPluginFilesUnavailableSchema>
        )[]
      >(
        Type.Array(
          Type.Union([
            NativeProviderPluginFilesObservedSchema,
            NativeProviderPluginFilesUnavailableSchema,
          ]),
          { minItems: 1, maxItems: MAX_NATIVE_PROVIDER_PLUGINS }
        )
      ),
    },
    { additionalProperties: false }
  )
);

/**
 * Records that a native provider command returned for a specific operation.
 * Lifecycle policy interprets the operation and combines this result with fresh inventory.
 */
export const NativeProviderMutationResultSchema = Type.Readonly(
  Type.Object(
    {
      provider: NativeAgentProviderIdSchema,
      operation: NativeAgentProviderOperationSchema,
      commandPhase: Type.Literal("command-returned"),
    },
    { additionalProperties: false }
  )
);

export type NativeAgentProviderId = Static<typeof NativeAgentProviderIdSchema>;
export type NativeAgentProviderOperation = Static<typeof NativeAgentProviderOperationSchema>;
export type NativeProviderCommandPhase = Static<typeof NativeProviderCommandPhaseSchema>;
export type NativeAgentProviderFailureReason = Static<
  typeof NativeAgentProviderFailureReasonSchema
>;
export type NativeAgentProviderFailure = Static<typeof NativeAgentProviderFailureSchema>;
export type NativeProviderSessionInput = Static<typeof NativeProviderSessionInputSchema>;
export type NativeProviderInventoryOptions = Static<typeof NativeProviderInventoryOptionsSchema>;
export type NativeGitMarketplaceSource = Static<typeof NativeGitMarketplaceSourceSchema>;
export type NativeMarketplaceSource = Static<typeof NativeMarketplaceSourceSchema>;
export type ClaudeMarketplaceAddPlanInput = Static<typeof ClaudeMarketplaceAddPlanInputSchema>;
export type ClaudeMarketplaceAddPlan = Static<typeof ClaudeMarketplaceAddPlanSchema>;
export type ClaudeMarketplaceAddOptions = Static<typeof ClaudeMarketplaceAddOptionsSchema>;
export type NativeProviderCapability = Static<typeof NativeProviderCapabilitySchema>;
export type NativeProviderCapabilities = Static<typeof NativeProviderCapabilitiesSchema>;
export type NativeProviderMarketplaceSourceObservation = Static<
  typeof NativeProviderMarketplaceSourceObservationSchema
>;
export type NativeProviderMarketplaceObservation = Static<
  typeof NativeProviderMarketplaceObservationSchema
>;
export type NativeProviderPluginObservation = Static<typeof NativeProviderPluginObservationSchema>;
export type NativePluginRuntimeCapability = Static<typeof NativePluginRuntimeCapabilitySchema>;
export type NativePluginRuntimeHook = Static<typeof NativePluginRuntimeHookSchema>;
export type NativePluginRuntimeObservation = Static<typeof NativePluginRuntimeObservationSchema>;
export type NativeProviderMcpServerObservation = Static<
  typeof NativeProviderMcpServerObservationSchema
>;
export type NativeManagedMcpServerRecord = Static<typeof NativeManagedMcpServerRecordSchema>;
export type NativeProviderInventory = Static<typeof NativeProviderInventorySchema>;
export type NativeProviderMarketplaceIdentityInput = Static<
  typeof NativeProviderMarketplaceIdentityInputSchema
>;
export type NativeProviderPluginSelectorInput = Static<
  typeof NativeProviderPluginSelectorInputSchema
>;
export type NativeProviderMcpServerAddInput = Static<typeof NativeProviderMcpServerAddInputSchema>;
export type NativeProviderMcpServerRemoveInput = Static<
  typeof NativeProviderMcpServerRemoveInputSchema
>;
export type NativeProviderPluginFileRequest = Static<typeof NativeProviderPluginFileRequestSchema>;
export type NativeProviderPluginFilesReadInput = Static<
  typeof NativeProviderPluginFilesReadInputSchema
>;
export type NativeProviderPluginFileRead = Static<typeof NativeProviderPluginFileReadSchema>;
export type NativeProviderPluginFileMissing = Static<typeof NativeProviderPluginFileMissingSchema>;
export type NativeProviderPluginFileTooLarge = Static<
  typeof NativeProviderPluginFileTooLargeSchema
>;
export type NativeProviderPluginFileObservation = Static<
  typeof NativeProviderPluginFileObservationSchema
>;
export type NativeProviderPluginFiles = Static<typeof NativeProviderPluginFilesSchema>;
export type NativeProviderPluginFileBatchesReadInput = Static<
  typeof NativeProviderPluginFileBatchesReadInputSchema
>;
export type NativeProviderPluginFilesUnavailable = Static<
  typeof NativeProviderPluginFilesUnavailableSchema
>;
export type NativeProviderPluginFileBatches = Static<typeof NativeProviderPluginFileBatchesSchema>;
export type NativeProviderMutationResult = Static<typeof NativeProviderMutationResultSchema>;

function isCanonicalAbsolutePath(value: string): boolean {
  return (
    value.startsWith("/") &&
    value !== "/" &&
    !value.endsWith("/") &&
    !value.includes("//") &&
    !value.includes("\\") &&
    !/[\u0000-\u001f\u007f]/u.test(value) &&
    value
      .split("/")
      .slice(1)
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

function isCanonicalHttpsGitUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.port === "" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    parsed.hostname === parsed.hostname.toLowerCase() &&
    parsed.pathname.startsWith("/") &&
    parsed.pathname.endsWith(".git") &&
    parsed.toString() === value
  );
}

function isCanonicalLoopbackHttpUrl(value: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  const port = parsed.port === "" ? Number.NaN : Number(parsed.port);
  return (
    parsed.protocol === "http:" &&
    (parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "localhost" ||
      parsed.hostname === "[::1]") &&
    parsed.port !== "" &&
    Number.isSafeInteger(port) &&
    port >= 1 &&
    port <= 65_535 &&
    port !== 80 &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    parsed.pathname.startsWith("/") &&
    parsed.toString() === value
  );
}

/**
 * Narrows an unknown provider error to the resource's canonical failure envelope.
 * Provider tests and boundary adapters use this guard before relying on operation and
 * command-phase evidence.
 *
 * @param input - The unknown value crossing the native-provider boundary.
 * @returns Whether the value satisfies the complete failure contract.
 */
export function isNativeAgentProviderFailure(input: unknown): input is NativeAgentProviderFailure {
  return Value.Check(NativeAgentProviderFailureSchema, input);
}

export type NativeAgentProviderSessionBase = Readonly<{
  provider: NativeAgentProviderId;
  home: string;
  probe: () => Effect.Effect<NativeProviderCapabilities, NativeAgentProviderFailure>;
  inventory: (
    options?: NativeProviderInventoryOptions
  ) => Effect.Effect<NativeProviderInventory, NativeAgentProviderFailure>;
  readPluginFiles: (
    input: NativeProviderPluginFilesReadInput
  ) => Effect.Effect<NativeProviderPluginFiles, NativeAgentProviderFailure>;
  /**
   * Reads several installed plugins' files against one fresh native listing.
   * A listing failure fails the whole read; a failure confined to one plugin is reported as
   * that plugin's `Unavailable` outcome.
   */
  readPluginFileBatches: (
    input: NativeProviderPluginFileBatchesReadInput
  ) => Effect.Effect<NativeProviderPluginFileBatches, NativeAgentProviderFailure>;
  addMarketplace: (
    source: NativeMarketplaceSource
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  removeMarketplace: (
    input: NativeProviderMarketplaceIdentityInput
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  installPlugin: (
    input: NativeProviderPluginSelectorInput
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  removePlugin: (
    input: NativeProviderPluginSelectorInput
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  addMcpServer: (
    input: NativeProviderMcpServerAddInput
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  removeMcpServer: (
    input: NativeProviderMcpServerRemoveInput
  ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
}>;

export type CodexNativeAgentProviderSession = NativeAgentProviderSessionBase &
  Readonly<{ provider: "codex" }>;

/** Selected files and the caller's pure byte comparison for one retained user plugin. */
export interface ClaudePluginStagingCheck {
  readonly update: ClaudePluginUpdateInput;
  readonly request: NativeProviderPluginFilesReadInput;
  readonly matches: (observed: NativeProviderPluginFiles) => boolean;
}

export type ClaudeNativeAgentProviderSession = Omit<
  NativeAgentProviderSessionBase,
  "addMarketplace"
> &
  Readonly<{
    provider: "claude";
    /** One fresh snapshot. A selector identifies a member-specific refusal. */
    inspectPluginUpdates: (
      updates: readonly ClaudePluginUpdateInput[]
    ) => Effect.Effect<void, Readonly<{ selector?: string; failure: NativeAgentProviderFailure }>>;
    updatePlugin: (
      input: ClaudePluginUpdateInput
    ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
    inspectMarketplaceAdd?: (
      input: ClaudeMarketplaceAddPlanInput
    ) => Effect.Effect<ClaudeMarketplaceAddPlan, NativeAgentProviderFailure>;
    addMarketplace: (
      source: NativeMarketplaceSource,
      options?: ClaudeMarketplaceAddOptions,
      staging?: readonly ClaudePluginStagingCheck[]
    ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
    enablePlugin: (
      input: NativeProviderPluginSelectorInput
    ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  }>;

export type AntigravityNativeAgentProviderSession = NativeAgentProviderSessionBase &
  Readonly<{
    provider: "antigravity";
    enablePlugin: (
      input: NativeProviderPluginSelectorInput
    ) => Effect.Effect<NativeProviderMutationResult, NativeAgentProviderFailure>;
  }>;

/** Provider-discriminated session returned by the closed native resource catalog. */
export type NativeAgentProviderSession =
  | CodexNativeAgentProviderSession
  | ClaudeNativeAgentProviderSession
  | AntigravityNativeAgentProviderSession;

/**
 * Acquires a provider-specific session while preserving the provider's required
 * runtime environment in the Effect requirement channel.
 */
export type NativeAgentProviderResource<Session, R = never> = Readonly<{
  listLocalPlugins: (
    input: NativeLocalPluginInput
  ) => Effect.Effect<NativeLocalPluginList, NativeAgentProviderFailure, R>;
  acquire: (
    input: NativeProviderSessionInput
  ) => Effect.Effect<Session, NativeAgentProviderFailure, R>;
}>;

/** Local process identity used to attribute a separately collected Codex observation. */
export type CodexSkillDiscoveryScope = Readonly<{ host: string; userHome: string }>;

export type CodexNativeAgentProviderResource<R = never> = NativeAgentProviderResource<
  CodexNativeAgentProviderSession,
  R
> &
  Readonly<{
    /** Observe the selected home using the host's qualified write guard. Mutations fail before starting. */
    acquireReadOnly?: (
      input: NativeProviderSessionInput
    ) => Effect.Effect<CodexNativeAgentProviderSession, NativeAgentProviderFailure, R>;
    readSkillDiscoveryScope?: () => Effect.Effect<CodexSkillDiscoveryScope>;
  }>;

/**
 * Closed app-supplied catalog of ready native provider resources.
 *
 * @remarks
 * All ordinary command adapters remain structurally present. Command
 * reachability failures stay provider-discriminated rather than producing a
 * partial map.
 */
export type NativeAgentProviderResources = Readonly<{
  codex: CodexNativeAgentProviderResource;
  claude: NativeAgentProviderResource<ClaudeNativeAgentProviderSession, never>;
  antigravity: NativeAgentProviderResource<AntigravityNativeAgentProviderSession, never>;
}>;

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

function isCanonicalDistinctOrder(values: readonly string[]): boolean {
  for (let index = 1; index < values.length; index += 1) {
    if (values[index - 1]! >= values[index]!) return false;
  }
  return true;
}

function hasBoundedDistinctPluginFileBatches(
  input: Readonly<{
    plugins: readonly Readonly<{
      selector: string;
      files: readonly Readonly<{ maxBytes: number }>[];
    }>[];
  }>
): boolean {
  let files = 0;
  let bytes = 0;
  for (const plugin of input.plugins) {
    files += plugin.files.length;
    for (const file of plugin.files) bytes += file.maxBytes;
  }
  return (
    new Set(input.plugins.map((plugin) => plugin.selector)).size === input.plugins.length &&
    files <= MAX_NATIVE_PROVIDER_PLUGIN_FILES &&
    bytes <= MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES
  );
}

function hasBoundedDistinctFileRequests(
  input: Readonly<{
    verifyCompleteTree?: true;
    files: readonly Readonly<{ relativePath: string; maxBytes: number; mode?: string }>[];
  }>
): boolean {
  return (
    (!input.verifyCompleteTree || input.files.every((file) => file.mode !== undefined)) &&
    isCanonicalDistinctOrder(input.files.map((file) => file.relativePath)) &&
    input.files.reduce((total, file) => total + file.maxBytes, 0) <=
      MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES
  );
}
