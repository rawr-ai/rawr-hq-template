import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  selectedContentWithExecutableScript,
  selectedContentWithPluginFiles,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

const encoder = new TextEncoder();

const THIRTEEN_PLUGINS = [
  "alpha",
  "beta",
  "cognition",
  "delta",
  "dev",
  "docs",
  "epsilon",
  "gamma",
  "hq",
  "omega",
  "search",
  "sigma",
  "zeta",
] as const;

const REPOSITORY_URL = "https://github.com/rawr-ai/rawr-hq.git";

function gitSource(revision: string) {
  return {
    kind: "git" as const,
    repositoryUrl: REPOSITORY_URL,
    revision,
    sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"] as const,
  };
}

describe("Provider delta sync with complete-tree verification", () => {
  it("replaces only the one changed plugin out of 13 across Claude, pinned Codex, and Antigravity, preserves foreign plugins, and does zero mutations on repeat", async () => {
    const v2 = selectedContentWithPluginFiles(
      THIRTEEN_PLUGINS,
      {
        hq: {
          "skills/hq/references/guide.md": "Updated HQ guide v2\n",
        },
      },
      gitSource("agent-plugins-v2")
    );

    const matrix = [
      {
        provider: "claude" as const,
        home: "/tmp/claude-delta",
        foreignMarketplace: "foreign-marketplace",
        expectedGuard: "guard-marketplace-refresh" as const,
        expectedMutations: [
          "mutate:marketplace-add",
          "mutate:plugin-remove:hq@rawr-hq",
          "mutate:plugin-install:hq@rawr-hq",
          "mutate:plugin-enable:hq@rawr-hq",
        ],
      },
      {
        provider: "codex" as const,
        home: "/tmp/codex-delta",
        foreignMarketplace: "foreign-marketplace",
        expectedGuard: "guard-marketplace-removal" as const,
        expectedMutations: [
          "mutate:marketplace-remove",
          "mutate:marketplace-add",
          "mutate:plugin-remove:hq@rawr-hq",
          "mutate:plugin-install:hq@rawr-hq",
        ],
      },
      {
        provider: "antigravity" as const,
        home: "/tmp/antigravity-delta",
        foreignMarketplace: "unmanaged-local",
        expectedGuard: "guard-marketplace-removal" as const,
        expectedMutations: [
          "mutate:marketplace-remove",
          "mutate:marketplace-add",
          "mutate:plugin-remove:hq@rawr-hq",
          "mutate:plugin-install:hq@rawr-hq",
          "mutate:plugin-enable:hq@rawr-hq",
        ],
      },
    ] as const;

    const sessions = matrix.map((entry) => {
      const session = fakeNativeSession({
        target: { provider: entry.provider, home: entry.home },
        content: v2,
        marketplace: "stale",
        observeCodexMarketplaceRevision: entry.provider === "codex",
        installed: THIRTEEN_PLUGINS,
        cascadeRemovePluginsOnMarketplaceRemove: entry.provider === "claude",
      });
      if (entry.provider === "antigravity") {
        session.setStaleManagedPluginFile(
          "hq",
          "skills/hq/references/guide.md",
          encoder.encode("Reference for hq\n")
        );
      } else {
        session.setPluginFile(
          "hq",
          "skills/hq/references/guide.md",
          encoder.encode("Reference for hq\n")
        );
      }
      session.setForeignPlugin("unrelated", entry.foreignMarketplace, true);
      return session;
    });

    const request = {
      ...channelRequest,
      targets: matrix.map((entry) => ({ provider: entry.provider, home: entry.home })),
    };
    const { client } = createProviderLifecycleClient(v2, new FakeNativeProviders(sessions));

    // Dry-run preview plans only `hq@rawr-hq` and performs zero mutations.
    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview.operation).toBe("sync");
    expect("dryRun" in preview && preview.dryRun).toBe(true);
    expect(preview.classification).toBe("Planned");
    if (preview.operation !== "sync" || !("dryRun" in preview) || !preview.dryRun) {
      throw new Error("Expected dry-run sync preview result");
    }
    for (const [index, entry] of matrix.entries()) {
      expect(sessions[index]?.mutationCalls()).toEqual([]);
      const target = preview.targets.find((item) => item.target.provider === entry.provider);
      if (target?.classification !== "Planned") {
        throw new Error(`Expected ${entry.provider} preview target to be Planned`);
      }
      expect(target.plannedSteps[0]).toEqual({
        kind: entry.expectedGuard,
        identity: "rawr-hq",
      });
      const plannedSelectors = target.plannedSteps.flatMap((step) =>
        "selector" in step ? [step.selector] : []
      );
      expect(new Set(plannedSelectors)).toEqual(new Set(["hq@rawr-hq"]));
    }

    // Apply sync: exact minimal native mutations per provider, preserving all 12 unchanged + foreign plugins.
    const applied = await client.providers.sync(request, testInvocation);
    expect(applied.classification).toBe("Changed");
    for (const [index, entry] of matrix.entries()) {
      const session = sessions[index]!;
      expect(session.mutationCalls()).toEqual(entry.expectedMutations);
      const inventory = await Effect.runPromise(session.inventory());
      expect(inventory.plugins).toContainEqual(
        expect.objectContaining({
          selector: `unrelated@${entry.foreignMarketplace}`,
          marketplaceIdentity: entry.foreignMarketplace,
          installed: true,
        })
      );
      for (const pluginId of THIRTEEN_PLUGINS) {
        expect(session.hasPlugin(pluginId)).toBe(true);
      }
    }

    // Repeat sync converges with zero additional mutations.
    const beforeRepeat = sessions.map((session) => session.mutationCalls().length);
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(repeat.targets.every((target) => target.operations.length === 0)).toBe(true);
    expect(sessions.map((session) => session.mutationCalls().length)).toEqual(beforeRepeat);
  });

  it("detects a deletion-only stale extra file via completeTreeMatches and replaces only that plugin across all three providers", async () => {
    const content = selectedContent(["cognition", "hq"], gitSource("agent-plugins-v2"));
    const targets = [
      { provider: "claude" as const, home: "/tmp/claude-extra-file" },
      { provider: "codex" as const, home: "/tmp/codex-extra-file" },
      { provider: "antigravity" as const, home: "/tmp/antigravity-extra-file" },
    ] as const;

    const sessions = targets.map((target) =>
      fakeNativeSession({
        target,
        content,
        marketplace: "exact",
        observeCodexMarketplaceRevision: target.provider === "codex",
        installed: ["cognition", "hq"],
      })
    );
    const [claude, codex, antigravity] = sessions as [
      (typeof sessions)[0],
      (typeof sessions)[1],
      (typeof sessions)[2],
    ];

    // All declared files in `hq` match byte-for-byte, but an obsolete undeclared file remains.
    claude.setPluginFile(
      "hq",
      "skills/hq/references/obsolete.md",
      encoder.encode("stale removed reference\n")
    );
    codex.setPluginFile(
      "hq",
      "skills/hq/references/obsolete.md",
      encoder.encode("stale removed reference\n")
    );
    antigravity.setStaleManagedPluginFile(
      "hq",
      "skills/hq/references/obsolete.md",
      encoder.encode("stale removed reference\n")
    );

    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders(sessions));
    const request = { ...channelRequest, targets };

    const status = await client.providers.status(request, testInvocation);
    expect(status.classification).toBe("Drifted");
    for (const targetResult of status.targets) {
      expect(targetResult.classification).toBe("Drifted");
      expect(targetResult.issues).toEqual([
        expect.objectContaining({
          code: "PluginFileMismatch",
          pluginId: "hq",
        }),
      ]);
    }

    const synced = await client.providers.sync(request, testInvocation);
    expect(synced.classification).toBe("Changed");
    expect(claude.mutationCalls()).toEqual([
      "mutate:plugin-remove:hq@rawr-hq",
      "mutate:plugin-install:hq@rawr-hq",
      "mutate:plugin-enable:hq@rawr-hq",
    ]);
    expect(codex.mutationCalls()).toEqual([
      "mutate:plugin-remove:hq@rawr-hq",
      "mutate:plugin-install:hq@rawr-hq",
    ]);
    expect(antigravity.mutationCalls()).toEqual([
      "mutate:plugin-remove:hq@rawr-hq",
      "mutate:plugin-install:hq@rawr-hq",
      "mutate:plugin-enable:hq@rawr-hq",
    ]);

    // Repeat converges with zero writes because replacement cleared the obsolete file.
    const counts = sessions.map((session) => session.mutationCalls().length);
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(sessions.map((session) => session.mutationCalls().length)).toEqual(counts);
  });

  it("detects executable file mode drift even when bytes match and replaces only the drifted plugin", async () => {
    const content = selectedContentWithExecutableScript(
      ["hq", "cognition"],
      gitSource("agent-plugins-v2"),
      "complete-set"
    );
    const targets = [
      { provider: "claude" as const, home: "/tmp/claude-mode-drift" },
      { provider: "codex" as const, home: "/tmp/codex-mode-drift" },
      { provider: "antigravity" as const, home: "/tmp/antigravity-mode-drift" },
    ] as const;
    const sessions = targets.map((target) =>
      fakeNativeSession({
        target,
        content,
        marketplace: "exact",
        observeCodexMarketplaceRevision: target.provider === "codex",
        installed: ["hq", "cognition"],
      })
    );
    const [claude, codex, antigravity] = sessions as [
      (typeof sessions)[0],
      (typeof sessions)[1],
      (typeof sessions)[2],
    ];

    // Drop executable bit on scripts/setup.sh while keeping exact bytes.
    claude.setPluginFileMode("hq", "scripts/setup.sh", 0o644);
    codex.setPluginFileMode("hq", "scripts/setup.sh", 0o644);
    antigravity.setStaleManagedPluginFileMode("hq", "scripts/setup.sh", 0o644);

    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders(sessions));
    const request = { ...channelRequest, targets };

    const status = await client.providers.status(request, testInvocation);
    expect(status.classification).toBe("Drifted");
    for (const targetResult of status.targets) {
      expect(
        targetResult.issues.every(
          (issue) => issue.code === "PluginFileMismatch" && issue.pluginId === "hq"
        )
      ).toBe(true);
      expect(targetResult.issues.length).toBeGreaterThan(0);
    }

    const synced = await client.providers.sync(request, testInvocation);
    expect(synced.classification).toBe("Changed");
    expect(claude.mutationCalls()).toEqual([
      "mutate:plugin-remove:hq@rawr-hq",
      "mutate:plugin-install:hq@rawr-hq",
      "mutate:plugin-enable:hq@rawr-hq",
    ]);
    expect(codex.mutationCalls()).toEqual([
      "mutate:plugin-remove:hq@rawr-hq",
      "mutate:plugin-install:hq@rawr-hq",
    ]);
    expect(antigravity.mutationCalls()).toEqual([
      "mutate:plugin-remove:hq@rawr-hq",
      "mutate:plugin-install:hq@rawr-hq",
      "mutate:plugin-enable:hq@rawr-hq",
    ]);

    const counts = sessions.map((session) => session.mutationCalls().length);
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(sessions.map((session) => session.mutationCalls().length)).toEqual(counts);
  });

  it("fails closed without mutating when the provider omits completeTreeMatches or a requested file mode", async () => {
    const content = selectedContent(["cognition", "hq"], gitSource("agent-plugins-v2"));
    const target = { provider: "claude" as const, home: "/tmp/claude-missing-proof" };

    for (const omission of ["completeTreeMatches", "mode"] as const) {
      const session = fakeNativeSession({
        target,
        content,
        marketplace: "exact",
        installed: ["cognition", "hq"],
      });
      if (omission === "completeTreeMatches") {
        session.omitCompleteTreeMatches = true;
      } else {
        session.omitObservedFileMode = true;
      }

      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const request = { ...channelRequest, targets: [target] as const };

      const status = await client.providers.status(request, testInvocation);
      expect(status.classification).toBe("Failed");
      expect(status.targets[0]?.issues).toContainEqual(
        expect.objectContaining({ code: "NativeObservationFailed" })
      );

      const synced = await client.providers.sync(request, testInvocation);
      expect(synced.classification).toBe("Failed");
      expect(synced.targets[0]?.issues).toContainEqual(
        expect.objectContaining({ code: "NativeObservationFailed" })
      );
      expect(session.mutationCalls()).toEqual([]);
    }
  });

  it("repoints a tag move with identical installed payloads without reinstalling any plugin on Claude, pinned Codex, or Antigravity", async () => {
    const content = selectedContent(["cognition", "dev", "hq"], gitSource("agent-plugins-v2"));
    const targets = [
      { provider: "claude" as const, home: "/tmp/claude-pin-only" },
      { provider: "codex" as const, home: "/tmp/codex-pin-only" },
      { provider: "antigravity" as const, home: "/tmp/antigravity-pin-only" },
    ] as const;

    const sessions = targets.map((target) =>
      fakeNativeSession({
        target,
        content,
        marketplace: "stale",
        observeCodexMarketplaceRevision: target.provider === "codex",
        installed: ["cognition", "dev", "hq"],
        cascadeRemovePluginsOnMarketplaceRemove: target.provider === "claude",
      })
    );
    const [claude, codex, antigravity] = sessions as [
      (typeof sessions)[0],
      (typeof sessions)[1],
      (typeof sessions)[2],
    ];

    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders(sessions));
    const request = { ...channelRequest, targets };

    const synced = await client.providers.sync(request, testInvocation);
    expect(synced.classification).toBe("Changed");
    expect(claude.mutationCalls()).toEqual(["mutate:marketplace-add"]);
    expect(codex.mutationCalls()).toEqual(["mutate:marketplace-remove", "mutate:marketplace-add"]);
    expect(antigravity.mutationCalls()).toEqual([
      "mutate:marketplace-remove",
      "mutate:marketplace-add",
    ]);

    const counts = sessions.map((session) => session.mutationCalls().length);
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(sessions.map((session) => session.mutationCalls().length)).toEqual(counts);
  });

  it("recovers from an interrupted install of one changed plugin without reinstalling unchanged plugins", async () => {
    const content = selectedContentWithPluginFiles(
      ["cognition", "dev", "hq"],
      { hq: { "skills/hq/references/guide.md": "Updated HQ guide v2\n" } },
      gitSource("agent-plugins-v2")
    );
    const target = { provider: "claude" as const, home: "/tmp/claude-interrupted" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["cognition", "dev", "hq"],
      cascadeRemovePluginsOnMarketplaceRemove: true,
    });
    session.setPluginFile(
      "hq",
      "skills/hq/references/guide.md",
      encoder.encode("Reference for hq\n")
    );
    session.installFailure = "command-failed";

    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const request = { ...channelRequest, targets: [target] as const };

    const failed = await client.providers.sync(request, testInvocation);
    expect(failed.classification).toBe("Partial");
    expect(failed.targets[0]?.classification).toBe("Failed");
    expect(failed.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-removed", selector: "hq@rawr-hq" },
    ]);
    expect(session.hasPlugin("cognition")).toBe(true);
    expect(session.hasPlugin("dev")).toBe(true);
    expect(session.hasPlugin("hq")).toBe(false);

    const beforeRetry = session.mutationCalls().length;
    const recovered = await client.providers.sync(request, testInvocation);
    expect(recovered.classification).toBe("Changed");
    expect(recovered.targets[0]?.operations).toEqual([
      { kind: "plugin-installed", selector: "hq@rawr-hq" },
      { kind: "plugin-enabled", selector: "hq@rawr-hq" },
    ]);
    expect(session.mutationCalls().slice(beforeRetry)).toEqual([
      "mutate:plugin-install:hq@rawr-hq",
      "mutate:plugin-enable:hq@rawr-hq",
    ]);

    const afterRecovery = session.mutationCalls().length;
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(session.mutationCalls()).toHaveLength(afterRecovery);
  });

  it("verifies unchanged selected members before retiring a dynamically discovered omission and aborts retirement if one drifts", async () => {
    const content = selectedContent(["cognition", "hq"], gitSource("agent-plugins-v2"));
    const target = { provider: "claude" as const, home: "/tmp/claude-dynamic-omission" };
    let mutated = false;
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["cognition", "hq"],
      cascadeRemovePluginsOnMarketplaceRemove: true,
      onMutation: () => {
        if (mutated) return;
        mutated = true;
        // Simulate a concurrent omission appearing right after marketplace re-point,
        // while an unchanged selected member (`cognition`) also drifts before retirement.
        session.setForeignPlugin("legacy", "rawr-hq", true, { enabled: true });
        session.setPluginFile(
          "cognition",
          "skills/cognition/references/obsolete.md",
          encoder.encode("drifted before retirement\n")
        );
      },
    });

    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const request = { ...channelRequest, targets: [target] as const };

    const result = await client.providers.sync(request, testInvocation);
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Failed");
    expect(result.targets[0]?.issues).toContainEqual(
      expect.objectContaining({
        code: "PluginFileMismatch",
        pluginId: "cognition",
      })
    );
    // Omitted plugin was NOT removed because pre-retirement verification caught the drift first.
    expect(session.hasPlugin("legacy")).toBe(true);
    expect(session.mutationCalls()).toEqual(["mutate:marketplace-add"]);

    const retry = await client.providers.sync(request, testInvocation);
    expect(retry.classification).toBe("Changed");
    expect(session.mutationCalls().slice(1)).toEqual([
      "mutate:plugin-remove:cognition@rawr-hq",
      "mutate:plugin-install:cognition@rawr-hq",
      "mutate:plugin-enable:cognition@rawr-hq",
      "mutate:plugin-remove:legacy@rawr-hq",
    ]);
    expect(session.hasPlugin("legacy")).toBe(false);
  });
});
