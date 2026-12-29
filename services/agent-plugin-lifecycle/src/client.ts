import { AgentPluginPackageOutputRuntimeResource } from "@habitat-ai/resource-agent-plugin-package-output/runtime";
import { ChildProcessRuntimeResource } from "@habitat-ai/resource-child-process/runtime";
import { ContentWorkspaceRuntimeResource } from "@habitat-ai/resource-content-workspace/runtime";
import { MAX_NATIVE_LOCAL_PLUGIN_ISSUES } from "@habitat-ai/resource-native-agent-provider";
import {
  AntigravityNativeAgentProviderRuntimeResource,
  ClaudeNativeAgentProviderRuntimeResource,
  CodexNativeAgentProviderRuntimeResource,
} from "@habitat-ai/resource-native-agent-provider/runtime";
import { VersionedContentRuntimeResource } from "@habitat-ai/resource-versioned-content/runtime";
import { defineService, resourceDep, sealService } from "@habitat-ai/sdk/service";
import {
  createRouterClient,
  type InferRouterInitialContext,
  type RouterClient,
} from "@orpc/server";
import { Context as NativeContext } from "effect";
import type { Static, TSchema } from "typebox";
import { Value } from "typebox/value";
import type { Context } from "./service/base";
import { contract } from "./service/contract";
import { MAX_CURRENT_MAIN_V3_RECORD_BYTES as maxCurrentMainV3RecordBytes } from "./service/model/dto/current-main-record";
import {
  ContentAuthoritySchema,
  GitCommitIdSchema,
  GitTreeIdSchema,
  PluginIdSchema,
  RepositoryIdentitySchema,
} from "./service/model/dto/release-identity";
import {
  MAX_RELEASE_INPUT_ENVELOPE_BYTES as maxReleaseInputEnvelopeBytes,
  MAX_RELEASE_MEMBERS as maxReleaseMembers,
} from "./service/model/dto/release-input";
import { parseReleaseRelativePath as admitReleaseRelativePath } from "./service/model/policy/release-identity";
import {
  parseCurrentMainRecordInput as admitCurrentMainRecordInput,
  type CurrentMainRecordPolicyInput,
  type CurrentMainRecordPolicyResult,
} from "./service/modules/governance/model/policy/current-main-record";
import {
  CodexSkillObservationSchema,
  MAX_CODEX_SKILL_OBSERVATION_BYTES as maxCodexSkillObservationBytes,
} from "./service/modules/providers/model/dto/codex-skill-observation";
import {
  ProviderSelectionPinSchema,
  ProviderSshDestinationSchema,
  SSH_SYNC_APPLY_PREFLIGHT_FLAG as sshSyncApplyPreflightFlag,
  SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG as sshSyncCodexDisabledPreservationFlag,
  SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG as sshSyncRequireReadOnlyCodexFlag,
  SSH_SYNC_STDIN_FLAG as sshSyncStdinFlag,
} from "./service/modules/providers/model/dto/provider-lifecycle";
import type {
  ReleaseInputRecordPolicyInput,
  ReleaseInputRecordPolicyResult,
} from "./service/modules/releases/model/policy/release-input-record";
import type { ReleaseInputRefreshPolicyResult } from "./service/modules/releases/model/policy/release-input-refresh";
import { router } from "./service/router";

/** Includes any limit notice added while presenting a local registration report. */
export const MAX_LOCAL_PLUGIN_ISSUES = MAX_NATIVE_LOCAL_PLUGIN_ISSUES satisfies number;

/** Maximum bytes a command may read for one current-main record. */
export const MAX_CURRENT_MAIN_RECORD_BYTES = maxCurrentMainV3RecordBytes satisfies number;

/** Maximum release input size in bytes before decoding. */
export const MAX_RELEASE_INPUT_ENVELOPE_BYTES = maxReleaseInputEnvelopeBytes satisfies number;

/** Maximum number of curated members in one release input. */
export const MAX_RELEASE_MEMBERS = maxReleaseMembers satisfies number;

/** Maximum bytes a command may read from stdin for a Codex skill observation. */
export const MAX_CODEX_SKILL_OBSERVATION_BYTES = maxCodexSkillObservationBytes satisfies number;

/** Requests preparation of a pinned remote apply before mutation. */
export const SSH_SYNC_APPLY_PREFLIGHT_FLAG = sshSyncApplyPreflightFlag satisfies string;

/** Carries the disabled Codex selections that a remote apply must preserve. */
export const SSH_SYNC_CODEX_DISABLED_PRESERVATION_FLAG =
  sshSyncCodexDisabledPreservationFlag satisfies string;

/** Requires read-only Codex inspection during remote preview. */
export const SSH_SYNC_REQUIRE_READ_ONLY_CODEX_FLAG =
  sshSyncRequireReadOnlyCodexFlag satisfies string;

/** Keeps the remote sync tied to the lifetime of the SSH input stream. */
export const SSH_SYNC_STDIN_FLAG = sshSyncStdinFlag satisfies string;

type RouterInitialContext = InferRouterInitialContext<typeof router>;
type CallerContext = Partial<Pick<RouterInitialContext, "effect/context">>;

/** Host-supplied boundary required to construct one local lifecycle client. */
export type CreateClientOptions = Pick<RouterInitialContext, "deps" | "scope" | "config">;

