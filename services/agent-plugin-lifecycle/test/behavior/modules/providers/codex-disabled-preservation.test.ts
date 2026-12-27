import { homedir, hostname } from "node:os";
import { describe, expect, it } from "vitest";
import { MAX_PROVIDER_FACTS } from "../../../../src/service/modules/providers/model/dto/provider-lifecycle";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  selectedContentWithPluginFiles,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

const target = { provider: "codex", home: "/tmp/codex-disabled-preservation" } as const;
const otherTarget = { provider: "claude", home: "/tmp/claude-disabled-preservation" } as const;
const selector = "cognition@rawr-hq";

function preservedMember(
  input: {
    readonly hideAfterRefresh?: boolean;
    readonly codexVersion?: string;
    readonly onInventory?: () => void;
    readonly onMutation?: () => void;
  } = {}
) {
  const content = selectedContent(["cognition", "docs"]);
  const session = fakeNativeSession({
    target,
    content,
    installed: ["cognition"],
    marketplace: "stale",
    observeCodexMarketplaceRevision: true,
    hideCodexCatalogDuringRefresh: true,
    codexVersion: input.codexVersion ?? "codex-cli 0.180.0",
    ...(input.hideAfterRefresh ? { hideCodexPluginOnMarketplaceAdd: selector } : {}),
    ...(input.onInventory ? { onInventory: input.onInventory } : {}),
    ...(input.onMutation ? { onMutation: input.onMutation } : {}),
  });
  session.setPluginEnabled("cognition", false);
  session.setCodexPluginConfiguredDisabled(selector);
  return { content, session };
}

function expectDisabled(facts: readonly { readonly kind: string; readonly subject: string }[]) {
  expect(facts).toContainEqual(
    expect.objectContaining({ kind: "plugin-disabled", subject: selector })
  );
  expect(facts).toContainEqual(
    expect.objectContaining({ kind: "plugin-installed", subject: selector })
  );
  expect(facts).toContainEqual(
    expect.objectContaining({
      kind: "plugin-file",
      subject: `${selector}/.codex-plugin/plugin.json`,
    })
  );
  expect(facts).not.toContainEqual(
    expect.objectContaining({ kind: "plugin-enabled", subject: selector })
  );
}

