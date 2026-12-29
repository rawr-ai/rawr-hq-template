import { createHash } from "node:crypto";
import { homedir, hostname } from "node:os";
import type { ChildProcessResource } from "@habitat-ai/resource-child-process";
import type {
  ContentTreeEntry,
  ContentWorkspaceFailure,
  ContentWorkspaceResource,
  DisposableContentTreeEntry,
  MaterializeContentTreeInput,
} from "@habitat-ai/resource-content-workspace";
import type {
  AntigravityNativeAgentProviderSession,
  ClaudeNativeAgentProviderSession,
  CodexNativeAgentProviderSession,
  NativeAgentProviderFailure,
  NativeAgentProviderResources,
  NativeManagedMcpServerRecord,
  NativeMarketplaceSource,
  NativeProviderCapabilities,
  NativeProviderInventory,
  NativeProviderInventoryOptions,
  NativeProviderMcpServerObservation,
  NativeProviderPluginFileBatches,
  NativeProviderPluginFileBatchesReadInput,
  NativeProviderPluginFiles,
  NativeProviderPluginFilesReadInput,
  NativeProviderPluginObservation,
} from "@habitat-ai/resource-native-agent-provider";
import {
  boundOmittedMcpServerName,
  projectAntigravityPluginBundle,
} from "@habitat-ai/resource-native-agent-provider";
import type {
  ObserveRemoteInput,
  VersionedContentFailure,
  VersionedContentResource,
} from "@habitat-ai/resource-versioned-content";
import { Effect } from "effect";

import type { Client } from "../../../../src/client";
import type { AgentPluginPayload } from "../../../../src/service/model/dto/agent-plugin-payload";
import {
  CURRENT_MAIN_V3_CANONICAL_REF,
  CURRENT_MAIN_V3_RECORD_PATH,
  CURRENT_MAIN_V3_RELEASE_INPUT_PATH,
} from "../../../../src/service/model/dto/current-main-record";
import type { CurrentMainSelectionResult } from "../../../../src/service/model/dto/current-main-selection";
import type { PluginId } from "../../../../src/service/model/dto/release-identity";
import {
  createAgentPluginPayload,
  payloadEntryBytes,
} from "../../../../src/service/model/policy/agent-plugin-payload";
import { createAgentPluginRelease } from "../../../../src/service/model/policy/agent-plugin-release";
import { createAgentPluginReleaseSet } from "../../../../src/service/model/policy/agent-plugin-release-set";
import { canonicalSerializeCurrentMainRecord } from "../../../../src/service/model/policy/current-main-record";
import {
  contentDigest,
  parseReleaseDigest,
} from "../../../../src/service/model/policy/release-digest";
import {
  parseContentAuthority,
  parseGitCommitId,
  parseGitTreeId,
  parseOwnershipIdentity,
  parsePluginId,
  parseReleaseRelativePath,
  parseRepositoryIdentity,
} from "../../../../src/service/model/policy/release-identity";
import { createAgentPluginReleaseInput } from "../../../../src/service/model/policy/release-input";
import { canonicalSerializeAgentPluginReleaseInput } from "../../../../src/service/model/policy/release-input-codec";
import type {
  ProviderStatusRequest,
  ProviderSyncRequest,
  ProviderTarget,
  ProviderTestRequest,
} from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import type { SelectedContent } from "../../../../src/service/modules/providers/model/dto/selected-content";
import { extractPluginHostMcpServers } from "../../../../src/service/modules/providers/model/policy/selected-content";
import {
  createLifecycleTestClient,
  unavailableContentWorkspace,
  unavailableVersionedContent,
} from "../../service/client";

const encoder = new TextEncoder();
const COMMIT = requireParsed(parseGitCommitId("1".repeat(40)));
const TREE = requireParsed(parseGitTreeId("2".repeat(40)));
const HEAD_COMMIT = requireParsed(parseGitCommitId("5".repeat(40)));
const HEAD_TREE = requireParsed(parseGitTreeId("6".repeat(40)));
const REPOSITORY_IDENTITY = requireParsed(
  parseRepositoryIdentity("git:github.com/rawr-ai/rawr-hq")
);
const CONTENT_AUTHORITY = requireParsed(parseContentAuthority("rawr-hq"));
const RELEASE_INPUT_PATH = requireParsed(parseReleaseRelativePath(".habitat/release-input.json"));
const PLUGIN_ROOT = requireParsed(parseReleaseRelativePath("plugins/agents"));
const REPOSITORY_URL = "https://github.com/rawr-ai/rawr-hq.git";
const SOURCE_REF = "refs/tags/agent-plugins-v1";
const NATIVE_SOURCE_REVISION = "agent-plugins-v1";
const workspaceFixtures = new WeakMap<SelectedContent, ProviderWorkspaceFixture>();
const memberRawBytes = new WeakMap<object, ReadonlyMap<string, Uint8Array>>();

/** Stable disposable root returned by the owner-local content-workspace fake. */
export const DISPOSABLE_MARKETPLACE_ROOT = "/tmp/rawr-provider-test/.rawr-agent-plugin-marketplace";

export const channelRequest: ProviderSyncRequest & ProviderStatusRequest = {
  channel: "current-main",
  locator: {
    workspacePath: "/tmp/personal-content",
    expectedRepositoryIdentity: REPOSITORY_IDENTITY,
  },
  targets: [{ provider: "codex", home: "/tmp/codex-home" }],
};

export const wrongRepositoryChannelRequest: ProviderSyncRequest & ProviderStatusRequest = {
  ...channelRequest,
  locator: {
    ...channelRequest.locator,
    expectedRepositoryIdentity: requireParsed(
      parseRepositoryIdentity("git:github.com/example/other")
    ),
  },
};

export const testRequest: ProviderTestRequest = {
  contentWorkspace: {
    locator: "/tmp/personal-content",
    repositoryIdentity: REPOSITORY_IDENTITY,
    contentAuthority: CONTENT_AUTHORITY,
    remoteName: "origin",
    remoteUrl: REPOSITORY_URL,
    refName: "refs/heads/main",
    sourceCommit: COMMIT,
    sourceTree: TREE,
    releaseInputPath: RELEASE_INPUT_PATH,
    pluginRoot: PLUGIN_ROOT,
  },
  disposableRoot: "/tmp/rawr-provider-test",
  mode: { kind: "complete-set" },
  targets: [{ provider: "codex", home: "/tmp/rawr-provider-test/codex-home" }],
};

export function selectedContent(
  pluginIds: readonly string[] = ["cognition"],
  source: NativeMarketplaceSource = {
    kind: "git",
    repositoryUrl: REPOSITORY_URL,
    revision: NATIVE_SOURCE_REVISION,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
  },
  selectionKind: SelectedContent["selectionKind"] = "complete-set"
): SelectedContent {
  return buildSelectedContent(pluginIds, {}, source, selectionKind);
}

/** Returns the canonical release-input bytes for a generated Provider fixture. */
export function providerFixtureReleaseInputBytes(content: SelectedContent): Uint8Array {
  const fixture = workspaceFixtures.get(content);
  if (fixture === undefined) throw new Error("Missing Provider fixture release input");
  return new Uint8Array(fixture.releaseInputBytes);
}

/** Builds selected content whose first member includes one executable setup script. */
export function selectedContentWithExecutableScript(
  pluginIds: readonly string[],
  source: NativeMarketplaceSource,
  selectionKind: SelectedContent["selectionKind"]
): SelectedContent {
  return buildSelectedContent(pluginIds, {}, source, selectionKind, pluginIds[0]);
}

/** Supplies a selected release with a Claude hook in the requested matcher form. */
export function selectedContentWithClaudeHook(matcher: "^Bash$" | "Bash"): SelectedContent {
  const source = selectedContent().marketplace.source;
  return buildSelectedContent(
    ["cognition"],
    {},
    source,
    "complete-set",
    undefined,
    {},
    { claudeHook: { pluginName: "cognition", matcher } }
  );
}

/** Supplies an exact selected skill payload with a missing in-package guide. */
export function selectedContentWithMissingLinkedGuide(): SelectedContent {
  return buildSelectedContent(
    ["cognition"],
    {},
    selectedContent().marketplace.source,
    "complete-set",
    undefined,
    {},
    {
      skill: {
        pluginName: "cognition",
        markdown: "# Cognition\n\nSee [the guide](../../CONNECTORS.md).\n",
      },
    }
  );
}

export interface HostMcpFixturePluginConfig {
  readonly hostMcpServers?: unknown;
  readonly packageJson?: unknown;
  readonly rawPackageText?: string;
  readonly mcpJson?: unknown;
  readonly rawMcpText?: string;
  readonly claudePluginJson?: unknown;
  readonly codexPluginJson?: unknown;
}

export function selectedContentWithAliases(
  pluginIds: readonly string[],
  aliasesByPlugin: Readonly<Record<string, readonly string[]>>,
  source: NativeMarketplaceSource = {
    kind: "git",
    repositoryUrl: REPOSITORY_URL,
    revision: NATIVE_SOURCE_REVISION,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
  },
  selectionKind: SelectedContent["selectionKind"] = "complete-set"
): SelectedContent {
  return buildSelectedContent(pluginIds, aliasesByPlugin, source, selectionKind);
}

export function selectedContentWithMcp(
  pluginIds: readonly string[],
  mcpServersByPlugin: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  source: NativeMarketplaceSource = {
    kind: "git",
    repositoryUrl: REPOSITORY_URL,
    revision: NATIVE_SOURCE_REVISION,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
  },
  selectionKind: SelectedContent["selectionKind"] = "complete-set"
): SelectedContent {
  const mcpByPlugin: Record<string, HostMcpFixturePluginConfig> = {};
  for (const [pluginId, mcpServers] of Object.entries(mcpServersByPlugin)) {
    mcpByPlugin[pluginId] = {
      rawMcpText: `${JSON.stringify({ mcpServers }, null, 2)}\n`,
    };
  }
  return buildSelectedContent(pluginIds, {}, source, selectionKind, undefined, mcpByPlugin);
}

export function selectedContentWithHostMcp(
  pluginIds: readonly string[],
  mcpByPlugin: Readonly<Record<string, HostMcpFixturePluginConfig>>,
  source: NativeMarketplaceSource = {
    kind: "git",
    repositoryUrl: REPOSITORY_URL,
    revision: NATIVE_SOURCE_REVISION,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
  },
  selectionKind: SelectedContent["selectionKind"] = "complete-set"
): SelectedContent {
  return buildSelectedContent(pluginIds, {}, source, selectionKind, undefined, mcpByPlugin);
}

/** A Git release with a distinct selected Claude version for delta tests. */
export function claudeUpdateContent(
  ids: readonly string[],
  source: NativeMarketplaceSource,
  files: Readonly<Record<string, string>> = {},
  executable = false
) {
  return buildSelectedContent(
    ids,
    {},
    source,
    "complete-set",
    executable ? "hq" : undefined,
    { hq: { claudePluginJson: { name: "hq", version: "0.0.2" } } },
    { extraFilesByPlugin: { hq: files } }
  );
}

