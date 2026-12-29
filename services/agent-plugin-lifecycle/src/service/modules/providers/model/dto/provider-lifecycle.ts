import {
  CodexMissingLocalCatalogSourcesSchema,
  MAX_NATIVE_PROVIDER_MCP_SERVERS,
  MAX_NATIVE_PROVIDER_PLUGINS,
  NativeAgentProviderIdSchema,
  NativeLocalPluginListSchema,
} from "@habitat-ai/resource-native-agent-provider";
import { ReadonlyObject, type Static, Type } from "typebox";
import { ContentWorkspacePolicySchema } from "../../../../model/dto/content-workspace";
import { CurrentMainSelectionLocatorSchema } from "../../../../model/dto/current-main-selection";
import {
  ContentDigestSchema,
  ReleaseInputDigestSchema,
  ReleaseSetDigestSchema,
} from "../../../../model/dto/release-digest";
import {
  GitCommitIdSchema,
  GitTreeIdSchema,
  PluginIdSchema,
  RepositoryIdentitySchema,
} from "../../../../model/dto/release-identity";
import { MAX_RELEASE_MEMBERS } from "../../../../model/dto/release-input";
import {
  BoundedReadonlyArray,
  EmptyReadonlyArray,
  NonEmptyReadonlyArray,
} from "../../../../model/dto/structural";
import { CodexSkillDiscoverySchema, CodexSkillObservationSchema } from "./codex-skill-observation";
import {
  HostMcpServerNameSchema,
  HostMcpServerUrlSchema,
  MAX_HOST_MCP_SERVERS,
} from "./selected-content";

const MAX_TARGETS = 64;
/** SSH wire markers bind guarded preview and pinned apply preparation to distinct requests. */
export const SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG = "require-read-only-codex-preview";
export const SSH_SYNC_APPLY_PREFLIGHT_FLAG = "ssh-apply-preflight";
export const SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG = "ssh-codex-disabled-preservation";
/** Requires the remote sync to observe the SSH session through standard input. */
export const SSH_SYNC_STDIN_FLAG = "ssh-sync-stdin-v1";
export const MAX_CONFIRMED_NATIVE_OPERATIONS =
  MAX_NATIVE_PROVIDER_PLUGINS +
  MAX_NATIVE_PROVIDER_MCP_SERVERS +
  3 * MAX_RELEASE_MEMBERS +
  2 * MAX_HOST_MCP_SERVERS +
  2;
/** Maximum public verification facts returned for one Provider target. */
export const MAX_PROVIDER_FACTS = 4_096;
/** Maximum public issues returned by one Provider operation or target. */
export const MAX_PROVIDER_ISSUES = 256;
export const MAX_RUNTIME_UNOBSERVED_SELECTORS = 256;
const MAX_DETAIL_LENGTH = 4_096;

export const ProviderIdSchema = NativeAgentProviderIdSchema;
/** Publishes the structural wire shape of an explicit native-provider home. */
export const ProviderHomeSchema = Type.String({
  minLength: 2,
  maxLength: 16_384,
  pattern: "^/(?!.*\\\\)(?!.*[\\u0000-\\u001f\\u007f])[^/](?:.*[^/])?$",
  description:
    "Projectable non-root absolute path structure; native-provider policy owns canonical admission.",
});
export const ProviderSshDestinationSchema = Type.String({
  minLength: 1,
  maxLength: 512,
  pattern: "^(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?(?:[A-Za-z0-9][A-Za-z0-9._-]*|\\[[0-9A-Fa-f:]+\\])$",
  description: "SSH destination hostname, config alias, or user@host without credentials.",
});

export const MAX_SSH_EXECUTABLE_SEARCH_PATH_ENTRIES = 16;

/** Publishes the structural wire shape of one explicit remote executable search-path directory. */
export const ProviderSshExecutableSearchPathEntrySchema = Type.String({
  minLength: 2,
  maxLength: 16_384,
  pattern: "^/(?!.*[:\\\\])(?!.*[\\u0000-\\u001f\\u007f])[^/](?:.*[^/])?$",
  description:
    "Projectable non-root absolute POSIX executable search-path directory without colons; policy owns canonical admission.",
});

export const ProviderSshExecutableSearchPathSchema = NonEmptyReadonlyArray(
  ProviderSshExecutableSearchPathEntrySchema,
  { maxItems: MAX_SSH_EXECUTABLE_SEARCH_PATH_ENTRIES }
);

