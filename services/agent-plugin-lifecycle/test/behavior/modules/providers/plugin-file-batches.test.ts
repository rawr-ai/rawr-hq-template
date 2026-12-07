import {
  MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES,
  NativeProviderPluginFileBatchesReadInputSchema,
} from "@habitat-ai/resource-native-agent-provider";
import { Effect } from "effect";
import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import {
  assessNativePluginFileBatch,
  batchNativePluginFileReads,
  type NativePluginFileReadPlan,
  nativePluginFileBatchRequest,
  planNativePluginFileReads,
} from "../../../../src/service/modules/providers/model/policy/native-state";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

const target = channelRequest.targets[0];
if (target === undefined) throw new Error("Expected one fixture target");

const readBatches = (calls: readonly string[]) =>
  calls.filter((call) => call.startsWith("read-batches:"));

async function installedPlans(pluginIds: readonly string[]) {
  const content = selectedContent(pluginIds);
  const session = fakeNativeSession({ target, content, installed: pluginIds });
  const inventory = await Effect.runPromise(session.inventory());
  return { session, plans: planNativePluginFileReads(content, target, inventory) };
}

describe("selected plugin file reads", () => {
  it("issues one native multi-plugin read per assessment however many members are selected", async () => {
    const readsFor = async (pluginIds: readonly string[], operation: "status" | "sync") => {
      const content = selectedContent(pluginIds);
      const session = fakeNativeSession({ target, content, installed: pluginIds });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const result =
        operation === "status"
          ? await client.providers.status(channelRequest, testInvocation)
          : await client.providers.sync(channelRequest, testInvocation);
      expect(result.classification).toBe("Converged");
      expect(session.mutationCalls()).toEqual([]);
      return session;
    };

    for (const operation of ["status", "sync"] as const) {
      const one = await readsFor(["cognition"], operation);
      const many = await readsFor(["cognition", "dev", "docs"], operation);

      expect(readBatches(one.calls)).toHaveLength(1);
      expect(readBatches(many.calls)).toHaveLength(1);
      // Every selected member's complete manifest is still requested with exact byte bounds.
      const content = selectedContent(["cognition", "dev", "docs"]);
      expect(many.fileReadRequests).toEqual(
        content.members.map((member) => ({
          selector: `${member.pluginId}@rawr-hq`,
          verifyCompleteTree: true,
          files: member.manifest.map((file) => ({
            relativePath: file.path,
            maxBytes: file.byteLength,
            mode: file.mode === 0o755 ? "0755" : "0644",
          })),
        }))
      );
    }
  });

  it("still reports drift for the one member whose installed bytes differ", async () => {
    const pluginIds = ["cognition", "dev", "docs"];
    const content = selectedContent(pluginIds);
    const session = fakeNativeSession({ target, content, installed: pluginIds });
    const docs = content.members.find((member) => member.pluginId === "docs");
    const file = docs?.manifest[0];
    if (docs === undefined || file === undefined) throw new Error("Expected the docs member");
    session.setPluginFile("docs", file.path, new Uint8Array([0]));
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.status(channelRequest, testInvocation);

    expect(result.classification).not.toBe("Converged");
    const mismatches = result.targets[0]?.issues.filter(
      (issue) => issue.code === "PluginFileMismatch"
    );
    expect(mismatches?.length).toBeGreaterThan(0);
    expect(mismatches?.every((issue) => issue.pluginId === "docs")).toBe(true);
    expect(readBatches(session.calls)).toHaveLength(1);
  });

  it("fails only the member the provider could not read and still verifies the others", async () => {
    const pluginIds = ["cognition", "dev", "docs"];
    const content = selectedContent(pluginIds);
    const session = fakeNativeSession({ target, content, installed: pluginIds });
    session.unavailablePluginFiles.add(`dev@${content.marketplace.identity}`);
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.status(channelRequest, testInvocation);

    expect(result.classification).toBe("Failed");
    const issues = result.targets[0]?.issues ?? [];
    expect(issues.filter((issue) => issue.code === "NativeObservationFailed")).toEqual([
      expect.objectContaining({
        pluginId: "dev",
        detail: expect.stringContaining("fixture plugin files unavailable"),
      }),
    ]);
    expect(issues.some((issue) => issue.code === "PluginFileMismatch")).toBe(false);
    expect(session.fileReadRequests.map((request) => request.selector)).toEqual([
      `cognition@${content.marketplace.identity}`,
      `docs@${content.marketplace.identity}`,
    ]);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("keeps every plan in one request within the provider bounds and splits beyond them", async () => {
    const { plans } = await installedPlans(["cognition", "dev", "docs"]);
    expect(plans).toHaveLength(3);

    const batches = batchNativePluginFileReads(plans);
    expect(batches).toEqual([plans]);
    expect(
      Value.Check(
        NativeProviderPluginFileBatchesReadInputSchema,
        nativePluginFileBatchRequest(plans)
      )
    ).toBe(true);

    const [first, second, third] = plans;
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("Expected three plans");
    }
    const oversized: NativePluginFileReadPlan = {
      ...second,
      files: second.files.map((entry, index) =>
        index === 0 ? { ...entry, byteLength: MAX_NATIVE_PROVIDER_PLUGIN_FILES_TOTAL_BYTES } : entry
      ),
    };
    expect(batchNativePluginFileReads([first, oversized, third])).toEqual([
      [first],
      [oversized],
      [third],
    ]);
    // A repeated selector never shares a request, so the provider's distinct-selector rule holds.
    expect(batchNativePluginFileReads([first, first])).toEqual([[first], [first]]);
    expect(batchNativePluginFileReads([])).toEqual([]);
  });

  it("fails only the unavailable plan and refuses outcomes that do not match their plan", async () => {
    const { session, plans } = await installedPlans(["cognition", "docs"]);
    const [cognition, docs] = plans;
    if (cognition === undefined || docs === undefined) throw new Error("Expected two plans");
    const observation = async (plan: NativePluginFileReadPlan) => ({
      kind: "Observed" as const,
      observation: await Effect.runPromise(
        session.readPluginFiles(nativePluginFileBatchRequest([plan]).plugins[0]!)
      ),
    });
    const observedCognition = await observation(cognition);
    const observedDocs = await observation(docs);

    const partial = assessNativePluginFileBatch(plans, {
      plugins: [
        observedCognition,
        { kind: "Unavailable", selector: docs.selector, reason: "Missing", detail: "gone" },
      ],
    });
    expect(partial[0]).toMatchObject({
      selector: cognition.selector,
      matches: true,
      failed: false,
    });
    expect(partial[1]).toMatchObject({ selector: docs.selector, matches: false, failed: true });
    expect(partial[1]?.issues[0]?.detail).toContain("gone");

    // Outcomes correlate by position: a swapped or short answer never verifies a plan.
    const swapped = assessNativePluginFileBatch(plans, {
      plugins: [observedDocs, observedCognition],
    });
    expect(swapped.map((entry) => entry.failed)).toEqual([true, true]);
    const short = assessNativePluginFileBatch(plans, { plugins: [observedCognition] });
    expect(short.map((entry) => entry.failed)).toEqual([true, true]);
    const misattributed = assessNativePluginFileBatch(plans, {
      plugins: [
        observedCognition,
        { kind: "Unavailable", selector: cognition.selector, reason: "Missing", detail: "gone" },
      ],
    });
    expect(misattributed[1]?.issues[0]?.detail).toContain("invalid file batch");
  });
});