export function selectedContentWithPluginFiles(
  pluginIds: readonly string[],
  extraFilesByPlugin: Readonly<Record<string, Readonly<Record<string, string>>>>,
  source: NativeMarketplaceSource = {
    kind: "git",
    repositoryUrl: REPOSITORY_URL,
    revision: NATIVE_SOURCE_REVISION,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
  },
  selectionKind: SelectedContent["selectionKind"] = "complete-set"
): SelectedContent {
  return buildSelectedContent(
    pluginIds,
    {},
    source,
    selectionKind,
    undefined,
    {},
    { extraFilesByPlugin }
  );
}

function buildSelectedContent(
  pluginNames: readonly string[],
  aliasesByPlugin: Readonly<Record<string, readonly string[]>>,
  source: NativeMarketplaceSource,
  selectionKind: SelectedContent["selectionKind"],
  executableScriptPlugin?: string,
  mcpByPlugin: Readonly<Record<string, HostMcpFixturePluginConfig>> = {},
  authored?: Readonly<{
    claudeHook?: Readonly<{ pluginName: string; matcher: string }>;
    skill?: Readonly<{ pluginName: string; markdown: string }>;
    extraFilesByPlugin?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  }>
): SelectedContent {
  const repositoryUrl = source.kind === "git" ? source.repositoryUrl : null;
  const customBytesByPluginPath = new Map<string, Uint8Array>();
  if (authored?.skill !== undefined) {
    const { pluginName, markdown } = authored.skill;
    customBytesByPluginPath.set(
      `${pluginName}\u0000skills/${pluginName}/SKILL.md`,
      encoder.encode(markdown)
    );
  }
  const claudeHook = authored?.claudeHook;
  const members = pluginNames.map((pluginName) =>
    member(
      pluginName,
      aliasesByPlugin[pluginName] ?? [],
      pluginName === executableScriptPlugin,
      repositoryUrl,
      mcpByPlugin[pluginName],
      customBytesByPluginPath,
      pluginName === claudeHook?.pluginName ? claudeHook.matcher : undefined,
      authored?.extraFilesByPlugin?.[pluginName]
    )
  );
  const payloads = members.map((entry) => {
    const payload = requireParsed(
      createAgentPluginPayload(
        entry.manifest.map((manifestEntry) => ({
          path: manifestEntry.path,
          mode: manifestEntry.mode,
          bytes:
            memberRawBytes.get(entry)?.get(manifestEntry.path) ??
            customBytesByPluginPath.get(`${entry.pluginId}\u0000${manifestEntry.path}`) ??
            expectedBytes(entry.pluginId, manifestEntry.path),
        }))
      )
    );
    return Object.freeze({ pluginId: entry.pluginId, payload });
  });
  const releaseInput = requireParsed(
    createAgentPluginReleaseInput({
      schemaVersion: 1,
      contentAuthority: CONTENT_AUTHORITY,
      members: payloads.map(({ pluginId }) => ({
        kind: "agent-plugin",
        pluginId,
        vendor: [],
        curation: [],
      })),
      ownershipClaims: [
        ...payloads.map(({ pluginId }) => ({
          kind: "skill" as const,
          identity: pluginId,
          ownerPluginId: pluginId,
        })),
        ...members.flatMap((entry) =>
          entry.aliases.map((identity) => ({
            kind: "alias" as const,
            identity,
            ownerPluginId: entry.pluginId,
          }))
        ),
      ],
      locks: [],
      qualityPolicies: [],
    })
  );
  const releases = payloads.map(({ pluginId, payload }) =>
    requireParsed(
      createAgentPluginRelease({
        releaseInput,
        pluginId,
        source: {
          sourceRepository: REPOSITORY_IDENTITY,
          sourceCommit: COMMIT,
          sourceTree: TREE,
        },
        payload,
      })
    )
  );
  const releaseSet = requireParsed(createAgentPluginReleaseSet({ releaseInput, releases }));
  const hostMcpServers = members
    .flatMap((entry) => {
      const extracted = extractPluginHostMcpServers({
        pluginId: entry.pluginId,
        packageJsonBytes: customBytesByPluginPath.get(`${entry.pluginId}\u0000package.json`),
        claudeManifestBytes:
          customBytesByPluginPath.get(`${entry.pluginId}\u0000.claude-plugin/plugin.json`) ??
          expectedBytes(entry.pluginId, ".claude-plugin/plugin.json"),
        codexManifestBytes:
          customBytesByPluginPath.get(`${entry.pluginId}\u0000.codex-plugin/plugin.json`) ??
          expectedBytes(entry.pluginId, ".codex-plugin/plugin.json"),
        mcpConfigBytes: customBytesByPluginPath.get(`${entry.pluginId}\u0000.mcp.json`),
      });
      return extracted.ok ? extracted.servers : [];
    })
    .sort(
      (left, right) =>
        compareText(left.name, right.name) || compareText(left.ownerPluginId, right.ownerPluginId)
    );
  const common = Object.freeze({
    contentAuthority: CONTENT_AUTHORITY,
    repositoryIdentity: REPOSITORY_IDENTITY,
    sourceCommit: COMMIT,
    sourceTree: TREE,
    releaseInputDigest: releaseInput.releaseInputDigest,
    marketplace: Object.freeze({ identity: CONTENT_AUTHORITY, source }),
    members: Object.freeze(
      releases.map((release) => {
        const antigravity = antigravityFactsForEntries(
          release.payload.entries.map((entry) => ({
            path: entry.path,
            mode: entry.mode,
            bytes: payloadEntryBytes(entry),
          })),
          repositoryUrl
        );
        return Object.freeze({
          pluginId: release.body.pluginId,
          aliases: release.body.aliases,
          payloadDigest: release.body.payloadDigest,
          releaseDigest: release.releaseDigest,
          manifest: release.body.payloadManifest,
          antigravityManifest: antigravity.manifest,
          ...(antigravity.projectionError === undefined
            ? {}
            : { antigravityProjectionError: antigravity.projectionError }),
          antigravityOmittedMcpServers: antigravity.omittedMcpServers,
        });
      })
    ),
    hostMcpServers: Object.freeze(hostMcpServers),
  });
  const content: SelectedContent =
    selectionKind === "targeted"
      ? Object.freeze({ ...common, selectionKind, releaseSetDigest: null })
      : Object.freeze({
          ...common,
          selectionKind,
          releaseSetDigest: releaseSet.releaseSetDigest,
        });
  workspaceFixtures.set(
    content,
    createProviderWorkspaceFixture(
      content,
      releaseInput,
      payloads,
      members,
      customBytesByPluginPath
    )
  );
  return content;
}

export function member(
  pluginName: string,
  aliases: readonly string[] = [],
  includeExecutableScript = false,
  repositoryUrl: string | null = REPOSITORY_URL,
  mcpConfig?: HostMcpFixturePluginConfig,
  customBytesByPluginPath?: Map<string, Uint8Array>,
  claudeHookMatcher?: string,
  extraFiles?: Readonly<Record<string, string>>
) {
  const pluginId = requirePluginId(pluginName);
  const codexManifest =
    mcpConfig?.codexPluginJson !== undefined
      ? encoder.encode(`${JSON.stringify(mcpConfig.codexPluginJson)}\n`)
      : encoder.encode(`{"name":"${pluginId}"}\n`);
  const claudeManifest =
    mcpConfig?.claudePluginJson !== undefined
      ? encoder.encode(`${JSON.stringify(mcpConfig.claudePluginJson)}\n`)
      : encoder.encode(`{"name":"${pluginId}"}\n`);
  const packageBytes =
    mcpConfig?.rawPackageText !== undefined
      ? encoder.encode(mcpConfig.rawPackageText)
      : mcpConfig?.packageJson !== undefined
        ? encoder.encode(`${JSON.stringify(mcpConfig.packageJson)}\n`)
        : mcpConfig?.hostMcpServers !== undefined
          ? encoder.encode(
              `${JSON.stringify({
                name: `@rawr-hq/plugin-${pluginId}`,
                version: "0.0.0",
                rawr: {
                  kind: "agent",
                  pluginContent: {
                    version: 1,
                    hostMcpServers: mcpConfig.hostMcpServers,
                  },
                  capability: pluginId,
                },
              })}\n`
            )
          : undefined;
  const mcpBytes =
    mcpConfig?.rawMcpText !== undefined
      ? encoder.encode(mcpConfig.rawMcpText)
      : mcpConfig?.mcpJson !== undefined
        ? encoder.encode(`${JSON.stringify(mcpConfig.mcpJson)}\n`)
        : undefined;
  if (customBytesByPluginPath !== undefined) {
    customBytesByPluginPath.set(`${pluginId}\u0000.claude-plugin/plugin.json`, claudeManifest);
    customBytesByPluginPath.set(`${pluginId}\u0000.codex-plugin/plugin.json`, codexManifest);
    if (packageBytes !== undefined) {
      customBytesByPluginPath.set(`${pluginId}\u0000package.json`, packageBytes);
    }
    if (mcpBytes !== undefined) {
      customBytesByPluginPath.set(`${pluginId}\u0000.mcp.json`, mcpBytes);
    }
  }
  const skill =
    customBytesByPluginPath?.get(`${pluginId}\u0000skills/${pluginId}/SKILL.md`) ??
    encoder.encode(
      `---\nname: ${pluginId}\ndescription: Example ${pluginId} skill\n---\n\n# ${pluginId}\n`
    );
  const reference = encoder.encode(`Reference for ${pluginId}\n`);
  const setupScript = encoder.encode("#!/bin/sh\nset -eu\n");
  const executableEntries = includeExecutableScript
    ? [{ path: "scripts/setup.sh", mode: 0o755 as const, bytes: setupScript }]
    : [];
  const packageEntries =
    packageBytes !== undefined
      ? [{ path: "package.json", mode: 0o644 as const, bytes: packageBytes }]
      : [];
  const mcpEntries =
    mcpBytes !== undefined ? [{ path: ".mcp.json", mode: 0o644 as const, bytes: mcpBytes }] : [];
  const hookEntries =
    claudeHookMatcher !== undefined
      ? [
          {
            path: "hooks/hooks.json",
            mode: 0o644 as const,
            bytes: encoder.encode(
              JSON.stringify({
                hooks: {
                  PreToolUse: [
                    {
                      matcher: claudeHookMatcher,
                      hooks: [
                        { type: "command", command: 'bun "${CLAUDE_PLUGIN_ROOT}/hooks/guard.ts"' },
                      ],
                    },
                  ],
                },
              })
            ),
          },
          {
            path: "hooks/guard.ts",
            mode: 0o644 as const,
            bytes: encoder.encode('import "./logic";\n'),
          },
          {
            path: "hooks/logic.ts",
            mode: 0o644 as const,
            bytes: encoder.encode("export {};\r\n"),
          },
        ]
      : [];
  const extraFileEntries =
    extraFiles === undefined
      ? []
      : Object.entries(extraFiles).map(([relativePath, text]) => ({
          path: relativePath,
          mode: 0o644 as const,
          bytes: encoder.encode(text),
        }));
  const overriddenPaths = new Set(extraFileEntries.map((entry) => entry.path));
  const rawEntries = [
    { path: ".claude-plugin/plugin.json", mode: 0o644 as const, bytes: claudeManifest },
    { path: ".codex-plugin/plugin.json", mode: 0o644 as const, bytes: codexManifest },
    ...packageEntries,
    ...mcpEntries,
    ...hookEntries,
    { path: `skills/${pluginId}/SKILL.md`, mode: 0o644 as const, bytes: skill },
    {
      path: `skills/${pluginId}/references/guide.md`,
      mode: 0o644 as const,
      bytes: reference,
    },
    ...executableEntries,
  ]
    .filter((entry) => !overriddenPaths.has(entry.path))
    .concat(extraFileEntries)
    .sort((left, right) => compareText(left.path, right.path));
  const rawBytesByPath = new Map(rawEntries.map((entry) => [entry.path, entry.bytes] as const));
  const payload = requireParsed(createAgentPluginPayload(rawEntries));
  const antigravity = antigravityFactsForEntries(rawEntries, repositoryUrl);
  const constructed = Object.freeze({
    pluginId,
    aliases: Object.freeze(aliases.map(requireOwnershipIdentity)),
    payloadDigest: payload.payloadDigest,
    releaseDigest: requireParsed(
      parseReleaseDigest(`rd1_${(pluginName === "cognition" ? "b" : "d").repeat(64)}`)
    ),
    manifest: Object.freeze(rawEntries.map((entry) => file(entry.path, entry.bytes, entry.mode))),
    antigravityManifest: antigravity.manifest,
    ...(antigravity.projectionError === undefined
      ? {}
      : { antigravityProjectionError: antigravity.projectionError }),
    antigravityOmittedMcpServers: antigravity.omittedMcpServers,
  });
  memberRawBytes.set(constructed, rawBytesByPath);
  return constructed;
}