export const ProviderSshLocationSchema = ReadonlyObject(
  Type.Object({
    kind: Type.Literal("ssh"),
    destination: ProviderSshDestinationSchema,
    port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65_535 })),
    contentWorkspace: ProviderHomeSchema,
    executableSearchPath: Type.Optional(ProviderSshExecutableSearchPathSchema),
  }),
  { additionalProperties: false }
);

export const LocalProviderTargetSchema = ReadonlyObject(
  Type.Object({
    provider: ProviderIdSchema,
    home: ProviderHomeSchema,
  }),
  { additionalProperties: false }
);

/** A single native home can be inspected without selecting a content release. */
export const ProviderListLocalRequestSchema = ReadonlyObject(
  Type.Object({ target: LocalProviderTargetSchema }),
  { additionalProperties: false }
);

export const ProviderListLocalResultSchema = ReadonlyObject(
  Type.Object({ schemaVersion: Type.Literal(1), ...NativeLocalPluginListSchema.properties }),
  { additionalProperties: false }
);

export const ProviderTargetSchema = ReadonlyObject(
  Type.Object({
    provider: ProviderIdSchema,
    home: ProviderHomeSchema,
    location: Type.Optional(ProviderSshLocationSchema),
  }),
  { additionalProperties: false }
);
/**
 * Defines the caller-owned filesystem boundary for one live provider test.
 * Sequential calls may reuse the root to verify convergence, while concurrent
 * calls require distinct roots so each native provider reads one stable source.
 */
export const ProviderTestDisposableRootSchema = Type.String({
  minLength: 2,
  maxLength: 16_384,
  pattern: "^/(?!.*\\\\)(?!.*[\\u0000-\\u001f\\u007f])[^/](?:.*[^/])?$",
  description:
    "Projectable non-root absolute path exclusively owned by one live provider-test call; sequential calls may reuse it.",
});

export const LocalProviderTargetsSchema = ReadonlyObject(Type.Array(LocalProviderTargetSchema), {
  minItems: 1,
  maxItems: MAX_TARGETS,
  uniqueItems: true,
});

export const ProviderTargetsSchema = ReadonlyObject(Type.Array(ProviderTargetSchema), {
  minItems: 1,
  maxItems: MAX_TARGETS,
  uniqueItems: true,
});

export const ProviderTestModeSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("targeted"),
      pluginIds: ReadonlyObject(Type.Array(PluginIdSchema), {
        minItems: 1,
        maxItems: MAX_RELEASE_MEMBERS,
        uniqueItems: true,
      }),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(Type.Object({ kind: Type.Literal("complete-set") }), {
    additionalProperties: false,
  }),
]);

export const ProviderTestRequestSchema = ReadonlyObject(
  Type.Object({
    contentWorkspace: ContentWorkspacePolicySchema,
    disposableRoot: ProviderTestDisposableRootSchema,
    mode: ProviderTestModeSchema,
    targets: LocalProviderTargetsSchema,
  }),
  { additionalProperties: false }
);

export const ProviderSelectionPinSchema = Type.String({
  pattern: "^sp1_[0-9a-f]{64}$",
  description:
    "Canonical SHA-256 pin binding releaseSetDigest, sourceRef revision, repository URL, marketplace identity, and sparse paths.",
});

export const ProviderSourceTagRefSchema = Type.String({
  pattern: "^refs/tags/[^\\s#]+$",
  minLength: 11,
  maxLength: 267,
  description: "Qualified immutable Git tag ref driving the native marketplace revision.",
});

const channelRequestProperties = {
  channel: Type.Literal("current-main"),
  locator: CurrentMainSelectionLocatorSchema,
  targets: ProviderTargetsSchema,
  expectedSelectionPin: Type.Optional(ProviderSelectionPinSchema),
} as const;

export const ProviderStatusRequestSchema = ReadonlyObject(Type.Object(channelRequestProperties), {
  additionalProperties: false,
});

