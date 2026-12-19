import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { makeNodeContentWorkspaceResource } from "@habitat-ai/resource-content-workspace/providers/git-effect-platform-node";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CURRENT_MAIN_V3_RECORD_PATH } from "../../src/service/model/dto/current-main-record";
import type { CanonicalChannelSelection } from "../../src/service/model/dto/current-main-selection";
import { canonicalSerializeCurrentMainRecord } from "../../src/service/model/policy/current-main-record";
import { decodeAgentPluginReleaseInput } from "../../src/service/model/policy/release-input";
import type { CurrentMainTransitionInput } from "../../src/service/modules/governance/model/dto/current-main-transition";
import { createLifecycleTestClient, testInvocation } from "../support/service/client";
import {
  createGeneratedGitRepository,
  GIT_EXECUTABLE,
  git,
} from "../support/service/git-repository";
import {
  createOwnedFixtureRoot,
  disposeOwnedFixtureRoot,
  type OwnedFixtureRoot,
} from "../support/service/owned-fixture-root";

const repositoryIdentity = "git:github.com/example/marketplace";
const remoteUrl = "https://github.com/example/marketplace.git";

describe("governance current-main transition against exact Git history", () => {
  let owner: OwnedFixtureRoot | undefined;
  let root: string;
  let recordFile: string;
  let v17: CanonicalChannelSelection;
  let v18: CanonicalChannelSelection;
  let base: string;
  let client: ReturnType<typeof createLifecycleTestClient>;

  beforeEach(async () => {
    owner = await createOwnedFixtureRoot();
    const repository = await createGeneratedGitRepository(owner);
    root = repository.root;
    recordFile = join(root, CURRENT_MAIN_V3_RECORD_PATH);
    await mkdir(dirname(recordFile), { recursive: true });
    await git(root, ["remote", "set-url", "origin", remoteUrl]);
    const releaseInput = decodeAgentPluginReleaseInput(await readFile(repository.releaseInputFile));
    if (!releaseInput.ok) throw new Error(releaseInput.issues[0].message);
    v17 = {
      schemaVersion: 3,
      channel: "current-main",
      contentAuthority: releaseInput.value.body.contentAuthority,
      sourceRepositoryIdentity: repositoryIdentity,
      sourceRepositoryUrl: remoteUrl,
      sourceRef: "refs/tags/content-v17",
      contentCommit: repository.policy.sourceCommit,
      contentTree: repository.policy.sourceTree,
      releaseInputDigest: releaseInput.value.releaseInputDigest,
    };
    await git(root, ["update-ref", v17.sourceRef, v17.contentCommit]);
    await writeSelector(v17);
    await git(root, ["commit", "-m", "select v17"]);
    v18 = await commitTaggedContent("v18", v17);
    await writeSelector(v18);
    await git(root, ["commit", "-m", "select v18"]);
    base = await git(root, ["rev-parse", "HEAD"]);
    await git(root, ["checkout", "--detach", base]);
    await git(root, ["branch", "-D", "main"]);
    client = createLifecycleTestClient({
      contentWorkspace: makeNodeContentWorkspaceResource({
        gitExecutable: await realpath(GIT_EXECUTABLE),
      }),
    });
  });

  afterEach(async () => {
    if (owner !== undefined) await disposeOwnedFixtureRoot(owner);
    owner = undefined;
  });

  it("accepts an unchanged selector in a tested PR merge with content and docs changes", async () => {
    await writeFile(join(root, "doc.md"), "# Updated docs\n");
    await writeFile(join(root, "content.md"), "Updated content\n");
    await git(root, ["add", "doc.md", "content.md"]);
    await git(root, ["commit", "-m", "change docs and content only"]);
    const head = await git(root, ["rev-parse", "HEAD"]);
    const tested = await syntheticCommit([base, head]);
    await writeFile(recordFile, "uncommitted checkout bytes\n");
    const status = await git(root, ["status", "--porcelain"]);

    await expect(check(pullRequest(head, tested))).resolves.toEqual({
      kind: "TRANSITION_UNCHANGED",
      eventBaseCommit: base,
      testedCommit: tested,
      selection: v18,
    });
    expect(await readFile(recordFile, "utf8")).toBe("uncommitted checkout bytes\n");
    expect(await git(root, ["status", "--porcelain"])).toBe(status);
  });

  it("refuses v19 with a v17 predecessor and accepts a forward v20 publication from v18", async () => {
    const v19 = await commitTaggedContent("v19", v17);
    const stale = await propose(v19);
    await expect(check(pullRequest(stale.head, stale.tested))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "PREDECESSOR_MISMATCH",
      differences: [
        { field: "sourceRef", expected: v18.sourceRef, observed: v17.sourceRef },
        { field: "contentCommit", expected: v18.contentCommit, observed: v17.contentCommit },
        { field: "contentTree", expected: v18.contentTree, observed: v17.contentTree },
      ],
    });

    await git(root, ["checkout", "--detach", base]);
    const v20 = await commitTaggedContent("v20", v18);
    const forward = await propose(v20);
    await expect(check(pullRequest(forward.head, forward.tested))).resolves.toEqual({
      kind: "TRANSITION_FORWARD",
      eventBaseCommit: base,
      testedCommit: forward.tested,
      selection: v20,
    });
  });

  it.each(["sourceRef", "contentCommit", "contentTree", "releaseInputDigest"] as const)(
    "compares the embedded predecessor's %s independently",
    async (field) => {
      const different = field === "releaseInputDigest" ? `ri1_${"0".repeat(64)}` : v17[field];
      const v20 = await commitTaggedContent("v20", { ...v18, [field]: different });
      const { head, tested } = await propose(v20);
      await expect(check(pullRequest(head, tested))).resolves.toMatchObject({
        kind: "TRANSITION_REFUSED",
        code: "PREDECESSOR_MISMATCH",
        differences: [{ field, expected: v18[field], observed: different }],
      });
    }
  );

  it("refuses a candidate selector whose recorded tree differs from its tag", async () => {
    const v20 = await commitTaggedContent("v20", v18);
    const { head, tested } = await propose({ ...v20, contentTree: v17.contentTree });
    await expect(check(pullRequest(head, tested))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "INVALID_TAG_BINDING",
      differences: [{ field: "contentTree", expected: v17.contentTree, observed: v20.contentTree }],
    });
  });

  it("refuses a base tag repointed to other content even when the selector is unchanged", async () => {
    const head = await syntheticCommit([base]);
    const tested = await syntheticCommit([base, head]);
    await git(root, ["update-ref", v18.sourceRef, v17.contentCommit]);
    await expect(check(pullRequest(head, tested))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "INVALID_TAG_BINDING",
      differences: expect.arrayContaining([
        { field: "contentCommit", expected: v18.contentCommit, observed: v17.contentCommit },
      ]),
    });
  });

  it("refuses a fresh tag attached to the base selection's content commit", async () => {
    const sourceRef = "refs/tags/content-v20";
    await git(root, ["update-ref", sourceRef, v18.contentCommit]);
    const { head, tested } = await propose({ ...v18, sourceRef });
    await expect(check(pullRequest(head, tested))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "INVALID_FORWARD_SELECTION",
      differences: [{ field: "contentCommit", observed: v18.contentCommit }],
    });
  });

  it("refuses stale base evidence and a PR merge with reversed or unexpected parents", async () => {
    const head = await syntheticCommit([base]);
    const tested = await syntheticCommit([base, head]);
    await expect(
      check({ ...pullRequest(head, tested), currentMainCommit: head })
    ).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "STALE_BASE",
      differences: [{ field: "eventBaseCommit", expected: head, observed: base }],
    });
    const reversed = await syntheticCommit([head, base]);
    await expect(check(pullRequest(head, reversed))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "INVALID_PARENTAGE",
    });
    await expect(check(pullRequest(v18.contentCommit, tested))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "INVALID_PARENTAGE",
    });
  });

  it("verifies a merge group's multi-step first-parent path and refuses secondary-only ancestry", async () => {
    const earlier = await syntheticCommit([base]);
    const tested = await syntheticCommit([earlier]);
    await expect(check(mergeGroup(tested))).resolves.toMatchObject({
      kind: "TRANSITION_UNCHANGED",
    });

    const unrelated = await syntheticCommit([]);
    const secondaryOnly = await syntheticCommit([unrelated, base]);
    await expect(check(mergeGroup(secondaryOnly))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "INVALID_PARENTAGE",
    });
  });

  it("refuses missing first-parent history and mismatched repository identity", async () => {
    const earlier = await syntheticCommit([base]);
    const tested = await syntheticCommit([earlier]);
    await rm(join(root, ".git", "objects", earlier.slice(0, 2), earlier.slice(2)));
    await expect(check(mergeGroup(tested))).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "UNAVAILABLE_GIT_EVIDENCE",
    });
    await expect(check(mergeGroup(tested), "git:github.com/example/other")).resolves.toMatchObject({
      kind: "TRANSITION_REFUSED",
      code: "WRONG_REPOSITORY",
    });
  });

  function pullRequest(prHeadCommit: string, testedCommit: string) {
    return { ...mergeGroup(testedCommit), kind: "pull_request" as const, prHeadCommit };
  }

  function mergeGroup(testedCommit: string) {
    return {
      kind: "merge_group" as const,
      eventBaseCommit: base,
      currentMainCommit: base,
      testedCommit,
    };
  }

  function check(event: CurrentMainTransitionInput["event"], identity = repositoryIdentity) {
    return client.governance.currentMainTransition(
      { locator: { workspacePath: root, expectedRepositoryIdentity: identity }, event },
      testInvocation
    );
  }

  async function writeSelector(record: CanonicalChannelSelection) {
    await writeFile(recordFile, canonicalSerializeCurrentMainRecord(record));
    await git(root, ["add", CURRENT_MAIN_V3_RECORD_PATH]);
  }

  async function commitTaggedContent(version: string, predecessor: CanonicalChannelSelection) {
    await writeSelector(predecessor);
    await writeFile(join(root, "content.md"), `Content for ${version}\n`);
    await git(root, ["add", "content.md"]);
    await git(root, ["commit", "-m", `content ${version}`]);
    await git(root, ["tag", "-a", `content-${version}`, "-m", `content ${version}`]);
    return {
      ...predecessor,
      sourceRef: `refs/tags/content-${version}`,
      contentCommit: await git(root, ["rev-parse", "HEAD"]),
      contentTree: await git(root, ["rev-parse", "HEAD^{tree}"]),
      releaseInputDigest: v17.releaseInputDigest,
    };
  }

  async function propose(record: CanonicalChannelSelection) {
    await writeSelector(record);
    await git(root, ["commit", "-m", "propose channel selection"]);
    const head = await git(root, ["rev-parse", "HEAD"]);
    return { head, tested: await syntheticCommit([base, head]) };
  }

  async function syntheticCommit(parents: readonly string[]) {
    return git(root, [
      "commit-tree",
      "HEAD^{tree}",
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      "synthetic CI result",
    ]);
  }
});