export function createCurrentMainSelection(
  override?: CurrentMainSelectionResult
): CurrentMainSelectionResult {
  const content = override === undefined ? selectedContent() : undefined;
  const result: CurrentMainSelectionResult =
    override ??
    ({
      kind: "CURRENT_ELIGIBLE",
      selection: {
        schemaVersion: 3,
        channel: "current-main",
        contentAuthority: CONTENT_AUTHORITY,
        sourceRepositoryIdentity: REPOSITORY_IDENTITY,
        sourceRepositoryUrl: REPOSITORY_URL,
        sourceRef: SOURCE_REF,
        contentCommit: COMMIT,
        contentTree: TREE,
        releaseInputDigest: content!.releaseInputDigest,
      },
    } satisfies CurrentMainSelectionResult);
  return Object.freeze(result);
}

export interface ProviderLifecycleClientFixture {
  readonly client: Client;
  readonly resourceCalls: string[];
  readonly gitMarketplaceEntries: readonly DisposableContentTreeEntry[];
  readonly materializationCalls: MaterializeContentTreeInput[];
  readonly materializedRoots: string[];
  readonly remoteObservationCalls: ObserveRemoteInput[];
}

interface ProviderLifecycleFixtureOptions {
  readonly failSecondCurrentMainOpening?: boolean;
  readonly secondSelectionContent?: SelectedContent;
  readonly sourceRef?: string;
  readonly workspaceRoot?: string;
  readonly transformContentWorkspace?: (
    resource: ContentWorkspaceResource<never>
  ) => ContentWorkspaceResource<never>;
  readonly onContentTreeEvent?: (event: "materialized", root: string) => void;
  readonly remoteCommit?: string;
  readonly childProcess?: ChildProcessResource;
  readonly remoteFailure?: VersionedContentFailure;
  readonly remoteTree?: string;
}

export function createProviderLifecycleClient(
  content: SelectedContent,
  nativeProviders: NativeAgentProviderResources,
  options: ProviderLifecycleFixtureOptions = {}
): ProviderLifecycleClientFixture {
  const fixture = workspaceFixtures.get(content);
  if (fixture === undefined) {
    throw new Error("Provider content was not created by the owner-local fixture");
  }
  const secondFixture =
    options.secondSelectionContent === undefined
      ? undefined
      : workspaceFixtures.get(options.secondSelectionContent);
  if (options.secondSelectionContent !== undefined && secondFixture === undefined) {
    throw new Error("Second Provider content was not created by the owner-local fixture");
  }
  const resourceCalls: string[] = [];
  const materializationCalls: MaterializeContentTreeInput[] = [];
  const materializedRoots: string[] = [];
  const remoteObservationCalls: ObserveRemoteInput[] = [];
  const baseContentWorkspace = providerContentWorkspace(
    fixture,
    secondFixture,
    resourceCalls,
    materializationCalls,
    materializedRoots,
    options
  );
  const contentWorkspace =
    options.transformContentWorkspace?.(baseContentWorkspace) ?? baseContentWorkspace;
  const versionedContent = providerVersionedContent(content, remoteObservationCalls, options);
  return {
    client: createLifecycleTestClient({
      ...(options.childProcess === undefined ? {} : { childProcess: options.childProcess }),
      contentWorkspace,
      nativeProviders,
      versionedContent,
    }),
    resourceCalls,
    gitMarketplaceEntries: fixture.marketplaceEntries,
    materializationCalls,
    materializedRoots,
    remoteObservationCalls,
  };
}

function providerVersionedContent(
  content: SelectedContent,
  calls: ObserveRemoteInput[],
  options: ProviderLifecycleFixtureOptions
): VersionedContentResource<never> {
  return Object.freeze({
    ...unavailableVersionedContent(),
    observeRemote: (input: ObserveRemoteInput) => {
      calls.push(input);
      if (options.remoteFailure !== undefined) return Effect.fail(options.remoteFailure);
      return Effect.succeed(
        Object.freeze({
          ...input,
          commit: options.remoteCommit ?? content.sourceCommit,
          tree: options.remoteTree ?? content.sourceTree,
          objectFormat: "sha1" as const,
          entries: Object.freeze([]),
        })
      );
    },
  });
}

interface ProviderWorkspaceFixture {
  readonly sourceRef: string;
  readonly recordBytes: Uint8Array;
  readonly releaseInputBytes: Uint8Array;
  readonly treeEntries: readonly ContentTreeEntry[];
  readonly bytesByBlob: ReadonlyMap<string, Uint8Array>;
  readonly marketplaceEntries: readonly DisposableContentTreeEntry[];
  readonly customBytesByPluginPath: ReadonlyMap<string, Uint8Array>;
}

function createProviderWorkspaceFixture(
  content: SelectedContent,
  releaseInput: Parameters<typeof canonicalSerializeAgentPluginReleaseInput>[0],
  payloads: readonly Readonly<{ pluginId: PluginId; payload: AgentPluginPayload }>[],
  members: readonly ReturnType<typeof member>[],
  customBytesByPluginPath: ReadonlyMap<string, Uint8Array> = new Map()
): ProviderWorkspaceFixture {
  const bytesByPath = new Map<string, Uint8Array>();
  const modeByPath = new Map<string, DisposableContentTreeEntry["mode"]>();
  const releaseInputBytes = canonicalSerializeAgentPluginReleaseInput(releaseInput);
  bytesByPath.set(CURRENT_MAIN_V3_RELEASE_INPUT_PATH, releaseInputBytes);
  bytesByPath.set(
    ".agents/plugins/marketplace.json",
    encoder.encode(
      `${JSON.stringify(
        {
          name: CONTENT_AUTHORITY,
          plugins: members.map(({ pluginId }) => ({
            name: pluginId,
            source: { source: "local", path: `./plugins/agents/${pluginId}` },
            policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
            category: "agent",
          })),
        },
        null,
        2
      )}\n`
    )
  );
  bytesByPath.set(
    ".claude-plugin/marketplace.json",
    encoder.encode(
      `${JSON.stringify(
        {
          $schema: "https://anthropic.com/claude-code/marketplace.schema.json",
          name: CONTENT_AUTHORITY,
          owner: { name: "RAWR HQ" },
          plugins: members.map(({ pluginId }) => ({
            name: pluginId,
            source: `./plugins/agents/${pluginId}`,
            description: `${pluginId} agent plugin`,
          })),
        },
        null,
        2
      )}\n`
    )
  );
  for (const { pluginId, payload } of payloads) {
    for (const entry of payload.entries) {
      bytesByPath.set(`plugins/agents/${pluginId}/${entry.path}`, payloadEntryBytes(entry));
      modeByPath.set(
        `plugins/agents/${pluginId}/${entry.path}`,
        entry.mode === 0o755 ? "100755" : "100644"
      );
    }
  }
  const bytesByBlob = new Map<string, Uint8Array>();
  const treeEntries = [...bytesByPath.entries()]
    .sort(([left], [right]) => compareText(left, right))
    .map(([path, bytes], index) => {
      const blob = (index + 10).toString(16).padStart(40, "0");
      bytesByBlob.set(blob, bytes);
      return Object.freeze({ path, mode: modeByPath.get(path) ?? "100644", blob });
    });
  const marketplaceEntries = treeEntries
    .filter(({ path }) => path !== CURRENT_MAIN_V3_RELEASE_INPUT_PATH)
    .map(({ path, mode, blob }) => {
      const bytes = bytesByBlob.get(blob);
      if (bytes === undefined) throw new Error(`Missing provider fixture blob ${blob}`);
      return Object.freeze({
        path,
        mode: mode === "100755" ? "100755" : "100644",
        bytes: new Uint8Array(bytes),
      });
    });
  const fixtureSourceRef =
    content.marketplace.source.kind === "git" &&
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(content.marketplace.source.revision)
      ? `refs/tags/${content.marketplace.source.revision}`
      : SOURCE_REF;
  const selection = createCurrentMainSelection({
    kind: "CURRENT_ELIGIBLE",
    selection: {
      schemaVersion: 3,
      channel: "current-main",
      contentAuthority: content.contentAuthority,
      sourceRepositoryIdentity: content.repositoryIdentity,
      sourceRepositoryUrl: REPOSITORY_URL,
      sourceRef: fixtureSourceRef,
      contentCommit: content.sourceCommit,
      contentTree: content.sourceTree,
      releaseInputDigest: content.releaseInputDigest,
    },
  });
  if (selection.kind !== "CURRENT_ELIGIBLE") throw new Error("Invalid current-main fixture");
  return Object.freeze({
    sourceRef: fixtureSourceRef,
    recordBytes: canonicalSerializeCurrentMainRecord(selection.selection),
    releaseInputBytes,
    treeEntries: Object.freeze(treeEntries),
    bytesByBlob,
    marketplaceEntries: Object.freeze(marketplaceEntries),
    customBytesByPluginPath,
  });
}