export const ProviderSyncRequestSchema = ReadonlyObject(
  Type.Object({
    ...channelRequestProperties,
    claudeFromRef: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: 256,
        pattern: "^(?!refs/|-)[A-Za-z0-9._/-]+$",
        description: "Exact installed Claude tag to verify against the pinned selection's history.",
      })
    ),
    dryRun: Type.Optional(
      Type.Literal(true, { description: "Preview the admitted sync plan without applying it." })
    ),
    codexSkillObservation: Type.Optional(CodexSkillObservationSchema),
    applyPreflight: Type.Optional(Type.Literal(true)),
    expectedCodexDisabledPreservation: Type.Optional(
      NonEmptyReadonlyArray(ContentDigestSchema, { maxItems: MAX_TARGETS })
    ),
  }),
  { additionalProperties: false }
);

export const ProviderIssueCodeSchema = Type.Union([
  Type.Literal("SelectionRejected"),
  Type.Literal("SourceChanged"),
  Type.Literal("DesiredContentInvalid"),
  Type.Literal("TargetUnavailable"),
  Type.Literal("CapabilityMissing"),
  Type.Literal("MarketplaceCollision"),
  Type.Literal("PluginCollision"),
  Type.Literal("RuntimeCapabilityConflict"),
  Type.Literal("RuntimeCapabilityUnobserved"),
  Type.Literal("RuntimeCapabilityShadowed"),
  Type.Literal("RuntimeRegistrationDisabled"),
  Type.Literal("ProviderObservationsOmitted"),
  Type.Literal("CatalogSourceRemovalRisk"),
  Type.Literal("McpServerCollision"),
  Type.Literal("MarketplaceDrift"),
  Type.Literal("PluginMissing"),
  Type.Literal("PluginDisabled"),
  Type.Literal("OmittedPluginPresent"),
  Type.Literal("PluginFileMissing"),
  Type.Literal("PluginFileMismatch"),
  Type.Literal("McpServerMissing"),
  Type.Literal("McpServerDrift"),
  Type.Literal("McpServerDisabled"),
  Type.Literal("OmittedMcpServerPresent"),
  Type.Literal("NativeObservationFailed"),
  Type.Literal("NativeCommandFailed"),
  Type.Literal("VerificationFailed"),
  Type.Literal("NotAttempted"),
]);

export const ProviderIssueSchema = ReadonlyObject(
  Type.Object({
    code: ProviderIssueCodeSchema,
    detail: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
    pluginId: Type.Optional(PluginIdSchema),
    omittedCount: Type.Optional(Type.Integer({ minimum: 1 })),
    catalogSourceRemovalRisk: Type.Optional(
      ReadonlyObject(
        Type.Object({
          selector: Type.String({ minLength: 3, maxLength: MAX_DETAIL_LENGTH }),
          selectedSelector: Type.String({ minLength: 3, maxLength: MAX_DETAIL_LENGTH }),
          observedRegistration: Type.Union([
            Type.Literal("InstalledEnabled"),
            Type.Literal("InstalledDisabled"),
            Type.Literal("InstalledEnablementUnknown"),
            Type.Literal("CatalogSourceRetained"),
          ]),
          cacheRoot: ProviderHomeSchema,
          sourceRoot: ProviderHomeSchema,
        }),
        { additionalProperties: false }
      )
    ),
    runtimeConflict: Type.Optional(
      ReadonlyObject(
        Type.Object({
          surface: Type.Union([
            Type.Literal("skill"),
            Type.Literal("agent"),
            Type.Literal("output-style"),
            Type.Literal("hook-loader"),
            Type.Literal("hook-effect"),
            Type.Literal("mcp"),
          ]),
          name: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
          selectedSelector: Type.String({ minLength: 3, maxLength: MAX_DETAIL_LENGTH }),
          contender: Type.Union([
            ReadonlyObject(
              Type.Object({
                kind: Type.Literal("plugin"),
                selector: Type.String({ minLength: 3, maxLength: MAX_DETAIL_LENGTH }),
                ownership: Type.Union([
                  Type.Literal("selected"),
                  Type.Literal("foreign"),
                  Type.Literal("same-marketplace"),
                ]),
              }),
              { additionalProperties: false }
            ),
            ReadonlyObject(Type.Object({ kind: Type.Literal("host-mcp") }), {
              additionalProperties: false,
            }),
          ]),
          hookComparison: Type.Optional(
            ReadonlyObject(
              Type.Object({
                event: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
                selectedMatcher: Type.Union([
                  Type.String({ maxLength: MAX_DETAIL_LENGTH }),
                  Type.Null(),
                ]),
                contenderMatcher: Type.Union([
                  Type.String({ maxLength: MAX_DETAIL_LENGTH }),
                  Type.Null(),
                ]),
                declaredAction: Type.Union([
                  Type.Literal("same"),
                  Type.Literal("different"),
                  Type.Literal("unknown"),
                ]),
                executionTrust: Type.Literal("unobserved"),
                comparisonCount: Type.Optional(Type.Integer({ minimum: 2 })),
              }),
              { additionalProperties: false }
            )
          ),
          effectiveEnabledAfterSync: ReadonlyObject(
            Type.Object({
              selected: Type.Literal(true),
              contender: Type.Union([Type.Literal(true), Type.Null()]),
            }),
            { additionalProperties: false }
          ),
        }),
        { additionalProperties: false }
      )
    ),
  }),
  { additionalProperties: false }
);