type WireClient = RouterClient<typeof router, CallerContext>;
type Procedure = (...args: never[]) => Promise<unknown>;
type Tail<T extends readonly unknown[]> = T extends readonly [unknown, ...infer Rest]
  ? Rest
  : never;
type RuntimeProcedure<TProcedure extends Procedure, TInput, TOutput> = (
  input: TInput,
  ...options: Tail<Parameters<TProcedure>>
) => Promise<TOutput>;

type RuntimeReleasesClient = Omit<
  WireClient["releases"],
  "releaseInputRecord" | "refreshReleaseInput"
> &
  Readonly<{
    releaseInputRecord: RuntimeProcedure<
      WireClient["releases"]["releaseInputRecord"],
      ReleaseInputRecordPolicyInput,
      ReleaseInputRecordPolicyResult
    >;
    refreshReleaseInput: RuntimeProcedure<
      WireClient["releases"]["refreshReleaseInput"],
      Parameters<WireClient["releases"]["refreshReleaseInput"]>[0],
      ReleaseInputRefreshPolicyResult
    >;
  }>;

type RuntimeGovernanceClient = Omit<WireClient["governance"], "currentMainRecord"> &
  Readonly<{
    currentMainRecord: RuntimeProcedure<
      WireClient["governance"]["currentMainRecord"],
      CurrentMainRecordPolicyInput,
      CurrentMainRecordPolicyResult
    >;
  }>;

/** Typed in-process caller surface derived from wire procedures and policy-owned runtime values. */
export type Client = Omit<WireClient, "releases" | "governance"> &
  Readonly<{
    releases: RuntimeReleasesClient;
    governance: RuntimeGovernanceClient;
  }>;

/** Constructs the sole public local client over the private lifecycle router. */
export function createClient(options: CreateClientOptions): Client;
/** Implements local client construction through the service's native in-process router client. */
export function createClient({ deps, scope, config }: CreateClientOptions): Client | WireClient {
  return createRouterClient(router, {
    context: (caller: CallerContext) =>
      ({
        deps,
        scope,
        config,
        invocation: {},
        provided: {},
        "effect/context": caller["effect/context"] ?? NativeContext.empty(),
      }) satisfies RouterInitialContext,
  });
}

/** Cold dependency declaration; provider homes and workspaces remain explicit operation inputs. */
const definition = defineService({
  id: "habitat.agent-plugin-lifecycle",
  deps: {
    childProcess: resourceDep(ChildProcessRuntimeResource),
    contentWorkspace: resourceDep(ContentWorkspaceRuntimeResource),
    packageOutput: resourceDep(AgentPluginPackageOutputRuntimeResource),
    codex: resourceDep(CodexNativeAgentProviderRuntimeResource),
    claude: resourceDep(ClaudeNativeAgentProviderRuntimeResource),
    antigravity: resourceDep(AntigravityNativeAgentProviderRuntimeResource),
    versionedContent: resourceDep(VersionedContentRuntimeResource),
  },
});

/** Managed construction delegates its native Effect context and Promise boundary to the process. */
export const serviceRuntimeExport = sealService(definition, {
  contract,
  construct: ({ clients, deps }) => ({
    kind: "service.client.construction-bound",
    serviceId: definition.id,
    withInvocation: () =>
      clients.bind({
        context: (): Context => ({
          deps: {
            childProcess: deps.childProcess,
            contentWorkspace: deps.contentWorkspace,
            packageOutput: deps.packageOutput,
            nativeProviders: {
              codex: deps.codex,
              claude: deps.claude,
              antigravity: deps.antigravity,
            },
            versionedContent: deps.versionedContent,
          },
          scope: {},
          config: {},
          invocation: {},
          provided: {},
        }),
        createNativeClient: (options) => createRouterClient(router, options),
      }),
  }),
});

/** Admits one caller-supplied current-main record operation request. */
export function parseCurrentMainRecordInput(value: unknown) {
  return admitCurrentMainRecordInput(value);
}

/** Admits one caller-supplied content authority before service dispatch. */
export const parseContentAuthority = inputParser(ContentAuthoritySchema);

/** Admits one caller-supplied exact Git commit object identity. */
export const parseGitCommitId = inputParser(GitCommitIdSchema);

/** Admits one caller-supplied exact Git tree object identity. */
export const parseGitTreeId = inputParser(GitTreeIdSchema);

/** Admits one caller-supplied curated plugin identity. */
export const parsePluginId = inputParser(PluginIdSchema);

/** Admits one caller-supplied service-relative content path. */
export const parseReleaseRelativePath = (value: unknown) => {
  const result = admitReleaseRelativePath(value);
  return result.ok ? result.value : undefined;
};

/** Admits one caller-supplied logical repository identity. */
export const parseRepositoryIdentity = inputParser(RepositoryIdentitySchema);

/** Admits one caller-supplied selection pin binding release set, tag ref, and repository source. */
export const parseSelectionPin = inputParser(ProviderSelectionPinSchema);

/** Admits one caller-supplied SSH destination without credentials or shell metacharacters. */
export const parseSshDestination = inputParser(ProviderSshDestinationSchema);

/** Admits the explicit caller-supplied Codex discovery carrier. */
export const parseCodexSkillObservation = inputParser(CodexSkillObservationSchema);

function inputParser<T extends TSchema>(schema: T): (value: unknown) => Static<T> | undefined {
  return (value) => (Value.Check(schema, value) ? value : undefined);
}