function providerContentWorkspace(
  fixture: ProviderWorkspaceFixture,
  secondFixture: ProviderWorkspaceFixture | undefined,
  calls: string[],
  materializations: MaterializeContentTreeInput[],
  materializedRoots: string[],
  options: ProviderLifecycleFixtureOptions
): ContentWorkspaceResource<never> {
  let activeFixture = fixture;
  let mainInspections = 0;
  const effectiveWorkspaceRoot = options.workspaceRoot ?? testRequest.contentWorkspace.locator;
  const workspaceAnchor = Object.freeze({
    root: effectiveWorkspaceRoot,
    rootDevice: "provider-fixture-device",
    rootInode: "provider-fixture-inode",
    refName: testRequest.contentWorkspace.refName,
    commit: COMMIT,
    refCommit: COMMIT,
    tree: TREE,
    objectFormat: "sha1" as const,
    remoteUrls: Object.freeze([REPOSITORY_URL]),
  });
  return Object.freeze({
    ...unavailableContentWorkspace(),
    inspectGitWorkspace: () =>
      Effect.sync(() => {
        calls.push("inspect-workspace");
        return workspaceAnchor;
      }),
    inspectGitRef: (input: Parameters<ContentWorkspaceResource<never>["inspectGitRef"]>[0]) =>
      Effect.suspend(() => {
        calls.push(`inspect:${input.refName}`);
        if (input.refName === CURRENT_MAIN_V3_CANONICAL_REF) {
          mainInspections += 1;
          if (options.failSecondCurrentMainOpening === true && mainInspections === 4) {
            return Effect.fail(
              contentWorkspaceFailure(
                "inspect-git-ref",
                "GitFailed",
                "Second current-main selection is unavailable"
              )
            );
          }
          if (mainInspections === 4 && secondFixture !== undefined) {
            activeFixture = secondFixture;
          }
        }
        const isContent = input.refName === (options.sourceRef ?? activeFixture.sourceRef);
        return Effect.succeed({
          root: effectiveWorkspaceRoot,
          refName: input.refName,
          commit: isContent ? COMMIT : HEAD_COMMIT,
          tree: isContent ? TREE : HEAD_TREE,
          objectFormat: "sha1" as const,
          remoteUrls: Object.freeze([REPOSITORY_URL]),
        });
      }),
    readGitBlobAtPath: (
      input: Parameters<ContentWorkspaceResource<never>["readGitBlobAtPath"]>[0]
    ) =>
      Effect.sync(() => {
        calls.push(`read-at:${input.path}`);
        const record = input.path === CURRENT_MAIN_V3_RECORD_PATH;
        return {
          refCommit: record ? HEAD_COMMIT : COMMIT,
          commit: record ? HEAD_COMMIT : COMMIT,
          tree: record ? HEAD_TREE : TREE,
          blob: record ? "7".repeat(40) : "8".repeat(40),
          bytes: record ? activeFixture.recordBytes : activeFixture.releaseInputBytes,
        };
      }),
    isLocalGitAncestor: () =>
      Effect.sync(() => {
        calls.push("ancestry");
        return true;
      }),
    readGitTree: (input: Parameters<ContentWorkspaceResource<never>["readGitTree"]>[0]) =>
      Effect.sync(() => {
        calls.push("read-tree");
        return Object.freeze(
          activeFixture.treeEntries.filter((entry) =>
            input.paths.some((path) => entry.path === path || entry.path.startsWith(`${path}/`))
          )
        );
      }),
    readGitBlob: ({ blob }: Parameters<ContentWorkspaceResource<never>["readGitBlob"]>[0]) =>
      Effect.sync(() => {
        calls.push(`read-blob:${blob}`);
        const bytes = activeFixture.bytesByBlob.get(blob);
        if (bytes === undefined) throw new Error(`Missing provider fixture blob ${blob}`);
        return bytes;
      }),
    readGitBlobs: ({ blobs }: Parameters<ContentWorkspaceResource<never>["readGitBlobs"]>[0]) =>
      Effect.sync(() => {
        calls.push("read-blobs");
        return Object.freeze(
          blobs.map((blob) => {
            const bytes = activeFixture.bytesByBlob.get(blob);
            if (bytes === undefined) throw new Error(`Missing provider fixture blob ${blob}`);
            return Object.freeze({ blob, bytes });
          })
        );
      }),
    captureGitWorkspaceEvidence: (
      input: Parameters<ContentWorkspaceResource<never>["captureGitWorkspaceEvidence"]>[0]
    ) =>
      Effect.sync(() => {
        calls.push("capture-evidence");
        const trackedFlags = Object.freeze(
          input.admittedPaths.map((path) =>
            Object.freeze({
              path,
              status: "Cached" as const,
              assumeUnchanged: false,
            })
          )
        );
        const worktreeObjectIds = Object.freeze(
          input.admittedPaths.map((path) => {
            const entry = activeFixture.treeEntries.find((candidate) => candidate.path === path);
            if (entry === undefined) {
              throw new Error(`Missing provider fixture tree entry ${path}`);
            }
            return Object.freeze({ path, objectId: entry.blob });
          })
        );
        return Object.freeze({
          openingAnchor: workspaceAnchor,
          openingStatus: new Uint8Array(),
          openingTrackedFlags: trackedFlags,
          worktreeObjectIds,
          indexEntries: new Uint8Array(),
          closingAnchor: workspaceAnchor,
          closingStatus: new Uint8Array(),
          closingTrackedFlags: trackedFlags,
        });
      }),
    readFile: (input: Parameters<ContentWorkspaceResource<never>["readFile"]>[0]) =>
      Effect.sync(() => {
        calls.push(`read-file:${input.path}`);
        const entry = activeFixture.treeEntries.find((candidate) => candidate.path === input.path);
        const bytes = entry === undefined ? undefined : activeFixture.bytesByBlob.get(entry.blob);
        if (bytes === undefined) throw new Error(`Missing provider fixture file ${input.path}`);
        return bytes;
      }),
    materializeContentTree: (
      input: Parameters<ContentWorkspaceResource<never>["materializeContentTree"]>[0]
    ) =>
      Effect.sync(() => {
        const root = `${input.parentRoot}/${input.directoryName}`;
        calls.push("materialize-tree");
        materializations.push(input);
        materializedRoots.push(root);
        options.onContentTreeEvent?.("materialized", root);
        return Object.freeze({ root });
      }),
  });
}

function contentWorkspaceFailure(
  operation: ContentWorkspaceFailure["operation"],
  reason: ContentWorkspaceFailure["reason"],
  detail: string
): ContentWorkspaceFailure {
  return { _tag: "ContentWorkspaceFailure", operation, reason, detail };
}

interface FakeNativeSessionInput {
  readonly target: ProviderTarget;
  readonly content: SelectedContent;
  readonly marketplace?: "exact" | "stale" | "unrelated" | "foreign-local" | "ambiguous" | "absent";
  readonly observeCodexMarketplaceRevision?: boolean;
  readonly installed?: readonly string[];
  readonly disabled?: readonly string[];
  readonly omitted?: readonly string[];
  readonly codexConfiguredPluginSelectors?: readonly string[];
  readonly hideCodexPluginOnMarketplaceAdd?: string;
  readonly hideCodexCatalogDuringRefresh?: boolean;
  readonly codexVersion?: string;
  readonly staleFiles?: readonly string[];
  readonly mcpServers?: readonly NativeProviderMcpServerObservation[];
  readonly managedMcpServers?: readonly NativeManagedMcpServerRecord[];
  readonly cascadeRemovePluginsOnMarketplaceRemove?: boolean;
  readonly probeOverride?: () => Effect.Effect<
    NativeProviderCapabilities,
    NativeAgentProviderFailure
  >;
  readonly onMutation?: () => void;
  readonly onInventory?: () => void;
}

class FakeNativeSessionBase<const Provider extends ProviderTarget["provider"]> {
  readonly provider: Provider;
  readonly home: string;
  readonly calls: string[] = [];
  readonly inventoryOptionsCalls: Array<NativeProviderInventoryOptions | undefined> = [];
  readonly fileReadRequests: NativeProviderPluginFilesReadInput[] = [];
  /** Selectors whose multi-plugin read outcome is `Unavailable`. */
  readonly unavailablePluginFiles = new Set<string>();
  inventoryFailureCount = 0;
  inventoryFailureAfterInstall = false;
  inventoryFailureAfterMarketplaceRemove = false;
  inventoryFailureAfterMcpAdd = false;
  inventoryFailureAfterMcpRemove = false;
  installFailure: "before" | "command-failed" | "after" | null = null;
  marketplaceAddFailure: "before" | "after" | null = null;
  marketplaceRemoveFailure: "before" | "after" | null = null;
  mcpAddFailure: "before" | "command-failed" | "after" | null = null;
  mcpRemoveFailure: "before" | "command-failed" | "after" | null = null;
  cascadeRemovePluginsOnMarketplaceRemove = false;
  malformedCapabilities = false;
  omitPluginUpdateCapability = false;
  malformedFileBatch = false;
  malformedInventory = false;
  mcpConfigFailure = false;
  omitCompleteTreeMatches = false;
  omitObservedFileMode = false;
  observeCodexMarketplaceRevision = false;
  retainCodexPluginConfigOnRemoval = false;
  codexPluginConfigObservationMissing = false;
  probeFailure = false;
  installBadFiles = false;
  protected inventoryValue: NativeProviderInventory;
  protected readonly content: SelectedContent;
  private readonly codexConfiguredPluginSelectors: Set<string>;
  private readonly codexDisabledPluginSelectors = new Set<string>();
  private readonly hideCodexCatalogDuringRefresh: boolean;
  private readonly codexVersion: string;
  private readonly hideCodexPluginOnMarketplaceAdd: string | undefined;
  private readonly files = new Map<string, Uint8Array>();
  private readonly fileModes = new Map<string, 0o644 | 0o755>();
  private readonly antigravityLedger = new Map<
    string,
    Readonly<{ marketplaceIdentity: string; treeSha256: string }>
  >();
  private readonly probeOverride?: () => Effect.Effect<
    NativeProviderCapabilities,
    NativeAgentProviderFailure
  >;
  protected readonly onMutation?: () => void;
  private readonly onInventory?: () => void;
  private readonly addedMarketplaceSources: NativeMarketplaceSource[] = [];

  constructor(provider: Provider, input: FakeNativeSessionInput) {
    if (input.target.provider !== provider) {
      throw new Error(`Fake ${provider} session received a ${input.target.provider} target`);
    }
    this.provider = provider;
    this.home = input.target.home;
    this.content = input.content;
    this.codexConfiguredPluginSelectors = new Set(input.codexConfiguredPluginSelectors);
    this.hideCodexPluginOnMarketplaceAdd = input.hideCodexPluginOnMarketplaceAdd;
    this.hideCodexCatalogDuringRefresh = input.hideCodexCatalogDuringRefresh ?? false;
    this.codexVersion = input.codexVersion ?? "fixture-1";
    this.probeOverride = input.probeOverride;
    this.onMutation = input.onMutation;
    this.onInventory = input.onInventory;
    this.cascadeRemovePluginsOnMarketplaceRemove =
      input.cascadeRemovePluginsOnMarketplaceRemove ?? false;
    this.observeCodexMarketplaceRevision = input.observeCodexMarketplaceRevision ?? false;
    const marketplaces =
      input.marketplace === "absent"
        ? []
        : [
            marketplace(
              input.content,
              input.marketplace ?? "exact",
              this.provider,
              this.observeCodexMarketplaceRevision
            ),
          ];
    const installed = [...(input.installed ?? [])];
    const omitted = [...(input.omitted ?? [])];
    const plugins = [...installed, ...omitted]
      .map((name) => plugin(name, this.provider, !(input.disabled ?? []).includes(name)))
      .sort((left, right) => compareText(left.selector, right.selector));
    const mcpServers = [...(input.mcpServers ?? [])].sort((left, right) =>
      compareText(left.name, right.name)
    );
    const managedMcpServers = [...(input.managedMcpServers ?? [])]
      .map((entry) => Object.freeze({ ...entry }))
      .sort((left, right) => compareText(left.name, right.name));
    this.inventoryValue = {
      provider: this.provider,
      marketplaces,
      plugins,
      mcpServers,
      managedMcpServers,
    };
    for (const name of installed) {
      const selected = input.content.members.find((entry) => entry.pluginId === name);
      if (selected !== undefined)
        this.writeSelectedFiles(selected, (input.staleFiles ?? []).includes(name));
    }
    if (this.provider === "antigravity") {
      const repositoryUrl =
        input.content.marketplace.source.kind === "git"
          ? input.content.marketplace.source.repositoryUrl
          : null;
      for (const name of omitted) {
        const omittedMember = member(name, [], false, repositoryUrl);
        this.writeSelectedFiles(omittedMember, false);
      }
    }
  }

