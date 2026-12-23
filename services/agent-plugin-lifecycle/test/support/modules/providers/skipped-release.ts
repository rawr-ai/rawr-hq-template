import type {
  ClaudeMarketplaceAddOptions,
  ClaudeMarketplaceAddPlan,
  ClaudeMarketplaceAddPlanInput,
  NativeGitMarketplaceSource,
  NativeMarketplaceSource,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect } from "effect";
import { vi } from "vitest";
import {
  CURRENT_MAIN_V3_RECORD_PATH,
  CURRENT_MAIN_V3_RELEASE_INPUT_PATH,
} from "../../../../src/service/model/dto/current-main-record";
import type { CanonicalChannelSelection } from "../../../../src/service/model/dto/current-main-selection";
import { canonicalSerializeCurrentMainRecord } from "../../../../src/service/model/policy/current-main-record";
import { testInvocation } from "../../service/client";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  providerFixtureReleaseInputBytes,
  selectedContent,
} from "./fixture";

export const oldRevision = "agent-plugins-v1";
export const middleRevision = "agent-plugins-v2";
export const chosenRevision = "agent-plugins-v3";
const repositoryUrl = "https://github.com/rawr-ai/rawr-hq.git";
export const claudeTarget = { provider: "claude", home: "/tmp/claude-skipped-pin" } as const;

