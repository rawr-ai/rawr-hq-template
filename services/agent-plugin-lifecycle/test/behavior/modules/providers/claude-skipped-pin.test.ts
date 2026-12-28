import { describe, expect, it } from "vitest";
import {
  chosenRevision,
  middleRevision,
  oldRevision,
  skippedReleaseFixture,
} from "../../../support/modules/providers/skipped-release";
import { testInvocation } from "../../../support/service/client";

describe("Claude sync across a skipped release", () => {
  it("still rotates a pinned immediate predecessor without an explicit from-ref", async () => {
    const fixture = skippedReleaseFixture({ installedRevision: middleRevision });

    const result = await fixture.client.providers.sync(fixture.request, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(fixture.bindingReads).toEqual([]);
    expect(fixture.add).toHaveBeenCalledExactlyOnceWith(
      fixture.chosenSource,
      {
        identity: "rawr-hq",
        authorizedPreviousRevision: middleRevision,
      },
      []
    );
  });

  it("requires opt-in to preview and rotate directly from the installed old ref", async () => {
    const fixture = skippedReleaseFixture();
    const defaultPreview = await fixture.client.providers.sync(
      { ...fixture.request, dryRun: true },
      testInvocation
    );
    expect(defaultPreview).toMatchObject({
      classification: "Blocked",
      targets: [{ plannedSteps: [], operations: [] }],
    });
    expect(defaultPreview.issues).toContainEqual(
      expect.objectContaining({ code: "MarketplaceCollision" })
    );
    expect(fixture.bindingReads).toEqual([]);
    expect(fixture.claude.mutationCalls()).toEqual([]);
    expect(fixture.inspect.mock.calls.map(([input]) => input.authorizedPreviousRevision)).toEqual([
      middleRevision,
    ]);

    const request = await fixture.withOptIn();
    const preview = await fixture.client.providers.sync(
      { ...request, dryRun: true },
      testInvocation
    );
    expect(preview).toMatchObject({
      classification: "Planned",
      selection: { sourceRef: `refs/tags/${chosenRevision}` },
      targets: [
        {
          plannedSteps: [
            { kind: "guard-marketplace-refresh", identity: "rawr-hq" },
            { kind: "command", action: "marketplace-add", identity: "rawr-hq" },
            { kind: "retire-omitted", observedMcpNames: [], observedPluginSelectors: [] },
          ],
          operations: [],
        },
      ],
    });
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "MarketplaceDrift",
        detail: expect.stringContaining(
          `would rotate its user settings ref from ${oldRevision} to ${chosenRevision}`
        ),
      })
    );
    expect(fixture.claude.mutationCalls()).toEqual([]);
    expect(fixture.bindingReads).toEqual([
      middleRevision,
      oldRevision,
      middleRevision,
      oldRevision,
    ]);
    expect(fixture.inspect.mock.calls.map(([input]) => input.authorizedPreviousRevision)).toEqual([
      middleRevision,
      undefined,
      oldRevision,
    ]);

    fixture.bindingReads.length = 0;
    const applied = await fixture.client.providers.sync(request, testInvocation);
    expect(applied).toMatchObject({
      classification: "Changed",
      selection: { sourceRef: `refs/tags/${chosenRevision}` },
      targets: [{ operations: [{ kind: "marketplace-added", identity: "rawr-hq" }] }],
    });
    expect(fixture.bindingReads).toEqual([
      middleRevision,
      oldRevision,
      middleRevision,
      oldRevision,
    ]);
    expect(fixture.add).toHaveBeenCalledExactlyOnceWith(
      fixture.chosenSource,
      {
        identity: "rawr-hq",
        authorizedPreviousRevision: oldRevision,
      },
      []
    );
    expect(fixture.claude.mutationCalls()).toEqual(["mutate:marketplace-add"]);
    expect(fixture.claude.marketplaceAddSources()).toEqual([fixture.chosenSource]);

    fixture.bindingReads.length = 0;
    const repeat = await fixture.client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(fixture.bindingReads).toEqual([]);
    expect(fixture.add).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])(
    "blocks the whole group when a historical binding changes after native preflight (dry run %s)",
    async (dryRun) => {
      const fixture = skippedReleaseFixture({ changeHistoricalEvidence: true, withCodex: true });
      const request = await fixture.withOptIn();
      const result = await fixture.client.providers.sync(
        { ...request, ...(dryRun ? { dryRun: true as const } : {}) },
        testInvocation
      );

      expect(result.classification).toBe("Blocked");
      expect(fixture.bindingReads).toEqual([middleRevision, oldRevision, middleRevision]);
      expect(fixture.add).not.toHaveBeenCalled();
      expect(fixture.claude.mutationCalls()).toEqual([]);
      expect(fixture.codex.mutationCalls()).toEqual([]);
      if (dryRun) {
        expect(result.targets).toMatchObject([{ plannedSteps: [] }, { plannedSteps: [] }]);
      }
    }
  );

  it("requires the matching selection pin before inspecting Claude", async () => {
    const fixture = skippedReleaseFixture();
    const request = { ...fixture.request, claudeFromRef: oldRevision };
    await expect(fixture.client.providers.sync(request, testInvocation)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    const result = await fixture.client.providers.sync(
      { ...request, expectedSelectionPin: `sp1_${"0".repeat(64)}` },
      testInvocation
    );

    expect(result.classification).toBe("Blocked");
    expect(fixture.inspect).not.toHaveBeenCalled();
    expect(fixture.bindingReads).toEqual([]);
    expect(fixture.claude.mutationCalls()).toEqual([]);
  });

  it("preserves a foreign settings declaration even with valid reviewed history", async () => {
    const fixture = skippedReleaseFixture({ foreignSettings: true, withCodex: true });
    const result = await fixture.client.providers.sync(await fixture.withOptIn(), testInvocation);

    expect(result.classification).toBe("Blocked");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "MarketplaceCollision",
        detail: expect.stringContaining("different source, URL, or sparsePaths"),
      })
    );
    expect(fixture.bindingReads).toEqual([middleRevision, oldRevision]);
    expect(fixture.add).not.toHaveBeenCalled();
    expect(fixture.claude.mutationCalls()).toEqual([]);
    expect(fixture.codex.mutationCalls()).toEqual([]);
  });
});