  probe(): Effect.Effect<NativeProviderCapabilities, NativeAgentProviderFailure> {
    this.calls.push("probe");
    if (this.probeOverride !== undefined) return this.probeOverride();
    if (this.probeFailure) {
      return Effect.fail(
        failure(this.provider, "probe", "started", "fixture capability probe failure")
      );
    }
    const capabilities =
      this.provider === "codex"
        ? ({
            provider: "codex",
            home: this.home,
            version: this.codexVersion,
            capabilities: [
              "marketplace-list",
              "marketplace-add",
              "marketplace-remove",
              "plugin-list",
              "plugin-install",
              "plugin-remove",
              "mcp-list",
              "mcp-add",
              "mcp-remove",
            ],
          } satisfies NativeProviderCapabilities)
        : this.provider === "antigravity"
          ? ({
              provider: "antigravity",
              home: this.home,
              version: "fixture-1",
              capabilities: [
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
              ],
            } satisfies NativeProviderCapabilities)
          : ({
              provider: "claude",
              home: this.home,
              version: "fixture-1",
              capabilities: [
                "marketplace-list",
                "marketplace-add",
                "marketplace-remove",
                "marketplace-update",
                "plugin-list",
                "plugin-install",
                "plugin-enable",
                "plugin-disable",
                "plugin-remove",
                ...(this.omitPluginUpdateCapability ? [] : ["plugin-update" as const]),
                "mcp-list",
                "mcp-add",
                "mcp-remove",
              ],
            } satisfies NativeProviderCapabilities);
    if (this.malformedCapabilities) {
      Reflect.deleteProperty(capabilities, "home");
    }
    return Effect.succeed(capabilities);
  }

  inventory(
    options?: NativeProviderInventoryOptions
  ): Effect.Effect<NativeProviderInventory, NativeAgentProviderFailure> {
    return Effect.suspend(() => {
      this.onInventory?.();
      this.calls.push("inventory");
      this.inventoryOptionsCalls.push(options);
      if (this.inventoryFailureCount > 0) {
        this.inventoryFailureCount -= 1;
        return Effect.fail(
          failure(this.provider, "inventory", "started", "fixture inventory failure")
        );
      }
      if (this.malformedInventory) {
        Reflect.deleteProperty(this.inventoryValue, "provider");
      }
      const observeMcp =
        (options?.observeMcpServers ?? true) ||
        (options?.relevantOwnerPluginIds === undefined
          ? this.inventoryValue.managedMcpServers.length > 0
          : this.inventoryValue.managedMcpServers.some((entry) =>
              options.relevantOwnerPluginIds!.includes(entry.ownerPluginId)
            ));
      if (!this.malformedInventory && observeMcp && this.mcpConfigFailure) {
        return Effect.fail(
          failure(
            this.provider,
            "inventory",
            "not-started",
            "fixture MCP config failure",
            "InvalidJson"
          )
        );
      }
      if (this.provider === "antigravity") {
        if (this.malformedInventory) return Effect.succeed(this.inventoryValue);
        const reconciledPlugins = this.inventoryValue.plugins
          .map((entry) => {
            if (
              entry.marketplaceIdentity.startsWith("imported-") ||
              entry.marketplaceIdentity === "unmanaged-local"
            ) {
              return entry;
            }
            if (!/^[a-z0-9][a-z0-9._-]*$/u.test(entry.name)) {
              return Object.freeze({
                ...entry,
                marketplaceIdentity: "antigravity-marketplace",
                selector: `${entry.name}@antigravity-marketplace`,
              });
            }
            const ledgerEntry = this.antigravityLedger.get(entry.name);
            const liveTreeSha256 = this.computeAntigravityTreeSha256(entry.name);
            const matched =
              ledgerEntry !== undefined &&
              liveTreeSha256 !== null &&
              liveTreeSha256 === ledgerEntry.treeSha256;
            const marketplaceIdentity = matched
              ? ledgerEntry.marketplaceIdentity
              : "antigravity-marketplace";
            return Object.freeze({
              ...entry,
              marketplaceIdentity,
              selector: `${entry.name}@${marketplaceIdentity}`,
            });
          })
          .sort((left, right) => compareText(left.selector, right.selector));
        return Effect.succeed({
          ...this.inventoryValue,
          plugins: reconciledPlugins,
          mcpServers: observeMcp ? this.inventoryValue.mcpServers : [],
        });
      }
      const marketplaceIdentity = options?.observePluginConfigForMarketplace;
      const pluginConfig =
        this.provider === "codex" &&
        marketplaceIdentity !== undefined &&
        !this.codexPluginConfigObservationMissing
          ? {
              marketplaceIdentity,
              selectors: [...this.codexConfiguredPluginSelectors]
                .filter(
                  (selector) => selector.slice(selector.indexOf("@") + 1) === marketplaceIdentity
                )
                .sort(compareText),
              disabledSelectors: [...this.codexDisabledPluginSelectors]
                .filter(
                  (selector) => selector.slice(selector.indexOf("@") + 1) === marketplaceIdentity
                )
                .sort(compareText),
            }
          : undefined;
      const plugins =
        this.provider === "codex" &&
        this.hideCodexCatalogDuringRefresh &&
        !this.inventoryValue.marketplaces.some(
          (entry) => entry.identity === this.content.marketplace.identity
        )
          ? this.inventoryValue.plugins.filter(
              (entry) => entry.marketplaceIdentity !== this.content.marketplace.identity
            )
          : this.inventoryValue.plugins;
      return Effect.succeed({
        ...this.inventoryValue,
        plugins,
        ...(pluginConfig === undefined ? {} : { pluginConfig }),
        ...(this.provider === "codex" && options?.observeRuntimeCapabilities
          ? {
              codexSkillOverrides: this.inventoryValue.codexSkillOverrides ?? {
                names: [],
                hasPaths: false,
              },
            }
          : {}),
        mcpServers: observeMcp ? this.inventoryValue.mcpServers : [],
      });
    });
  }

  readPluginFiles(
    input: NativeProviderPluginFilesReadInput
  ): Effect.Effect<NativeProviderPluginFiles> {
    return Effect.sync(() => {
      this.fileReadRequests.push(input);
      this.calls.push(
        `read-batch:${input.selector}:${input.files.map((file) => file.relativePath).join(",")}`
      );
      const files = Object.freeze(
        input.files.map((file) => {
          const key = `${input.selector}\u0000${file.relativePath}`;
          const bytes = this.files.get(key);
          if (bytes === undefined) {
            return Object.freeze({ kind: "Missing" as const, relativePath: file.relativePath });
          }
          if (bytes.byteLength > file.maxBytes) {
            return Object.freeze({ kind: "TooLarge" as const, relativePath: file.relativePath });
          }
          const observedMode =
            this.fileModes.get(key) === 0o755 ? ("0755" as const) : ("0644" as const);
          return Object.freeze({
            kind: "Read" as const,
            relativePath: file.relativePath,
            byteLength: bytes.byteLength,
            ...(file.mode === undefined || this.omitObservedFileMode ? {} : { mode: observedMode }),
            contentBase64: Buffer.from(bytes).toString("base64"),
          });
        })
      );
      const checkTree = input.verifyCompleteTree === true && !this.omitCompleteTreeMatches;
      let completeTreeMatches = false;
      if (checkTree) {
        const prefix = `${input.selector}\u0000`;
        let installedCount = 0;
        for (const key of this.files.keys()) {
          if (key.startsWith(prefix)) installedCount += 1;
        }
        completeTreeMatches =
          installedCount === input.files.length &&
          files.every(
            (entry, index) =>
              entry.kind === "Read" &&
              (this.omitObservedFileMode || entry.mode === input.files[index]?.mode)
          );
      }
      const observed = {
        selector: input.selector,
        files,
        ...(checkTree ? { completeTreeMatches } : {}),
      };
      if (this.malformedFileBatch) {
        Reflect.deleteProperty(observed, "selector");
      }
      return Object.freeze(observed);
    });
  }

  readPluginFileBatches(
    input: NativeProviderPluginFileBatchesReadInput
  ): Effect.Effect<NativeProviderPluginFileBatches> {
    return Effect.suspend(() => {
      this.calls.push(`read-batches:${input.plugins.map((plugin) => plugin.selector).join(",")}`);
      return Effect.forEach(
        input.plugins,
        (plugin): Effect.Effect<NativeProviderPluginFileBatches["plugins"][number]> =>
          this.unavailablePluginFiles.has(plugin.selector)
            ? Effect.succeed(
                Object.freeze({
                  kind: "Unavailable" as const,
                  selector: plugin.selector,
                  reason: "FilesystemFailed" as const,
                  detail: "fixture plugin files unavailable",
                })
              )
            : this.readPluginFiles(plugin).pipe(
                Effect.map((observation) =>
                  Object.freeze({ kind: "Observed" as const, observation })
                )
              )
      ).pipe(Effect.map((plugins) => Object.freeze({ plugins: Object.freeze(plugins) })));
    });
  }