const MarketplaceIdentitySchema = Type.String({
  minLength: 1,
  maxLength: 128,
  pattern: "^[a-z0-9][a-z0-9_-]*$",
});
const PluginSelectorSchema = Type.String({
  minLength: 3,
  maxLength: 256,
  pattern: "^[a-z0-9][a-z0-9._-]*@[a-z0-9][a-z0-9_-]*$",
});

export const ConfirmedNativeOperationSchema = Type.Union([
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("marketplace-added"), identity: MarketplaceIdentitySchema }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("marketplace-removed"), identity: MarketplaceIdentitySchema }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("plugin-installed"), selector: PluginSelectorSchema }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("plugin-updated"), selector: PluginSelectorSchema }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("plugin-enabled"), selector: PluginSelectorSchema }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("plugin-removed"), selector: PluginSelectorSchema }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("mcp-added"),
      name: HostMcpServerNameSchema,
      url: HostMcpServerUrlSchema,
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("mcp-removed"),
      name: HostMcpServerNameSchema,
    }),
    { additionalProperties: false }
  ),
]);

export const NativeOperationAttemptSchema = ReadonlyObject(
  Type.Object({
    operation: ConfirmedNativeOperationSchema,
    commandPhase: Type.Union([Type.Literal("started"), Type.Literal("command-returned")]),
  }),
  { additionalProperties: false }
);

const RemoteApplyAttemptSchema = ReadonlyObject(
  Type.Object({ kind: Type.Literal("remote-apply") }),
  { additionalProperties: false }
);

/** Identifies why a `.mcp.json` server entry was omitted from Antigravity's bundle projection. */
export const AntigravityOmittedMcpServerReasonSchema = Type.Union([
  Type.Literal("unsupported-transport"),
  Type.Literal("non-remote-https-url"),
  Type.Literal("requires-variables"),
  Type.Literal("invalid-config"),
]);

/** Gives unread registrations a bounded structured result independently of issues. */
const RuntimeVisibilityFactSchema = ReadonlyObject(
  Type.Object({
    kind: Type.Literal("runtime-visibility"),
    subject: Type.String({ minLength: 1, maxLength: 2_048 }),
    detail: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
    selectors: BoundedReadonlyArray(Type.String({ minLength: 3, maxLength: 512 }), {
      maxItems: MAX_RUNTIME_UNOBSERVED_SELECTORS,
    }),
    additionalCount: Type.Integer({ minimum: 0 }),
  }),
  { additionalProperties: false }
);

const SimpleVerificationFactSchema = ReadonlyObject(
  Type.Object({
    kind: Type.Union([
      Type.Literal("marketplace-source"),
      Type.Literal("plugin-installed"),
      Type.Literal("plugin-enabled"),
      Type.Literal("plugin-disabled"),
      Type.Literal("plugin-file"),
      Type.Literal("plugin-absent"),
      Type.Literal("mcp-configured"),
      Type.Literal("mcp-absent"),
    ]),
    subject: Type.String({ minLength: 1, maxLength: 2_048 }),
    detail: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
  }),
  { additionalProperties: false }
);

export type SimpleVerificationFactKind = Static<typeof SimpleVerificationFactSchema>["kind"];

