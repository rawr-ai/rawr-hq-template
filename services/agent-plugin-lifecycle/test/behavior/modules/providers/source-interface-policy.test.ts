import type { GitBlobAtPathObservation } from "@habitat-ai/resource-content-workspace";
import { Result } from "effect";
import { describe, expect, it } from "vitest";

import type { CanonicalChannelSelection } from "../../../../src/service/model/dto/current-main-selection";
import {
  canonicalSerializeCurrentMainRecord,
  normalizeCurrentMainRecord,
} from "../../../../src/service/model/policy/current-main-record";
import { createAgentPluginReleaseInput } from "../../../../src/service/model/policy/release-input";
import {
  classifyHistoricalMarketplacePredecessor,
  previousNativeMarketplaceRevision,
} from "../../../../src/service/modules/providers/model/policy/source-interface";
import { must } from "../../../support/service/release-fixtures";

const releaseInput = must(
  createAgentPluginReleaseInput({
    schemaVersion: 1,
    contentAuthority: "rawr-hq",
    members: [{ kind: "agent-plugin", pluginId: "cognition", vendor: [], curation: [] }],
    ownershipClaims: [],
    locks: [],
    qualityPolicies: [],
  })
);

function canonicalSelection(input: unknown): CanonicalChannelSelection {
  const selection = normalizeCurrentMainRecord(input);
  if (selection === undefined) throw new Error("Expected a canonical selector fixture.");
  return selection;
}

const current = canonicalSelection({
  schemaVersion: 3,
  channel: "current-main",
  contentAuthority: "rawr-hq",
  sourceRepositoryIdentity: "git:github.com/example/rawr-hq",
  sourceRepositoryUrl: "https://github.com/example/rawr-hq.git",
  sourceRef: "refs/tags/releases/v27",
  contentCommit: "a".repeat(40),
  contentTree: "b".repeat(40),
  releaseInputDigest: releaseInput.releaseInputDigest,
});

const previous = canonicalSelection({
  ...current,
  sourceRef: "refs/tags/releases/v26",
  contentCommit: "c".repeat(40),
  contentTree: "d".repeat(40),
});

const locator = {
  workspacePath: "/tmp/marketplace",
  expectedRepositoryIdentity: current.sourceRepositoryIdentity,
};

function observeSelector(
  selector: CanonicalChannelSelection = previous,
  changes: Partial<GitBlobAtPathObservation> = {}
): Result.Result<GitBlobAtPathObservation, never> {
  return Result.succeed({
    refCommit: current.contentCommit,
    commit: current.contentCommit,
    tree: current.contentTree,
    blob: "e".repeat(40),
    bytes: canonicalSerializeCurrentMainRecord(selector),
    ...changes,
  });
}

describe("historical marketplace selector policy", () => {
  it("binds the full reviewed predecessor and preserves the automatic native ref", () => {
    const observation = observeSelector();
    expect(classifyHistoricalMarketplacePredecessor(locator, current, observation)).toEqual({
      record: previous,
      sourceRef: previous.sourceRef,
      contentCommit: previous.contentCommit,
      contentTree: previous.contentTree,
    });
    expect(previousNativeMarketplaceRevision(current, observation)).toBe("releases/v26");
  });

  it.each([
    { refCommit: previous.contentCommit },
    { commit: previous.contentCommit },
    { tree: previous.contentTree },
    { blob: "not-a-git-object" },
    { bytes: new TextEncoder().encode(JSON.stringify(previous)) },
  ])("declines an embedded selector with a mismatched observation %o", (changes) => {
    expect(
      classifyHistoricalMarketplacePredecessor(locator, current, observeSelector(previous, changes))
    ).toBeUndefined();
  });

  it.each([
    { contentAuthority: "another-marketplace" },
    {
      sourceRepositoryIdentity: "git:github.com/example/another-marketplace",
      sourceRepositoryUrl: "https://github.com/example/another-marketplace.git",
    },
    { sourceRef: current.sourceRef },
    { contentCommit: current.contentCommit },
  ])("declines a predecessor outside the current repository or release %o", (changes) => {
    const other = canonicalSelection({ ...previous, ...changes });
    expect(
      classifyHistoricalMarketplacePredecessor(locator, current, observeSelector(other))
    ).toBeUndefined();
  });
});