  addMarketplace(source: NativeMarketplaceSource) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push("mutate:marketplace-add");
      if (this.marketplaceAddFailure === "before") {
        return Effect.fail(
          failure(
            this.provider,
            "marketplace-add",
            "not-started",
            "fixture marketplace add refusal"
          )
        );
      }
      this.addedMarketplaceSources.push(source);
      this.inventoryValue = {
        ...this.inventoryValue,
        plugins: this.inventoryValue.plugins.filter(
          (entry) => entry.selector !== this.hideCodexPluginOnMarketplaceAdd
        ),
        marketplaces: [
          {
            identity: this.content.marketplace.identity,
            source:
              source.kind === "git"
                ? {
                    kind: "git" as const,
                    repositoryUrl: source.repositoryUrl,
                    revision:
                      this.provider === "codex" && !this.observeCodexMarketplaceRevision
                        ? null
                        : source.revision,
                  }
                : { kind: "local" as const, root: source.root },
            installedRoot: `/tmp/${this.provider}-home/marketplaces/${this.content.marketplace.identity}`,
          },
        ],
      };
      if (this.marketplaceAddFailure === "after") {
        this.marketplaceAddFailure = null;
        return Effect.fail(
          failure(
            this.provider,
            "marketplace-add",
            "command-returned",
            "fixture marketplace add uncertainty"
          )
        );
      }
      return Effect.succeed({
        provider: this.provider,
        operation: "marketplace-add" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }

  removeMarketplace(input: Readonly<{ identity: string }>) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push("mutate:marketplace-remove");
      if (this.marketplaceRemoveFailure === "before") {
        return Effect.fail(
          failure(this.provider, "marketplace-remove", "not-started", "fixture removal refusal")
        );
      }
      const remainingPlugins = this.cascadeRemovePluginsOnMarketplaceRemove
        ? this.inventoryValue.plugins.filter(
            (entry) => entry.marketplaceIdentity !== input.identity
          )
        : this.inventoryValue.plugins;
      if (this.cascadeRemovePluginsOnMarketplaceRemove) {
        for (const removed of this.inventoryValue.plugins) {
          if (removed.marketplaceIdentity !== input.identity) continue;
          for (const key of [...this.files.keys()]) {
            if (key.startsWith(`${removed.selector}\u0000`)) this.files.delete(key);
          }
        }
      }
      this.inventoryValue = {
        ...this.inventoryValue,
        marketplaces: [],
        plugins: remainingPlugins,
      };
      if (this.inventoryFailureAfterMarketplaceRemove) {
        this.inventoryFailureAfterMarketplaceRemove = false;
        this.inventoryFailureCount += 1;
      }
      if (this.marketplaceRemoveFailure === "after") {
        this.marketplaceRemoveFailure = null;
        return Effect.fail(
          failure(
            this.provider,
            "marketplace-remove",
            "command-returned",
            "fixture removal uncertainty"
          )
        );
      }
      return Effect.succeed({
        provider: this.provider,
        operation: "marketplace-remove" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }

  installPlugin(input: Readonly<{ selector: string }>) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push(`mutate:plugin-install:${input.selector}`);
      if (this.installFailure === "before") {
        return Effect.fail(
          failure(this.provider, "plugin-install", "not-started", "fixture install refusal")
        );
      }
      if (this.installFailure === "command-failed") {
        this.installFailure = null;
        return Effect.fail(
          failure(this.provider, "plugin-install", "command-returned", "fixture install failure")
        );
      }
      const name = input.selector.slice(0, input.selector.indexOf("@"));
      const selected = this.content.members.find((entry) => entry.pluginId === name);
      if (selected === undefined) return Effect.die(new Error(`Unknown fixture plugin ${name}`));
      this.upsertPlugin(plugin(name, this.provider, this.provider === "codex"));
      this.writeSelectedFiles(selected, this.installBadFiles);
      if (this.inventoryFailureAfterInstall) {
        this.inventoryFailureAfterInstall = false;
        this.inventoryFailureCount += 1;
      }
      if (this.installFailure === "after") {
        this.installFailure = null;
        return Effect.fail(
          failure(
            this.provider,
            "plugin-install",
            "command-returned",
            "fixture install uncertainty"
          )
        );
      }
      return Effect.succeed({
        provider: this.provider,
        operation: "plugin-install" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }

  removePlugin(input: Readonly<{ selector: string }>) {
    return Effect.sync(() => {
      this.onMutation?.();
      this.calls.push(`mutate:plugin-remove:${input.selector}`);
      const removedName = input.selector.slice(0, input.selector.indexOf("@"));
      this.antigravityLedger.delete(removedName);
      if (!this.retainCodexPluginConfigOnRemoval) {
        this.setCodexPluginConfigured(input.selector, false);
      }
      this.inventoryValue = {
        ...this.inventoryValue,
        plugins: this.inventoryValue.plugins.filter(
          (entry) =>
            entry.selector !== input.selector &&
            (this.provider === "codex" || entry.name !== removedName)
        ),
      };
      for (const key of [...this.files.keys()]) {
        if (
          key.startsWith(`${input.selector}\u0000`) ||
          key.startsWith(`${removedName}@rawr-hq\u0000`)
        ) {
          this.files.delete(key);
          this.fileModes.delete(key);
        }
      }
      return {
        provider: this.provider,
        operation: "plugin-remove" as const,
        commandPhase: "command-returned" as const,
      };
    });
  }

  addMcpServer(input: Readonly<{ name: string; url: string; ownerPluginId: string }>) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push(`mutate:mcp-add:${input.name}:${input.url}:${input.ownerPluginId}`);
      const previousLedger = [...this.inventoryValue.managedMcpServers];
      const previousEntry = previousLedger.find((entry) => entry.name === input.name);
      const existingLive = this.inventoryValue.mcpServers.find(
        (entry) => entry.name === input.name
      );
      if (
        existingLive !== undefined &&
        (previousEntry === undefined ||
          existingLive.transport !== "http" ||
          existingLive.url !== previousEntry.url)
      ) {
        return Effect.fail(
          failure(
            this.provider,
            "mcp-add",
            "not-started",
            `Refusing to overwrite unmanaged MCP server ${input.name}`,
            "InvalidInput"
          )
        );
      }
      this.upsertManagedMcpServer({
        name: input.name,
        url: input.url,
        ownerPluginId: input.ownerPluginId,
      });
      if (this.mcpAddFailure === "before") {
        this.mcpAddFailure = null;
        this.inventoryValue = { ...this.inventoryValue, managedMcpServers: previousLedger };
        return Effect.fail(
          failure(this.provider, "mcp-add", "not-started", "fixture mcp-add refusal")
        );
      }
      if (this.mcpAddFailure === "command-failed") {
        this.mcpAddFailure = null;
        if (this.inventoryFailureAfterMcpAdd) {
          this.inventoryFailureAfterMcpAdd = false;
          this.inventoryFailureCount += 1;
        } else {
          this.inventoryValue = { ...this.inventoryValue, managedMcpServers: previousLedger };
        }
        return Effect.fail(
          failure(this.provider, "mcp-add", "command-returned", "fixture mcp-add command failure")
        );
      }
      if (
        this.provider === "claude" &&
        this.inventoryValue.mcpServers.some((entry) => entry.name === input.name)
      ) {
        this.inventoryValue = { ...this.inventoryValue, managedMcpServers: previousLedger };
        return Effect.fail(
          failure(
            this.provider,
            "mcp-add",
            "command-returned",
            `MCP server ${input.name} already exists in user config`
          )
        );
      }
      this.upsertMcpServer({
        name: input.name,
        transport: "http",
        url: input.url,
        enabled: this.provider === "codex" || this.provider === "antigravity" ? true : null,
      });
      if (this.inventoryFailureAfterMcpAdd) {
        this.inventoryFailureAfterMcpAdd = false;
        this.inventoryFailureCount += 1;
      }
      if (this.mcpAddFailure === "after") {
        this.mcpAddFailure = null;
        return Effect.fail(
          failure(this.provider, "mcp-add", "command-returned", "fixture mcp-add uncertainty")
        );
      }
      return Effect.succeed({
        provider: this.provider,
        operation: "mcp-add" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }

  removeMcpServer(input: Readonly<{ name: string }>) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push(`mutate:mcp-remove:${input.name}`);
      const liveEntry = this.inventoryValue.mcpServers.find((entry) => entry.name === input.name);
      const ledgerEntry = this.inventoryValue.managedMcpServers.find(
        (entry) => entry.name === input.name
      );
      if (liveEntry === undefined) {
        if (this.mcpRemoveFailure === "before") {
          this.mcpRemoveFailure = null;
          return Effect.fail(
            failure(this.provider, "mcp-remove", "not-started", "fixture mcp-remove refusal")
          );
        }
        this.inventoryValue = {
          ...this.inventoryValue,
          managedMcpServers: this.inventoryValue.managedMcpServers.filter(
            (entry) => entry.name !== input.name
          ),
        };
        return Effect.succeed({
          provider: this.provider,
          operation: "mcp-remove" as const,
          commandPhase: "command-returned" as const,
        });
      }
      if (
        ledgerEntry === undefined ||
        liveEntry.transport !== "http" ||
        liveEntry.url !== ledgerEntry.url
      ) {
        return Effect.fail(
          failure(
            this.provider,
            "mcp-remove",
            "not-started",
            `Refusing to remove unmanaged MCP server ${input.name}`,
            "InvalidInput"
          )
        );
      }
      if (this.mcpRemoveFailure === "before") {
        this.mcpRemoveFailure = null;
        return Effect.fail(
          failure(this.provider, "mcp-remove", "not-started", "fixture mcp-remove refusal")
        );
      }
      if (this.mcpRemoveFailure === "command-failed") {
        this.mcpRemoveFailure = null;
        if (this.inventoryFailureAfterMcpRemove) {
          this.inventoryFailureAfterMcpRemove = false;
          this.inventoryFailureCount += 1;
        }
        return Effect.fail(
          failure(
            this.provider,
            "mcp-remove",
            "command-returned",
            "fixture mcp-remove command failure"
          )
        );
      }
      this.inventoryValue = {
        ...this.inventoryValue,
        mcpServers: this.inventoryValue.mcpServers.filter((entry) => entry.name !== input.name),
      };
      if (this.inventoryFailureAfterMcpRemove) {
        this.inventoryFailureAfterMcpRemove = false;
        this.inventoryFailureCount += 1;
      }
      if (this.mcpRemoveFailure === "after") {
        this.mcpRemoveFailure = null;
        return Effect.fail(
          failure(this.provider, "mcp-remove", "command-returned", "fixture mcp-remove uncertainty")
        );
      }
      this.inventoryValue = {
        ...this.inventoryValue,
        managedMcpServers: this.inventoryValue.managedMcpServers.filter(
          (entry) => entry.name !== input.name
        ),
      };
      return Effect.succeed({
        provider: this.provider,
        operation: "mcp-remove" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }

  mcpServers(): readonly NativeProviderMcpServerObservation[] {
    return this.inventoryValue.mcpServers;
  }

  managedMcpServers(): readonly NativeManagedMcpServerRecord[] {
    return this.inventoryValue.managedMcpServers;
  }

  setMcpServer(entry: NativeProviderMcpServerObservation): void {
    this.upsertMcpServer(entry);
  }

  setManagedMcpServer(entry: NativeManagedMcpServerRecord): void {
    this.upsertManagedMcpServer(entry);
  }

  mutationCalls(): readonly string[] {
    return this.calls.filter((call) => call.startsWith("mutate:"));
  }

  marketplaceAddSources(): readonly NativeMarketplaceSource[] {
    return Object.freeze([...this.addedMarketplaceSources]);
  }

  hasPlugin(name: string): boolean {
    return this.inventoryValue.plugins.some((entry) => entry.name === name && entry.installed);
  }

  hasPluginObservation(name: string): boolean {
    return this.inventoryValue.plugins.some((entry) => entry.name === name);
  }

  setPluginEnabled(name: string, enabled: boolean | null): void {
    const live = this.inventoryValue.plugins.find((entry) => entry.name === name);
    if (live === undefined)
      throw new Error(`Cannot set enablement for absent fixture plugin ${name}`);
    this.upsertPlugin({ ...live, enabled });
  }

  setPluginVersion(name: string, version: string): void {
    const live = this.inventoryValue.plugins.find((entry) => entry.name === name);
    if (live === undefined) throw new Error(`Cannot set version for absent fixture plugin ${name}`);
    this.upsertPlugin({ ...live, version });
  }

  setMarketplace(kind: NonNullable<FakeNativeSessionInput["marketplace"]>): void {
    this.inventoryValue = {
      ...this.inventoryValue,
      marketplaces:
        kind === "absent"
          ? []
          : [marketplace(this.content, kind, this.provider, this.observeCodexMarketplaceRevision)],
    };
  }

  hidePluginFromCatalog(selector: string): void {
    this.inventoryValue = {
      ...this.inventoryValue,
      plugins: this.inventoryValue.plugins.filter((plugin) => plugin.selector !== selector),
    };
  }

  setCodexPluginConfigured(selector: string, configured: boolean): void {
    if (configured) {
      this.codexConfiguredPluginSelectors.add(selector);
    } else {
      this.codexConfiguredPluginSelectors.delete(selector);
      this.codexDisabledPluginSelectors.delete(selector);
    }
  }

  setCodexPluginConfiguredDisabled(selector: string): void {
    this.setCodexPluginConfigured(selector, true);
    this.codexDisabledPluginSelectors.add(selector);
  }

  setPluginInstalled(name: string, installed: boolean): void {
    const live = this.inventoryValue.plugins.find((entry) => entry.name === name);
    if (live === undefined)
      throw new Error(`Cannot set installation for absent fixture plugin ${name}`);
    this.upsertPlugin({ ...live, installed });
  }

  setCodexRuntimeInventory(
    options: Pick<
      NativeProviderInventory,
      | "codexSkillOverrides"
      | "localMarketplaceCatalogCacheOverlaps"
      | "codexMissingLocalCatalogSources"
    >
  ): void {
    this.inventoryValue = { ...this.inventoryValue, ...options };
  }

  setForeignPlugin(
    name: string,
    marketplaceIdentity: string,
    installed: boolean,
    observation: Partial<
      Pick<NativeProviderPluginObservation, "enabled" | "runtime" | "localMarketplaceCacheOverlap">
    > = {}
  ): void {
    this.upsertPlugin({
      selector: `${name}@${marketplaceIdentity}`,
      marketplaceIdentity,
      name,
      installed,
      enabled: null,
      version: null,
      root: null,
      ...observation,
    });
  }

  setPluginFile(name: string, relativePath: string, bytes: Uint8Array): void {
    const key = `${name}@rawr-hq\u0000${relativePath}`;
    this.files.set(key, bytes);
    if (!this.fileModes.has(key)) {
      this.fileModes.set(key, 0o644);
    }
  }

  setPluginFileMode(name: string, relativePath: string, mode: 0o644 | 0o755): void {
    const key = `${name}@rawr-hq\u0000${relativePath}`;
    if (!this.files.has(key)) {
      throw new Error(`Cannot set mode for absent fixture file ${key}`);
    }
    this.fileModes.set(key, mode);
  }

  setStaleManagedPluginFile(name: string, relativePath: string, bytes: Uint8Array): void {
    this.setPluginFile(name, relativePath, bytes);
    const liveTreeSha256 = this.computeAntigravityTreeSha256(name);
    if (liveTreeSha256 !== null) {
      this.antigravityLedger.set(name, {
        marketplaceIdentity: "rawr-hq",
        treeSha256: liveTreeSha256,
      });
    }
  }

  setStaleManagedPluginFileMode(name: string, relativePath: string, mode: 0o644 | 0o755): void {
    this.setPluginFileMode(name, relativePath, mode);
    const liveTreeSha256 = this.computeAntigravityTreeSha256(name);
    if (liveTreeSha256 !== null) {
      this.antigravityLedger.set(name, {
        marketplaceIdentity: "rawr-hq",
        treeSha256: liveTreeSha256,
      });
    }
  }

  protected upsertPlugin(next: NativeProviderPluginObservation): void {
    this.inventoryValue = {
      ...this.inventoryValue,
      plugins: [
        ...this.inventoryValue.plugins.filter((entry) => entry.selector !== next.selector),
        next,
      ].sort((left, right) => compareText(left.selector, right.selector)),
    };
  }

  private computeAntigravityTreeSha256(name: string): string | null {
    const prefix = `${name}@rawr-hq\u0000`;
    const entries: { path: string; mode: "0644" | "0755"; fileSha256: string }[] = [];
    for (const [key, bytes] of this.files.entries()) {
      if (!key.startsWith(prefix)) continue;
      const relativePath = key.slice(prefix.length);
      const mode = this.fileModes.get(key) === 0o755 ? "0755" : "0644";
      const fileSha256 = createHash("sha256").update(bytes).digest("hex");
      entries.push({ path: relativePath, mode, fileSha256 });
    }
    if (entries.length === 0) return null;
    entries.sort((left, right) => compareText(left.path, right.path));
    const hash = createHash("sha256");
    for (const entry of entries) {
      hash.update(`${entry.path}\u0000${entry.mode}\u0000${entry.fileSha256}\n`);
    }
    return hash.digest("hex");
  }

  protected upsertMcpServer(next: NativeProviderMcpServerObservation): void {
    this.inventoryValue = {
      ...this.inventoryValue,
      mcpServers: [
        ...this.inventoryValue.mcpServers.filter((entry) => entry.name !== next.name),
        Object.freeze(next),
      ].sort((left, right) => compareText(left.name, right.name)),
    };
  }

  protected upsertManagedMcpServer(next: NativeManagedMcpServerRecord): void {
    this.inventoryValue = {
      ...this.inventoryValue,
      managedMcpServers: [
        ...this.inventoryValue.managedMcpServers.filter((entry) => entry.name !== next.name),
        Object.freeze({ ...next }),
      ].sort((left, right) => compareText(left.name, right.name)),
    };
  }

  protected writeSelectedFiles(selected: SelectedContent["members"][number], stale: boolean): void {
    const selector = `${selected.pluginId}@rawr-hq`;
    if (this.provider === "antigravity") {
      const repositoryUrl =
        this.content.marketplace.source.kind === "git"
          ? this.content.marketplace.source.repositoryUrl
          : null;
      const workspaceFixture = workspaceFixtures.get(this.content);
      const projected = projectAntigravityPluginBundle({
        entries: selected.manifest.map((entry) => ({
          path: entry.path,
          mode: entry.mode,
          bytes:
            workspaceFixture?.marketplaceEntries.find(
              (candidate) => candidate.path === `plugins/agents/${selected.pluginId}/${entry.path}`
            )?.bytes ??
            workspaceFixture?.customBytesByPluginPath.get(
              `${selected.pluginId}\u0000${entry.path}`
            ) ??
            expectedBytes(selected.pluginId, entry.path),
        })),
        repositoryUrl,
      });
      if (!projected.ok) {
        throw new Error(`Invalid Antigravity fixture projection: ${projected.detail}`);
      }
      for (const key of [...this.files.keys()]) {
        if (key.startsWith(`${selector}\u0000`)) {
          this.files.delete(key);
          this.fileModes.delete(key);
        }
      }
      for (const entry of projected.entries) {
        const key = `${selector}\u0000${entry.path}`;
        const bytes =
          stale && entry.path !== "plugin.json" ? encoder.encode("stale\n") : entry.bytes;
        this.files.set(key, bytes);
        this.fileModes.set(key, entry.mode);
      }
      const treeSha256 = this.computeAntigravityTreeSha256(selected.pluginId);
      if (treeSha256 !== null) {
        this.antigravityLedger.set(selected.pluginId, {
          marketplaceIdentity: "rawr-hq",
          treeSha256,
        });
      }
      return;
    }
    const workspaceFixture = workspaceFixtures.get(this.content);
    for (const key of [...this.files.keys()]) {
      if (key.startsWith(`${selector}\u0000`)) {
        this.files.delete(key);
        this.fileModes.delete(key);
      }
    }
    for (const entry of selected.manifest) {
      const bytes = stale
        ? encoder.encode("stale\n")
        : (workspaceFixture?.marketplaceEntries.find(
            (candidate) => candidate.path === `plugins/agents/${selected.pluginId}/${entry.path}`
          )?.bytes ??
          workspaceFixture?.customBytesByPluginPath.get(
            `${selected.pluginId}\u0000${entry.path}`
          ) ??
          expectedBytes(selected.pluginId, entry.path));
      this.files.set(`${selector}\u0000${entry.path}`, bytes);
      this.fileModes.set(`${selector}\u0000${entry.path}`, entry.mode);
    }
  }
}

class FakeCodexNativeSession
  extends FakeNativeSessionBase<"codex">
  implements CodexNativeAgentProviderSession
{
  constructor(input: FakeNativeSessionInput) {
    super("codex", input);
  }
}

class FakeClaudeNativeSession
  extends FakeNativeSessionBase<"claude">
  implements ClaudeNativeAgentProviderSession
{
  constructor(input: FakeNativeSessionInput) {
    super("claude", input);
  }

  omitGitRevision() {
    this.inventoryValue = {
      ...this.inventoryValue,
      marketplaces: this.inventoryValue.marketplaces.map((entry) =>
        entry.source?.kind === "git"
          ? { ...entry, source: { ...entry.source, revision: null } }
          : entry
      ),
    };
  }

  setRegistration(name: string, version: string | null, scope: "user" | "project" = "user") {
    const live = this.inventoryValue.plugins.find((item) => item.name === name);
    if (!live) throw new Error("Missing fixture registration");
    this.upsertPlugin({ ...live, scope, version });
  }

  updateFailure: "before" | "unobserved" | "stale" | "occupied" | null = null;

  readonly updateInspections: string[][] = [];
  sharedInspectionFailure: string | null = null;

  inspectPluginUpdates(updates: readonly { readonly selector: string }[]) {
    const selectors = updates.map((update) => update.selector);
    this.updateInspections.push(selectors);
    if (this.sharedInspectionFailure) {
      return Effect.fail({
        failure: failure(
          this.provider,
          "plugin-update",
          "not-started",
          this.sharedInspectionFailure
        ),
      });
    }
    const occupied = this.updateFailure === "occupied" ? selectors.at(-1) : undefined;
    return occupied
      ? Effect.fail({
          selector: occupied,
          failure: failure(
            this.provider,
            "plugin-update",
            "not-started",
            "Occupied cache. Publish a fresh patch."
          ),
        })
      : Effect.void;
  }

  updatePlugin(input: Readonly<{ selector: string; selectedVersion: string }>) {
    return Effect.suspend(() => {
      this.calls.push("mutate:plugin-update:" + input.selector);
      if (this.updateFailure === "before") {
        return Effect.fail(
          failure(this.provider, "plugin-update", "not-started", "Update refused")
        );
      }
      const live = this.inventoryValue.plugins.find((entry) => entry.selector === input.selector);
      const selected = this.content.members.find((entry) => entry.pluginId === live?.name);
      if (!live || !selected) return Effect.die(new Error("Missing fixture plugin"));
      this.upsertPlugin({ ...live, version: input.selectedVersion });
      if (this.updateFailure !== "stale") this.writeSelectedFiles(selected, false);
      if (this.updateFailure === "unobserved") this.inventoryFailureCount++;
      return Effect.succeed({
        provider: this.provider,
        operation: "plugin-update" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }

  enablePlugin(input: Readonly<{ selector: string }>) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push(`mutate:plugin-enable:${input.selector}`);
      const live = this.inventoryValue.plugins.find((entry) => entry.selector === input.selector);
      if (live === undefined) {
        return Effect.die(new Error("Cannot enable an absent fixture plugin"));
      }
      this.upsertPlugin({ ...live, enabled: true });
      return Effect.succeed({
        provider: this.provider,
        operation: "plugin-enable" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }
}

class FakeAntigravityNativeSession
  extends FakeNativeSessionBase<"antigravity">
  implements AntigravityNativeAgentProviderSession
{
  constructor(input: FakeNativeSessionInput) {
    super("antigravity", input);
  }

  enablePlugin(input: Readonly<{ selector: string }>) {
    return Effect.suspend(() => {
      this.onMutation?.();
      this.calls.push(`mutate:plugin-enable:${input.selector}`);
      const live = this.inventoryValue.plugins.find((entry) => entry.selector === input.selector);
      if (live === undefined) {
        return Effect.die(new Error("Cannot enable an absent fixture plugin"));
      }
      this.upsertPlugin({ ...live, enabled: true });
      return Effect.succeed({
        provider: this.provider,
        operation: "plugin-enable" as const,
        commandPhase: "command-returned" as const,
      });
    });
  }
}

type FakeNativeSession =
  FakeCodexNativeSession | FakeClaudeNativeSession | FakeAntigravityNativeSession;

/** Selects a provider-discriminated fake whose method surface matches the native contract. */
export function fakeNativeSession(input: FakeNativeSessionInput): FakeNativeSession {
  switch (input.target.provider) {
    case "codex":
      return new FakeCodexNativeSession(input);
    case "claude":
      return new FakeClaudeNativeSession(input);
    case "antigravity":
      return new FakeAntigravityNativeSession(input);
  }
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export class FakeNativeProviders implements NativeAgentProviderResources {
  readonly codex;
  readonly claude;
  readonly antigravity;
  readonly acquisitionCalls: string[] = [];

  constructor(
    sessions: readonly FakeNativeSession[],
    onAcquire?: (target: ProviderTarget) => void,
    options?: Readonly<{ hostUserHome?: string }>
  ) {
    const codexSessions: FakeCodexNativeSession[] = [];
    const claudeSessions: FakeClaudeNativeSession[] = [];
    const antigravitySessions: FakeAntigravityNativeSession[] = [];
    for (const session of sessions) {
      switch (session.provider) {
        case "codex":
          codexSessions.push(session);
          break;
        case "claude":
          claudeSessions.push(session);
          break;
        case "antigravity":
          antigravitySessions.push(session);
          break;
      }
    }
    const acquireCodex = ({
      home,
      disposableRoot,
    }: Readonly<{
      home: string;
      disposableRoot?: string;
    }>) =>
      Effect.suspend(() => {
        const key = `codex:${home}`;
        this.acquisitionCalls.push(key);
        onAcquire?.({ provider: "codex", home });
        if (disposableRoot !== undefined && !home.startsWith(`${disposableRoot}/`)) {
          return Effect.fail(
            failure(
              "codex",
              "acquire",
              "not-started",
              "OutsideDisposableRoot: Provider home escaped the explicit disposable root",
              "InvalidInput"
            )
          );
        }
        return acquireFakeSession(
          "codex",
          codexSessions,
          home,
          this.acquisitionCalls.filter((call) => call === key).length - 1
        );
      });
    this.codex = Object.freeze({
      listLocalPlugins: () => Effect.die("Unexpected local list"),
      readSkillDiscoveryScope: () => Effect.sync(() => ({ host: hostname(), userHome: homedir() })),
      acquire: acquireCodex,
      acquireReadOnly: acquireCodex,
    });
    this.claude = Object.freeze({
      listLocalPlugins: () => Effect.die("Unexpected local list"),
      acquire: ({ home, disposableRoot }: Readonly<{ home: string; disposableRoot?: string }>) =>
        Effect.suspend(() => {
          const key = `claude:${home}`;
          this.acquisitionCalls.push(key);
          onAcquire?.({ provider: "claude", home });
          const isDefaultClaudeSubdir =
            options?.hostUserHome !== undefined &&
            home === `${options.hostUserHome}/.claude` &&
            process.env.CLAUDE_CONFIG_DIR !== home;
          if (
            disposableRoot !== undefined &&
            (!home.startsWith(`${disposableRoot}/`) ||
              (isDefaultClaudeSubdir && !options.hostUserHome!.startsWith(`${disposableRoot}/`)))
          ) {
            return Effect.fail(
              failure(
                "claude",
                "acquire",
                "not-started",
                "OutsideDisposableRoot: Claude .claude home resolves its user config outside an isolated disposable child home",
                "InvalidInput"
              )
            );
          }
          return acquireFakeSession(
            "claude",
            claudeSessions,
            home,
            this.acquisitionCalls.filter((call) => call === key).length - 1
          );
        }),
    });
    this.antigravity = Object.freeze({
      listLocalPlugins: () => Effect.die("Unexpected local list"),
      acquire: ({ home, disposableRoot }: Readonly<{ home: string; disposableRoot?: string }>) =>
        Effect.suspend(() => {
          const key = `antigravity:${home}`;
          this.acquisitionCalls.push(key);
          onAcquire?.({ provider: "antigravity", home });
          if (disposableRoot !== undefined) {
            const isGemini = home.endsWith("/.gemini");
            const geminiRoot = isGemini ? home : `${home}/.gemini`;
            const agyProcessHome = isGemini ? home.slice(0, -".gemini".length - 1) || "/" : home;
            if (
              !home.startsWith(`${disposableRoot}/`) ||
              !geminiRoot.startsWith(`${disposableRoot}/`) ||
              (agyProcessHome !== disposableRoot &&
                !agyProcessHome.startsWith(`${disposableRoot}/`))
            ) {
              return Effect.fail(
                failure(
                  "antigravity",
                  "acquire",
                  "not-started",
                  "OutsideDisposableRoot: Antigravity home layout escaped the explicit disposable root",
                  "InvalidInput"
                )
              );
            }
          }
          return acquireFakeSession(
            "antigravity",
            antigravitySessions,
            home,
            this.acquisitionCalls.filter((call) => call === key).length - 1
          );
        }),
    });
  }
}

function acquireFakeSession<Session extends Readonly<{ home: string }>>(
  provider: ProviderTarget["provider"],
  sessions: readonly Session[],
  home: string,
  acquisitionIndex: number
): Effect.Effect<Session, NativeAgentProviderFailure> {
  const matches = sessions.filter((candidate) => candidate.home === home);
  const session = matches[Math.min(acquisitionIndex, matches.length - 1)];
  return session === undefined
    ? Effect.fail(failure(provider, "acquire", "not-started", "Fixture target is absent"))
    : Effect.succeed(session);
}

function marketplace(
  content: SelectedContent,
  kind: "exact" | "stale" | "unrelated" | "foreign-local" | "ambiguous",
  provider: ProviderTarget["provider"],
  observeCodexRevision = false
) {
  if (kind === "ambiguous") {
    return {
      identity: "rawr-hq",
      source: null,
      installedRoot: "/tmp/provider-home/marketplaces/rawr-hq",
    };
  }
  const source = content.marketplace.source;
  if (kind === "unrelated") {
    return {
      identity: "rawr-hq",
      source: {
        kind: "git" as const,
        repositoryUrl: "https://example.com/other.git",
        revision: "v1",
      },
      installedRoot: "/tmp/provider-home/marketplaces/rawr-hq",
    };
  }
  if (kind === "foreign-local") {
    return {
      identity: "rawr-hq",
      source: { kind: "local" as const, root: "/tmp/foreign-agent-plugin-marketplace" },
      installedRoot: "/tmp/foreign-agent-plugin-marketplace",
    };
  }
  if (source.kind === "local") {
    return {
      identity: "rawr-hq",
      source: { kind: "local" as const, root: source.root },
      installedRoot: source.root,
    };
  }
  return {
    identity: "rawr-hq",
    source: {
      kind: "git" as const,
      repositoryUrl: source.repositoryUrl,
      revision:
        kind === "exact"
          ? provider === "codex" && !observeCodexRevision
            ? null
            : source.revision
          : "agent-plugins-old",
    },
    installedRoot: "/tmp/provider-home/marketplaces/rawr-hq",
  };
}

function plugin(name: string, provider: ProviderTarget["provider"], enabled: boolean) {
  return Object.freeze({
    selector: `${name}@rawr-hq`,
    marketplaceIdentity: "rawr-hq",
    name,
    installed: true,
    enabled: provider === "codex" ? null : enabled,
    version: "fixture",
    root: `/tmp/${provider}-home/plugins/${name}`,
  });
}

function antigravityFactsForEntries(
  entries: readonly Readonly<{ path: string; mode: 0o644 | 0o755; bytes: Uint8Array }>[],
  repositoryUrl: string | null
) {
  const projected = projectAntigravityPluginBundle({ entries, repositoryUrl });
  if (!projected.ok) {
    return Object.freeze({
      manifest: null,
      projectionError: projected.detail,
      omittedMcpServers: Object.freeze([]),
    });
  }
  const seenNames = new Set<string>();
  const distinctOmitted: {
    readonly name: string;
    readonly reason: SelectedContent["members"][number]["antigravityOmittedMcpServers"][number]["reason"];
  }[] = [];
  for (const item of projected.omittedMcpServers) {
    const bounded = boundOmittedMcpServerName(item.name);
    if (seenNames.has(bounded)) continue;
    seenNames.add(bounded);
    distinctOmitted.push(Object.freeze({ name: bounded, reason: item.reason }));
  }
  return Object.freeze({
    manifest: Object.freeze(
      projected.entries
        .map((entry) => file(entry.path, entry.bytes, entry.mode))
        .sort((left, right) => compareText(left.path, right.path))
    ),
    omittedMcpServers: Object.freeze(distinctOmitted),
    projectionError: undefined,
  });
}

function file(path: string, bytes: Uint8Array, mode: 0o644 | 0o755 = 0o644) {
  const relativePath = requireParsed(parseReleaseRelativePath(path));
  return Object.freeze({
    path: relativePath,
    mode,
    contentDigest: contentDigest(bytes),
    byteLength: bytes.byteLength,
  });
}

function expectedBytes(pluginId: string, path: string): Uint8Array {
  if (path === ".codex-plugin/plugin.json") {
    return encoder.encode(`{"name":"${pluginId}"}\n`);
  }
  if (path === ".claude-plugin/plugin.json") {
    return encoder.encode(`{"name":"${pluginId}"}\n`);
  }
  if (path === `skills/${pluginId}/references/guide.md`) {
    return encoder.encode(`Reference for ${pluginId}\n`);
  }
  if (path === "scripts/setup.sh") {
    return encoder.encode("#!/bin/sh\nset -eu\n");
  }
  return encoder.encode(
    `---\nname: ${pluginId}\ndescription: Example ${pluginId} skill\n---\n\n# ${pluginId}\n`
  );
}

function requirePluginId(input: string): PluginId {
  const parsed = parsePluginId(input);
  if (!parsed.ok) throw new Error(`Invalid fixture plugin ID: ${input}`);
  return parsed.value;
}

function requireOwnershipIdentity(input: string) {
  const parsed = parseOwnershipIdentity(input);
  if (!parsed.ok) throw new Error(`Invalid fixture ownership identity: ${input}`);
  return parsed.value;
}

function requireParsed<Value>(
  result: Readonly<{ ok: true; value: Value }> | Readonly<{ ok: false }>
): Value {
  if (!result.ok) throw new Error("Invalid provider fixture identity");
  return result.value;
}

function failure(
  provider: ProviderTarget["provider"],
  operation: NativeAgentProviderFailure["operation"],
  commandPhase: NativeAgentProviderFailure["commandPhase"],
  detail: string,
  reason: NativeAgentProviderFailure["reason"] = "CommandFailed"
): NativeAgentProviderFailure {
  return {
    _tag: "NativeAgentProviderFailure",
    provider,
    operation,
    reason,
    commandPhase,
    detail,
  };
}