/** Validates one inline target verification fact returned by status, test, or sync. */
export const VerificationFactSchema = Type.Union([
  RuntimeVisibilityFactSchema,
  SimpleVerificationFactSchema,
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("mcp-omitted"),
      pluginId: PluginIdSchema,
      name: Type.String({ maxLength: 256 }),
      reason: AntigravityOmittedMcpServerReasonSchema,
      subject: Type.String({ minLength: 1, maxLength: 2_048 }),
      detail: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("codex-local-catalog-sources-missing"),
      subject: Type.String({ minLength: 1, maxLength: 2_048 }),
      detail: Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH }),
      sources: CodexMissingLocalCatalogSourcesSchema,
    }),
    { additionalProperties: false }
  ),
]);

const targetObservationProperties = {
  target: ProviderTargetSchema,
  facts: BoundedReadonlyArray(VerificationFactSchema, { maxItems: MAX_PROVIDER_FACTS }),
  issues: BoundedReadonlyArray(ProviderIssueSchema, { maxItems: MAX_PROVIDER_ISSUES }),
} as const;

const boundedNativeOperations = () =>
  BoundedReadonlyArray(ConfirmedNativeOperationSchema, {
    maxItems: MAX_CONFIRMED_NATIVE_OPERATIONS,
  });

const mutationTerminalResult = <const Classification extends string>(
  classification: Classification
) =>
  ReadonlyObject(
    Type.Object({
      ...targetObservationProperties,
      classification: Type.Literal(classification),
      operations: boundedNativeOperations(),
    }),
    { additionalProperties: false }
  );

export const ProviderMutationTargetResultSchema = Type.Union([
  mutationTerminalResult("Converged"),
  mutationTerminalResult("Changed"),
  mutationTerminalResult("Blocked"),
  mutationTerminalResult("Failed"),
  mutationTerminalResult("NotAttempted"),
  ReadonlyObject(
    Type.Object({
      ...targetObservationProperties,
      classification: Type.Literal("Uncertain"),
      operations: boundedNativeOperations(),
      attempted: Type.Union([NativeOperationAttemptSchema, RemoteApplyAttemptSchema]),
    }),
    { additionalProperties: false }
  ),
]);

const statusTargetResultProperties = {
  ...targetObservationProperties,
  operations: EmptyReadonlyArray(ConfirmedNativeOperationSchema),
} as const;

const statusTerminalResult = <const Classification extends string>(
  classification: Classification
) =>
  ReadonlyObject(
    Type.Object({
      ...statusTargetResultProperties,
      classification: Type.Literal(classification),
    }),
    { additionalProperties: false }
  );

export const ProviderStatusTargetResultSchema = Type.Union([
  statusTerminalResult("Converged"),
  statusTerminalResult("Drifted"),
  statusTerminalResult("Blocked"),
  statusTerminalResult("Failed"),
]);

export const ProviderTargetResultSchema = Type.Union([
  ProviderStatusTargetResultSchema,
  ProviderMutationTargetResultSchema,
]);

export const SelectedContentObservationSchema = ReadonlyObject(
  Type.Object({
    repositoryIdentity: RepositoryIdentitySchema,
    sourceCommit: GitCommitIdSchema,
    sourceTree: GitTreeIdSchema,
    releaseInputDigest: ReleaseInputDigestSchema,
    releaseSetDigest: Type.Union([ReleaseSetDigestSchema, Type.Null()]),
    sourceRef: Type.Optional(ProviderSourceTagRefSchema),
    selectionPin: Type.Optional(ProviderSelectionPinSchema),
    pluginIds: ReadonlyObject(Type.Array(PluginIdSchema), {
      minItems: 1,
      maxItems: MAX_RELEASE_MEMBERS,
      uniqueItems: true,
    }),
  }),
  { additionalProperties: false }
);

const resultProperties = {
  selection: Type.Union([SelectedContentObservationSchema, Type.Null()]),
  issues: BoundedReadonlyArray(ProviderIssueSchema, { maxItems: MAX_PROVIDER_ISSUES }),
} as const;

export const ProviderStatusResultSchema = ReadonlyObject(
  Type.Object({
    ...resultProperties,
    targets: BoundedReadonlyArray(ProviderStatusTargetResultSchema, { maxItems: MAX_TARGETS }),
    operation: Type.Literal("status"),
    classification: Type.Union([
      Type.Literal("Converged"),
      Type.Literal("Drifted"),
      Type.Literal("Blocked"),
      Type.Literal("Failed"),
    ]),
  }),
  { additionalProperties: false }
);