export function skippedReleaseFixture(
  options: {
    readonly installedRevision?: typeof middleRevision;
    readonly changeHistoricalEvidence?: boolean;
    readonly unreachable?: boolean;
    readonly foreignSettings?: boolean;
    readonly withCodex?: boolean;
  } = {}
) {
  const chosenSource = gitSource(chosenRevision);
  const chosen = selectedContent(["cognition"], chosenSource);
  const old = historicalRelease(oldRevision, "3", "4", ["cognition"]);
  const middle = historicalRelease(middleRevision, "7", "8", ["cognition", "intermediate"]);
  const history = new Map([
    [old.record.sourceRef, old],
    [middle.record.sourceRef, middle],
  ]);
  const bindingReads: string[] = [];
  let historicalEvidenceChanged = false;

  const initial = options.installedRevision === middleRevision ? middle : old;
  const claude = fakeNativeSession({
    target: claudeTarget,
    content: initial.content,
    installed: ["cognition"],
  });
  if (claude.provider !== "claude") throw new Error("Expected the Claude fixture session");
  const codexTarget = channelRequest.targets[0];
  const codex = fakeNativeSession({ target: codexTarget, content: chosen, marketplace: "absent" });
  const request = {
    ...channelRequest,
    targets: options.withCodex ? [codexTarget, claudeTarget] : [claudeTarget],
  };

  // User settings and native registration are separate observations in Claude.
  let registered = initial.source;
  let declared = {
    ...initial.source,
    repositoryUrl: options.foreignSettings
      ? "https://github.com/foreign/catalog.git"
      : repositoryUrl,
  };
  const admission = (input: ClaudeMarketplaceAddPlanInput): ClaudeMarketplaceAddPlan => {
    if (!sameGitOrigin(input.source, declared) || !sameGitOrigin(input.source, registered)) {
      return {
        kind: "Blocked",
        detail: "Claude declaration has a different source, URL, or sparsePaths.",
      };
    }
    if (declared.revision === input.source.revision) return { kind: "OrdinaryAdd" };
    if (
      input.authorizedPreviousRevision !== declared.revision ||
      registered.revision !== declared.revision
    ) {
      return {
        kind: "Blocked",
        detail:
          "Claude has no admitted prior ref matching its pinned settings and native registration.",
      };
    }
    return { kind: "RotatePinnedUserRef", previousRevision: declared.revision };
  };
  const inspect = vi.fn((input: ClaudeMarketplaceAddPlanInput) =>
    Effect.sync(() => {
      const plan = admission(input);
      if (options.changeHistoricalEvidence && plan.kind === "RotatePinnedUserRef") {
        historicalEvidenceChanged = true;
      }
      return plan;
    })
  );
  const nativeAdd = claude.addMarketplace.bind(claude);
  const add = vi.fn((source: NativeMarketplaceSource, guard?: ClaudeMarketplaceAddOptions) =>
    Effect.suspend(() => {
      if (
        source.kind !== "git" ||
        guard?.identity !== "rawr-hq" ||
        admission({ ...guard, source }).kind !== "RotatePinnedUserRef"
      ) {
        throw new Error("Claude fixture refused an unguarded rotation");
      }
      return nativeAdd(source).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            declared = source;
            registered = source;
          })
        )
      );
    })
  );
  Object.assign(claude, { inspectMarketplaceAdd: inspect, addMarketplace: add });

  const { client } = createProviderLifecycleClient(
    chosen,
    new FakeNativeProviders([claude, codex]),
    {
      transformContentWorkspace: (resource) => ({
        ...resource,
        isLocalGitAncestor: (input) =>
          options.unreachable && input.ancestorCommit === middle.record.contentCommit
            ? Effect.succeed(false)
            : resource.isLocalGitAncestor(input),
        inspectGitRef: (input) =>
          resource.inspectGitRef(input).pipe(
            Effect.map((observation) => {
              const release = history.get(input.refName);
              return release === undefined
                ? observation
                : {
                    ...observation,
                    commit: release.record.contentCommit,
                    tree: release.record.contentTree,
                  };
            })
          ),
        readGitBlobAtPath: (input) =>
          resource.readGitBlobAtPath(input).pipe(
            Effect.map((observation) => {
              const release = history.get(input.refName);
              const chosenTag = input.refName === `refs/tags/${chosenRevision}`;
              if (input.path === CURRENT_MAIN_V3_RECORD_PATH && (chosenTag || release === middle)) {
                const contentCommit = chosenTag ? chosen.sourceCommit : middle.record.contentCommit;
                const contentTree = chosenTag ? chosen.sourceTree : middle.record.contentTree;
                return {
                  ...observation,
                  refCommit: contentCommit,
                  commit: contentCommit,
                  tree: contentTree,
                  bytes: canonicalSerializeCurrentMainRecord(
                    chosenTag ? middle.record : old.record
                  ),
                };
              }
              if (input.path === CURRENT_MAIN_V3_RELEASE_INPUT_PATH && release !== undefined) {
                bindingReads.push(release.source.revision);
                return {
                  ...observation,
                  refCommit: release.record.contentCommit,
                  commit: release.record.contentCommit,
                  tree: release.record.contentTree,
                  bytes:
                    historicalEvidenceChanged && release === middle
                      ? old.releaseInputBytes
                      : release.releaseInputBytes,
                };
              }
              return observation;
            })
          ),
      }),
    }
  );

  async function withOptIn() {
    const status = await client.providers.status(request, testInvocation);
    const expectedSelectionPin = status.selection?.selectionPin;
    if (expectedSelectionPin === undefined) throw new Error("Expected the chosen selection pin");
    return { ...request, expectedSelectionPin, claudeFromRef: oldRevision };
  }

  return {
    client,
    request,
    withOptIn,
    chosen,
    chosenSource,
    claude,
    codex,
    inspect,
    add,
    bindingReads,
  };
}

function gitSource(revision: string): NativeGitMarketplaceSource {
  return {
    kind: "git",
    repositoryUrl,
    revision,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
  };
}

function historicalRelease(
  revision: string,
  commitDigit: string,
  treeDigit: string,
  members: readonly string[]
) {
  const source = gitSource(revision);
  const content = selectedContent(members, source);
  const record: CanonicalChannelSelection = {
    schemaVersion: 3,
    channel: "current-main",
    contentAuthority: content.contentAuthority,
    sourceRepositoryIdentity: content.repositoryIdentity,
    sourceRepositoryUrl: repositoryUrl,
    sourceRef: `refs/tags/${revision}`,
    contentCommit: commitDigit.repeat(40),
    contentTree: treeDigit.repeat(40),
    releaseInputDigest: content.releaseInputDigest,
  };
  return { source, content, record, releaseInputBytes: providerFixtureReleaseInputBytes(content) };
}

function sameGitOrigin(left: NativeGitMarketplaceSource, right: NativeGitMarketplaceSource) {
  return (
    left.repositoryUrl === right.repositoryUrl &&
    left.sparsePaths.length === right.sparsePaths.length &&
    left.sparsePaths.every((path, index) => path === right.sparsePaths[index])
  );
}