describe("Codex disabled selected member preservation", () => {
  it("reports the disabled member and preserves it through a pin rotation, unrelated install and repeat", async () => {
    const { content, session } = preservedMember();
    session.setForeignPlugin("foreign", "other", true, {
      enabled: true,
      runtime: {
        capabilities: [{ surface: "skill", name: "cognition:cognition" }],
        unobserved: [],
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const request = { ...channelRequest, targets: [target] };

    const status = await client.providers.status(request, testInvocation);
    expect(status.classification).toBe("Drifted");
    expectDisabled(status.targets[0]!.facts);

    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview.classification).toBe("Planned");
    expectDisabled(preview.targets[0]!.facts);
    expect(preview.targets[0]).toMatchObject({
      plannedSteps: expect.arrayContaining([
        expect.objectContaining({
          action: "plugin-install",
          selector: "docs@rawr-hq",
        }),
      ]),
    });
    expect(preview.targets[0]).not.toMatchObject({
      plannedSteps: expect.arrayContaining([expect.objectContaining({ selector })]),
    });
    expect(session.mutationCalls()).toEqual([]);

    const applied = await client.providers.sync(request, testInvocation);
    expect(applied.classification).toBe("Changed");
    expect(applied.targets[0]!.operations).toEqual([
      { kind: "marketplace-removed", identity: "rawr-hq" },
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-installed", selector: "docs@rawr-hq" },
    ]);
    expectDisabled(applied.targets[0]!.facts);
    const commands = [...session.mutationCalls()];

    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expectDisabled(repeat.targets[0]!.facts);
    const statusAfter = await client.providers.status(request, testInvocation);
    expect(statusAfter.classification).toBe("Converged");
    expectDisabled(statusAfter.targets[0]!.facts);
    expect(session.mutationCalls()).toEqual(commands);
  });

  it.each(["changed bytes", "absent install", "unknown enablement", "unreadable bytes"] as const)(
    "blocks the entire group on %s for a configured disabled member",
    async (obstruction) => {
      const { content, session } = preservedMember();
      const other = fakeNativeSession({ target: otherTarget, content });
      if (obstruction === "changed bytes") {
        session.setPluginFile(
          "cognition",
          ".codex-plugin/plugin.json",
          new TextEncoder().encode("{}")
        );
      } else if (obstruction === "absent install") {
        session.hidePluginFromCatalog(selector);
      } else if (obstruction === "unknown enablement") {
        session.setPluginEnabled("cognition", null);
      } else {
        session.unavailablePluginFiles.add(selector);
      }
      const { client } = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([session, other])
      );
      const request = { ...channelRequest, targets: [target, otherTarget] };

      for (const syncRequest of [{ ...request, dryRun: true as const }, request]) {
        const result = await client.providers.sync(syncRequest, testInvocation);
        expect(result.classification).toBe("Failed");
        expect(result.issues).toContainEqual(
          expect.objectContaining({ code: "PluginDisabled", pluginId: "cognition" })
        );
        expect(result.targets.map((entry) => entry.classification)).toEqual([
          "NotAttempted",
          "Failed",
        ]);
      }
      expect(other.mutationCalls()).toEqual([]);
      expect(session.mutationCalls()).toEqual([]);
    }
  );

  it.each(["codex-cli 0.177.1", "codex-cli 0.178.0"])(
    "refuses refresh with unqualified %s before any target writes",
    async (codexVersion) => {
      const { content, session } = preservedMember({ codexVersion });
      const other = fakeNativeSession({ target: otherTarget, content });
      const { client } = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([session, other])
      );

      const result = await client.providers.sync(
        { ...channelRequest, targets: [target, otherTarget] },
        testInvocation
      );
      expect(result.classification).toBe("Failed");
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "CapabilityMissing",
          detail: expect.stringContaining(`requires codex-cli 0.180.0. Observed ${codexVersion}.`),
        })
      );
      expect(other.mutationCalls()).toEqual([]);
      expect(session.mutationCalls()).toEqual([]);
    }
  );

  it("stops a group before writes if final preflight loses the opening disablement evidence", async () => {
    let observations = 0;
    const { content, session } = preservedMember({
      onInventory: () => {
        if (++observations !== 2) return;
        session.setCodexPluginConfigured(selector, false);
        session.setPluginEnabled("cognition", true);
      },
    });
    const other = fakeNativeSession({ target: otherTarget, content });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session, other])
    );

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target, otherTarget] },
      testInvocation
    );
    expect(result.classification).toBe("Failed");
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "PluginDisabled" }));
    expect(other.mutationCalls()).toEqual([]);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("refuses to refresh when the last inventory first observes a disabled member", async () => {
    const content = selectedContent();
    let observations = 0;
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      observeCodexMarketplaceRevision: true,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      codexVersion: "codex-cli 0.178.0",
      onInventory: () => {
        if (++observations !== 3) return;
        session.setPluginEnabled("cognition", false);
        session.setCodexPluginConfiguredDisabled(selector);
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Failed");
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: "PluginDisabled", pluginId: "cognition" })
    );
    expect(observations).toBe(3);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("keeps a newly disabled selected install when its row changes after marketplace re-add", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      observeCodexMarketplaceRevision: true,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      codexVersion: "codex-cli 0.180.0",
      onInventory: () => {
        if (!session.mutationCalls().includes("mutate:marketplace-add")) return;
        session.setPluginEnabled("cognition", false);
        session.setCodexPluginConfiguredDisabled(selector);
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.operations).toEqual([
      { kind: "marketplace-removed", identity: "rawr-hq" },
      { kind: "marketplace-added", identity: "rawr-hq" },
    ]);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "PluginDisabled" }));
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-remove",
      "mutate:marketplace-add",
    ]);
  });

  it("does not install a missing selected member whose config is newly disabled after marketplace add", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "absent",
      observeCodexMarketplaceRevision: true,
      onInventory: () => {
        if (session.mutationCalls().includes("mutate:marketplace-add")) {
          session.setCodexPluginConfiguredDisabled(selector);
        }
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
    ]);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ code: "PluginDisabled", pluginId: "cognition" })
    );
    expect(session.mutationCalls()).toEqual(["mutate:marketplace-add"]);
  });

  it("keeps a removal unconfirmed when disabled config reappears during postcondition verification", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "exact",
      observeCodexMarketplaceRevision: true,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      onInventory: () => {
        if (session.mutationCalls().includes(`mutate:plugin-remove:${selector}`)) {
          session.setCodexPluginConfiguredDisabled(selector);
        }
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Failed");
    expect(result.targets[0]?.operations).toEqual([]);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "VerificationFailed",
        detail: "Native operation plugin-removed returned without its postcondition.",
      })
    );
    expect(session.mutationCalls()).toEqual([`mutate:plugin-remove:${selector}`]);
  });

  it("keeps late disabled members visible to skill discovery when payload facts fill the result", async () => {
    const payloadFiles = Object.fromEntries(
      Array.from({ length: MAX_PROVIDER_FACTS }, (_, index) => [
        `references/payload-${index}.md`,
        "fixture payload",
      ])
    );
    const content = selectedContentWithPluginFiles(["cognition", "docs"], {
      cognition: payloadFiles,
    });
    const session = fakeNativeSession({
      target,
      content,
      installed: ["cognition", "docs"],
    });
    session.setPluginEnabled("docs", false);
    session.setCodexPluginConfiguredDisabled("docs@rawr-hq");
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const cwd = "/fixture/working-directory";
    const skill = {
      name: "cognition:cognition",
      path: `${target.home}/plugins/cache/rawr-hq/cognition/skills/cognition/SKILL.md`,
      scope: "user",
      pluginId: selector,
      enabled: true,
    } as const;

    const result = await client.providers.sync(
      {
        ...channelRequest,
        targets: [target],
        dryRun: true,
        codexSkillObservation: {
          source: "codex.skills/list",
          host: hostname(),
          userHome: homedir(),
          codexHome: target.home,
          cwd,
          forceReload: true,
          codexVersion: "0.180.0",
          observedAtMs: Date.now(),
          result: { data: [{ cwd, skills: [skill], errors: [] }] },
        },
      },
      testInvocation
    );
    expect(result.classification).toBe("Converged");
    expect(result.targets[0]?.facts).toHaveLength(MAX_PROVIDER_FACTS);
    expect(result.targets[0]?.facts).toContainEqual(
      expect.objectContaining({ kind: "plugin-disabled", subject: "docs@rawr-hq" })
    );
    expect(result.targets[0]).toMatchObject({
      codexSkillDiscovery: { status: "NoOverlap", pluginEntries: [skill] },
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it("stops after re-add if the disabled selector is still hidden", async () => {
    const { content, session } = preservedMember({ hideAfterRefresh: true });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Failed");
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "PluginDisabled" }));
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-remove",
      "mutate:marketplace-add",
    ]);
  });

  it("rejects a disabled member that returns enabled after refresh even when it is file-exact", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target,
      content,
      installed: ["cognition"],
      marketplace: "stale",
      observeCodexMarketplaceRevision: true,
      hideCodexCatalogDuringRefresh: true,
      codexVersion: "codex-cli 0.180.0",
      onInventory: () => {
        if (!session.mutationCalls().includes("mutate:marketplace-add")) return;
        session.setCodexPluginConfigured(selector, false);
        session.setPluginEnabled("cognition", true);
      },
    });
    session.setPluginEnabled("cognition", false);
    session.setCodexPluginConfiguredDisabled(selector);
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Failed");
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "PluginDisabled" }));
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-remove",
      "mutate:marketplace-add",
    ]);
  });

  it("fails final verification if unrelated work changes the preserved member's effective state", async () => {
    const { content, session } = preservedMember({
      onMutation: () => {
        if (session.mutationCalls().includes("mutate:marketplace-add")) {
          session.setPluginEnabled("cognition", true);
        }
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Failed");
    expect(result.issues).toContainEqual(expect.objectContaining({ code: "PluginDisabled" }));
    expect(result.targets[0]!.operations).toContainEqual({
      kind: "plugin-installed",
      selector: "docs@rawr-hq",
    });
    expect(result.targets[0]!.facts).not.toContainEqual(
      expect.objectContaining({ kind: "plugin-enabled", subject: selector })
    );
  });
});