const mutationResultClassification = Type.Union([
  Type.Literal("Converged"),
  Type.Literal("Changed"),
  Type.Literal("Blocked"),
  Type.Literal("Failed"),
  Type.Literal("Partial"),
  Type.Literal("Uncertain"),
]);

export const ProviderAppliedSyncResultSchema = ReadonlyObject(
  Type.Object({
    ...resultProperties,
    targets: BoundedReadonlyArray(ProviderMutationTargetResultSchema, { maxItems: MAX_TARGETS }),
    operation: Type.Literal("sync"),
    classification: mutationResultClassification,
  }),
  { additionalProperties: false }
);

const ProviderSyncCommandConditionSchema = Type.Union([
  Type.Literal("Always"),
  Type.Literal("IfInstalled"),
  Type.Literal("IfMissing"),
  Type.Literal("IfPluginNotEnabled"),
  Type.Literal("IfMcpOrLedgerPresent"),
  Type.Literal("IfMcpNotExact"),
]);

const plannedCommandProperties = {
  kind: Type.Literal("command"),
  condition: ProviderSyncCommandConditionSchema,
} as const;

/** Describes one command or execution-time check in the preview of an admitted sync plan. */
export const ProviderSyncPlannedStepSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      ...plannedCommandProperties,
      action: Type.Literal("marketplace-add"),
      identity: MarketplaceIdentitySchema,
      initializesAntigravityHome: Type.Optional(Type.Literal(true)),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...plannedCommandProperties,
      action: Type.Literal("marketplace-remove"),
      identity: MarketplaceIdentitySchema,
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...plannedCommandProperties,
      action: Type.Literal("plugin-update"),
      selector: PluginSelectorSchema,
      scope: Type.Literal("user"),
      cacheCheck: Type.String({ minLength: 1, maxLength: 512 }),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...plannedCommandProperties,
      action: Type.Union([
        Type.Literal("plugin-install"),
        Type.Literal("plugin-enable"),
        Type.Literal("plugin-remove"),
      ]),
      selector: PluginSelectorSchema,
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...plannedCommandProperties,
      action: Type.Literal("mcp-add"),
      name: HostMcpServerNameSchema,
      url: HostMcpServerUrlSchema,
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...plannedCommandProperties,
      action: Type.Literal("mcp-remove"),
      name: HostMcpServerNameSchema,
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Union([
        Type.Literal("guard-marketplace-removal"),
        Type.Literal("guard-marketplace-refresh"),
      ]),
      identity: MarketplaceIdentitySchema,
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      kind: Type.Literal("retire-omitted"),
      identity: MarketplaceIdentitySchema,
      lastInstallWarning: Type.Optional(
        Type.String({ minLength: 1, maxLength: MAX_DETAIL_LENGTH })
      ),
      observedPluginSelectors: BoundedReadonlyArray(PluginSelectorSchema, {
        maxItems: MAX_NATIVE_PROVIDER_PLUGINS,
      }),
      observedMcpNames: BoundedReadonlyArray(HostMcpServerNameSchema, {
        maxItems: MAX_NATIVE_PROVIDER_MCP_SERVERS,
      }),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({ kind: Type.Literal("verify-member"), selector: PluginSelectorSchema }),
    { additionalProperties: false }
  ),
]);

const previewTargetProperties = {
  ...targetObservationProperties,
  codexSkillDiscovery: Type.Optional(CodexSkillDiscoverySchema),
  readOnlyCodexInventory: Type.Optional(Type.Literal(true)),
  codexDisabledPreservation: Type.Optional(ContentDigestSchema),
  operations: EmptyReadonlyArray(ConfirmedNativeOperationSchema),
} as const;

const providerSyncPreviewTargetSchema = Type.Union([
  ReadonlyObject(
    Type.Object({
      ...previewTargetProperties,
      classification: Type.Literal("Planned"),
      plannedSteps: ReadonlyObject(Type.Array(ProviderSyncPlannedStepSchema), {
        minItems: 1,
        maxItems: MAX_CONFIRMED_NATIVE_OPERATIONS + MAX_RELEASE_MEMBERS + 2,
      }),
    }),
    { additionalProperties: false }
  ),
  ReadonlyObject(
    Type.Object({
      ...previewTargetProperties,
      classification: Type.Union([
        Type.Literal("Converged"),
        Type.Literal("Blocked"),
        Type.Literal("Failed"),
        Type.Literal("NotAttempted"),
      ]),
      plannedSteps: EmptyReadonlyArray(ProviderSyncPlannedStepSchema),
    }),
    { additionalProperties: false }
  ),
]);

