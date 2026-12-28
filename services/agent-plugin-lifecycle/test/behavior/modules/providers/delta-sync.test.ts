import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  channelRequest,
  claudeUpdateContent,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  selectedContentWithHostMcp,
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
    const v2 = claudeUpdateContent(THIRTEEN_PLUGINS, gitSource("agent-plugins-v2"), {
      "skills/hq/references/guide.md": "Updated HQ guide v2\n",
    });

    const matrix = [
      {
        provider: "claude" as const,
        home: "/tmp/claude-delta",
        foreignMarketplace: "foreign-marketplace",
        expectedGuard: "guard-marketplace-refresh" as const,
        expectedMutations: ["mutate:marketplace-add", "mutate:plugin-update:hq@rawr-hq"],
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
      if (session.provider === "claude") session.setRegistration("hq", "0.0.1");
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
    const content = claudeUpdateContent(["cognition", "hq"], gitSource("agent-plugins-v2"));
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

    if (claude.provider !== "claude") throw new Error("Expected Claude fixture");
    claude.setRegistration("hq", "0.0.1");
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
    expect(claude.mutationCalls()).toEqual(["mutate:plugin-update:hq@rawr-hq"]);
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
    const content = claudeUpdateContent(
      ["hq", "cognition"],
      gitSource("agent-plugins-v2"),
      {},
      true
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

    if (claude.provider !== "claude") throw new Error("Expected Claude fixture");
    claude.setRegistration("hq", "0.0.1");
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
    expect(claude.mutationCalls()).toEqual(["mutate:plugin-update:hq@rawr-hq"]);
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

  function claudeBatch() {
    const ids = ["cognition", "hq"];
    const content = selectedContentWithHostMcp(
      ids,
      {
        cognition: { claudePluginJson: { name: "cognition", version: "0.0.2" } },
        hq: { claudePluginJson: { name: "hq", version: "0.0.2" } },
      },
      gitSource("agent-plugins-v2")
    );
    const target = { provider: "claude", home: "/tmp/claude-batch" } as const;
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ids,
      staleFiles: ids,
    });
    if (session.provider !== "claude") throw new Error("Expected Claude fixture");
    for (const id of ids) session.setRegistration(id, "0.0.1");
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const request = { ...channelRequest, targets: [target] };
    const batch = ["cognition@rawr-hq", "hq@rawr-hq"];
    return { batch, client, request, session };
  }

  it.each([
    "Claude native inventory contains duplicate identities for hq@rawr-hq. Resolve ambiguous scopes before syncing.",
    "Claude update help probe failed.",
  ])(
    "reports a shared Claude refusal without blaming a plugin in preview or apply: %s",
    async (detail) => {
      const { batch, client, request, session } = claudeBatch();
      session.sharedInspectionFailure = detail;
      for (const flags of [{ dryRun: true }, {}] as const) {
        const result = await client.providers.sync({ ...request, ...flags }, testInvocation);
        expect(result.classification).toBe("Failed");
        const issues = [
          {
            code: "CapabilityMissing",
            detail: "Cannot inspect Claude updates for this target. " + detail,
          },
        ];
        expect(result.issues).toStrictEqual(issues);
        expect(result.targets[0]?.issues).toStrictEqual(issues);
        expect(session.mutationCalls()).toEqual([]);
      }
      expect(session.updateInspections).toEqual([batch, batch]);
    }
  );

  it("batches retained Claude updates and attributes a second refusal before any write", async () => {
    const { batch, client, request, session } = claudeBatch();
    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview.classification).toBe("Planned");
    expect(session.updateInspections).toEqual([batch]);
    expect(session.mutationCalls()).toEqual([]);

    session.updateFailure = "occupied";
    for (const flags of [{ dryRun: true }, {}] as const) {
      const result = await client.providers.sync({ ...request, ...flags }, testInvocation);
      expect(result.classification).toBe("Failed");
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "CapabilityMissing",
          pluginId: "hq",
          detail: expect.stringContaining("Cannot refresh hq@rawr-hq. Occupied cache"),
        })
      );
      expect(session.mutationCalls()).toEqual([]);
    }
    expect(session.updateInspections).toEqual([batch, batch, batch]);

    session.updateFailure = null;
    const applied = await client.providers.sync(request, testInvocation);
    expect(applied.classification).toBe("Changed");
    expect(session.updateInspections).toEqual([batch, batch, batch, batch, batch]);
    const mutations = [
      "mutate:marketplace-add",
      "mutate:plugin-update:cognition@rawr-hq",
      "mutate:plugin-update:hq@rawr-hq",
    ];
    expect(session.mutationCalls()).toEqual(mutations);
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(session.updateInspections).toHaveLength(5);
    expect(session.mutationCalls()).toEqual(mutations);
  });

  it.each(["same version", "unknown version", "wrong scope", "occupied", "unsupported"] as const)(
    "blocks the whole group before any write for %s",
    async (problem) => {
      const content = claudeUpdateContent(["hq"], gitSource("agent-plugins-v2"));
      const targets = [
        { provider: "codex", home: "/tmp/codex-first" },
        { provider: "claude", home: "/tmp/claude-second" },
      ] as const;
      const first = fakeNativeSession({ target: targets[0], content, marketplace: "exact" });
      const session = fakeNativeSession({
        target: targets[1],
        content,
        marketplace: "stale",
        installed: ["hq"],
        staleFiles: ["hq"],
        omitted: ["docs"],
      });
      if (session.provider !== "claude") throw new Error("Expected Claude fixture");
      session.setRegistration(
        "hq",
        problem === "same version" ? "0.0.2" : problem === "unknown version" ? null : "0.0.1",
        problem === "wrong scope" ? "project" : "user"
      );
      if (problem === "occupied") session.updateFailure = "occupied";
      if (problem === "unsupported") session.omitPluginUpdateCapability = true;
      const { client } = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([first, session])
      );
      for (const dryRun of [true, false]) {
        const result = await client.providers.sync(
          { ...channelRequest, targets, ...(dryRun ? { dryRun: true } : {}) },
          testInvocation
        );
        expect(result.classification).toBe("Failed");
        expect(result.targets).toHaveLength(2);
        expect(result.targets).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ target: targets[0], classification: "NotAttempted" }),
            expect.objectContaining({ target: targets[1], classification: "Failed" }),
          ])
        );
        expect(
          result.issues.some(
            (issue) => issue.detail.includes("hq@rawr-hq") && issue.code === "CapabilityMissing"
          )
        ).toBe(true);
        if (problem === "unsupported") {
          expect(result.issues).toContainEqual(
            expect.objectContaining({
              code: "CapabilityMissing",
              detail: expect.stringContaining("supporting user-scoped plugin update"),
            })
          );
        }
        expect(first.mutationCalls()).toEqual([]);
        expect(session.mutationCalls()).toEqual([]);
        expect(session.hasPlugin("docs")).toBe(true);
      }
    }
  );

  it("blocks grouped preview and apply when an interrupted refresh left the selected destination occupied", async () => {
    const content = claudeUpdateContent(["hq"], gitSource("agent-plugins-v2"));
    const targets = [
      { provider: "codex", home: "/tmp/codex-resume" },
      { provider: "claude", home: "/tmp/claude-resume" },
    ] as const;
    const codex = fakeNativeSession({ target: targets[0], content, marketplace: "exact" });
    const claude = fakeNativeSession({
      target: targets[1],
      content,
      marketplace: "stale",
      installed: ["hq"],
      staleFiles: ["hq"],
      omitted: ["docs"],
    });
    if (claude.provider !== "claude") throw new Error("Expected Claude fixture");
    claude.setRegistration("hq", "0.0.1");
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([codex, claude])
    );
    claude.updateFailure = "before";
    const partial = await client.providers.sync(
      { ...channelRequest, targets: [targets[1]] },
      testInvocation
    );
    expect(partial.classification).toBe("Partial");
    expect(partial.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
    ]);
    const prior = claude.mutationCalls();
    claude.updateFailure = "occupied";
    for (const dryRun of [true, false]) {
      const retry = await client.providers.sync(
        { ...channelRequest, targets, ...(dryRun ? { dryRun: true } : {}) },
        testInvocation
      );
      expect(retry.classification).toBe("Failed");
      expect(retry.issues).toContainEqual(
        expect.objectContaining({
          code: "CapabilityMissing",
          detail: expect.stringContaining("fresh patch"),
        })
      );
      expect(claude.mutationCalls()).toEqual(prior);
      expect(codex.mutationCalls()).toEqual([]);
      expect(claude.hasPlugin("docs")).toBe(true);
    }
  });

  it.each([
    { phase: "update confirmation", observation: 1 },
    { phase: "retirement", observation: 2 },
    { phase: "final verification", observation: 3 },
  ])("refuses a missing Claude pin at $phase", async ({ observation }) => {
    const content = claudeUpdateContent(["hq"], gitSource("agent-plugins-v2"));
    const target = { provider: "claude" as const, home: "/tmp/claude-pin" };
    let afterUpdate = 0;
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["hq"],
      staleFiles: ["hq"],
      omitted: observation === 3 ? [] : ["docs"],
      onInventory: () => {
        if (
          session.provider !== "claude" ||
          !session.mutationCalls().includes("mutate:plugin-update:hq@rawr-hq")
        )
          return;
        afterUpdate += 1;
        if (afterUpdate === observation) session.omitGitRevision();
      },
    });
    if (session.provider !== "claude") throw new Error("Expected Claude fixture");
    session.setRegistration("hq", "0.0.1");
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Failed");
    expect(result.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
      ...(observation === 1 ? [] : [{ kind: "plugin-updated", selector: "hq@rawr-hq" }]),
    ]);
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-add",
      "mutate:plugin-update:hq@rawr-hq",
    ]);
    if (observation !== 3) expect(session.hasPlugin("docs")).toBe(true);
    if (observation === 1) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "VerificationFailed",
          detail: expect.stringContaining("Git pin"),
        })
      );
    }
    if (observation === 3) {
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "NativeObservationFailed",
          detail: expect.stringContaining("Git revision"),
        })
      );
    }
  });

  it.each(["scope", "version"] as const)(
    "stops before a second omission when the first removal reveals Claude %s drift",
    async (drift) => {
      const content = claudeUpdateContent(["hq"], gitSource("agent-plugins-v2"));
      const target = { provider: "claude" as const, home: "/tmp/claude-retirement" };
      const session = fakeNativeSession({
        target,
        content,
        marketplace: "stale",
        installed: ["hq"],
        staleFiles: ["hq"],
        omitted: ["docs", "legacy"],
        onInventory: () => {
          if (
            session.provider !== "claude" ||
            !session.mutationCalls().includes("mutate:plugin-remove:docs@rawr-hq")
          )
            return;
          if (drift === "scope") session.setRegistration("hq", "0.0.2", "project");
          else session.setRegistration("hq", "0.0.1");
        },
      });
      if (session.provider !== "claude") throw new Error("Expected Claude fixture");
      session.setRegistration("hq", "0.0.1");
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const result = await client.providers.sync(
        { ...channelRequest, targets: [target] },
        testInvocation
      );
      expect(result.classification).toBe("Partial");
      expect(result.targets[0]?.operations).toEqual([
        { kind: "marketplace-added", identity: "rawr-hq" },
        { kind: "plugin-updated", selector: "hq@rawr-hq" },
        { kind: "plugin-removed", selector: "docs@rawr-hq" },
      ]);
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "VerificationFailed",
          detail: expect.stringContaining("hq@rawr-hq"),
        })
      );
      expect(session.mutationCalls()).toEqual([
        "mutate:marketplace-add",
        "mutate:plugin-update:hq@rawr-hq",
        "mutate:plugin-remove:docs@rawr-hq",
      ]);
      expect(session.hasPlugin("docs")).toBe(false);
      expect(session.hasPlugin("legacy")).toBe(true);
    }
  );

  it.each(["before", "unobserved", "stale"] as const)(
    "stops cleanup on %s update and reinspects on retry",
    async (failure) => {
      const content = claudeUpdateContent(["cognition", "hq"], gitSource("agent-plugins-v2"));
      const target = { provider: "claude" as const, home: "/tmp/claude-interrupted" };
      const session = fakeNativeSession({
        target,
        content,
        marketplace: "stale",
        installed: ["cognition", "hq"],
        staleFiles: ["hq"],
        omitted: ["docs"],
      });
      if (session.provider !== "claude") throw new Error("Expected Claude fixture");
      session.setRegistration("hq", "0.0.1");
      session.updateFailure = failure;
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const request = { ...channelRequest, targets: [target] };
      const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
      expect(preview.targets[0]).toMatchObject({
        plannedSteps: expect.arrayContaining([
          expect.objectContaining({
            action: "plugin-update",
            selector: "hq@rawr-hq",
            scope: "user",
            cacheCheck: expect.stringContaining("this marketplace refresh"),
          }),
          expect.objectContaining({
            kind: "retire-omitted",
            lastInstallWarning: expect.stringContaining("last Claude installation"),
          }),
        ]),
      });
      const failed = await client.providers.sync(request, testInvocation);
      expect(failed.targets[0]?.operations).toEqual([
        { kind: "marketplace-added", identity: "rawr-hq" },
        ...(failure === "stale" ? [{ kind: "plugin-updated", selector: "hq@rawr-hq" }] : []),
      ]);
      if (failure === "unobserved")
        expect(failed.targets[0]).toMatchObject({
          attempted: { operation: { kind: "plugin-updated", selector: "hq@rawr-hq" } },
        });
      expect(session.mutationCalls()).toEqual([
        "mutate:marketplace-add",
        "mutate:plugin-update:hq@rawr-hq",
      ]);
      expect(session.hasPlugin("hq")).toBe(true);
      expect(session.hasPlugin("docs")).toBe(true);
      session.updateFailure = null;
      const retry = await client.providers.sync(request, testInvocation);
      if (failure === "stale") {
        expect(retry.issues.some((issue) => issue.detail.includes("fresh"))).toBe(true);
        expect(session.mutationCalls()).toHaveLength(2);
        return;
      }
      expect(retry.classification).toBe("Changed");
      expect(session.mutationCalls().slice(2)).toEqual([
        ...(failure === "before" ? ["mutate:plugin-update:hq@rawr-hq"] : []),
        "mutate:plugin-remove:docs@rawr-hq",
      ]);
      const repeat = await client.providers.sync(request, testInvocation);
      expect(repeat.classification).toBe("Converged");
    }
  );

  it.each([false, true])(
    "warns before a new omission appears and verifies selected members before retirement (drift: %s)",
    async (drift) => {
      const content = claudeUpdateContent(["cognition", "hq"], gitSource("agent-plugins-v2"));
      const target = { provider: "claude" as const, home: "/tmp/claude-dynamic-omission" };
      let mutated = false;
      const session = fakeNativeSession({
        target,
        content,
        marketplace: "stale",
        installed: ["cognition", "hq"],
        onMutation: () => {
          if (mutated) return;
          mutated = true;
          session.setForeignPlugin("legacy", "rawr-hq", true, { enabled: true });
          if (drift && session.provider === "claude") {
            session.setRegistration("hq", "0.0.1");
            session.setPluginFile(
              "hq",
              "skills/hq/references/obsolete.md",
              encoder.encode("drifted before retirement\n")
            );
          }
        },
      });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const request = { ...channelRequest, targets: [target] as const };
      const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
      expect(preview.targets[0]).toMatchObject({
        plannedSteps: expect.arrayContaining([
          expect.objectContaining({
            kind: "retire-omitted",
            observedPluginSelectors: [],
            lastInstallWarning: expect.stringContaining("last Claude installation"),
          }),
        ]),
      });
      expect(session.mutationCalls()).toEqual([]);

      const result = await client.providers.sync(request, testInvocation);
      if (drift) {
        expect(result.classification).toBe("Partial");
        expect(result.targets[0]?.classification).toBe("Failed");
        expect(result.targets[0]?.issues).toContainEqual(
          expect.objectContaining({ code: "PluginFileMismatch", pluginId: "hq" })
        );
        expect(session.hasPlugin("legacy")).toBe(true);
        expect(session.mutationCalls()).toEqual(["mutate:marketplace-add"]);
        const retry = await client.providers.sync(request, testInvocation);
        expect(retry.classification).toBe("Changed");
      } else {
        expect(result.classification).toBe("Changed");
      }
      expect(session.mutationCalls()).toEqual([
        "mutate:marketplace-add",
        ...(drift ? ["mutate:plugin-update:hq@rawr-hq"] : []),
        "mutate:plugin-remove:legacy@rawr-hq",
      ]);
      expect(session.hasPlugin("legacy")).toBe(false);
    }
  );
});