const syncPlanProperties = {
  ...resultProperties,
  targets: BoundedReadonlyArray(providerSyncPreviewTargetSchema, { maxItems: MAX_TARGETS }),
  operation: Type.Literal("sync"),
  managedOperationCount: Type.Optional(Type.Integer({ minimum: 0 })),
  classification: Type.Union([
    Type.Literal("Incomplete"),
    Type.Literal("Overlap"),
    Type.Literal("Planned"),
    Type.Literal("Converged"),
    Type.Literal("Blocked"),
    Type.Literal("Failed"),
  ]),
};

export const ProviderSyncPreviewResultSchema = Type.Union([
  ReadonlyObject(Type.Object({ ...syncPlanProperties, dryRun: Type.Literal(true) }), {
    additionalProperties: false,
  }),
  ReadonlyObject(
    Type.Object({
      ...syncPlanProperties,
      applyPreflight: Type.Literal(true, {
        description: "Non-applying SSH preparation. Native inventory can write.",
      }),
    }),
    { additionalProperties: false }
  ),
]);

export const ProviderSyncResultSchema = Type.Union([
  ProviderAppliedSyncResultSchema,
  ProviderSyncPreviewResultSchema,
]);

export const ProviderTestResultSchema = ReadonlyObject(
  Type.Object({
    ...resultProperties,
    targets: BoundedReadonlyArray(ProviderMutationTargetResultSchema, { maxItems: MAX_TARGETS }),
    operation: Type.Literal("test"),
    classification: mutationResultClassification,
  }),
  { additionalProperties: false }
);

export type ProviderId = Static<typeof ProviderIdSchema>;
export type ProviderSelectionPin = Static<typeof ProviderSelectionPinSchema>;
export type ProviderSshLocation = Static<typeof ProviderSshLocationSchema>;
export type LocalProviderTarget = Static<typeof LocalProviderTargetSchema>;
export type ProviderTarget = Static<typeof ProviderTargetSchema>;
export type ProviderTestMode = Static<typeof ProviderTestModeSchema>;
export type ProviderTestRequest = Static<typeof ProviderTestRequestSchema>;
export type ProviderStatusRequest = Static<typeof ProviderStatusRequestSchema>;
export type ProviderSyncRequest = Static<typeof ProviderSyncRequestSchema>;
export type ProviderIssueCode = Static<typeof ProviderIssueCodeSchema>;
export type ProviderIssue = Static<typeof ProviderIssueSchema>;
export type ConfirmedNativeOperation = Static<typeof ConfirmedNativeOperationSchema>;
export type NativeOperationAttempt = Static<typeof NativeOperationAttemptSchema>;
export type VerificationFact = Static<typeof VerificationFactSchema>;
export type ProviderTargetResult = Static<typeof ProviderTargetResultSchema>;
export type ProviderMutationTargetResult = Static<typeof ProviderMutationTargetResultSchema>;
export type ProviderStatusTargetResult = Static<typeof ProviderStatusTargetResultSchema>;
export type SelectedContentObservation = Static<typeof SelectedContentObservationSchema>;
export type ProviderStatusResult = Static<typeof ProviderStatusResultSchema>;
export type ProviderSyncResult = Static<typeof ProviderSyncResultSchema>;
export type ProviderAppliedSyncResult = Static<typeof ProviderAppliedSyncResultSchema>;
export type ProviderSyncPreviewResult = Static<typeof ProviderSyncPreviewResultSchema>;
export type ProviderSyncPreviewTarget = Static<typeof providerSyncPreviewTargetSchema>;
export type ProviderSyncPlannedStep = Static<typeof ProviderSyncPlannedStepSchema>;
export type ProviderSyncCommandCondition = Static<typeof ProviderSyncCommandConditionSchema>;
export type ProviderSyncPreflightTarget = Extract<
  ProviderMutationTargetResult,
  { classification: "Converged" | "Blocked" | "Failed" | "NotAttempted" }
>;
export type ProviderTestResult = Static<typeof ProviderTestResultSchema>;
