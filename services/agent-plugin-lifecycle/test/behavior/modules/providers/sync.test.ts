import { homedir, hostname } from "node:os";
import type {
  ContentWorkspaceFailure,
  ContentWorkspaceResource,
} from "@habitat-ai/resource-content-workspace";
import {
  MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES,
  type NativeLocalPluginList,
} from "@habitat-ai/resource-native-agent-provider";
import { observePluginRuntime } from "@habitat-ai/resource-native-agent-provider/plugin-runtime";
import { MAX_VERSIONED_CONTENT_ENTRIES } from "@habitat-ai/resource-versioned-content";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  CURRENT_MAIN_V3_CANONICAL_REF,
  CURRENT_MAIN_V3_RECORD_PATH,
  CURRENT_MAIN_V3_RELEASE_INPUT_PATH,
} from "../../../../src/service/model/dto/current-main-record";
import {
  canonicalSerializeCurrentMainRecord,
  decodeCurrentMainRecord,
} from "../../../../src/service/model/policy/current-main-record";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  selectedContentWithAliases,
  selectedContentWithClaudeHook,
  selectedContentWithHostMcp,
  selectedContentWithMcp,
  selectedContentWithMissingLinkedGuide,
  wrongRepositoryChannelRequest,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

describe("provider sync", () => {
  it("refuses an already canceled sync before selection or provider acquisition", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({ target: channelRequest.targets[0], content });
    const providers = new FakeNativeProviders([session]);
    const { client, resourceCalls } = createProviderLifecycleClient(content, providers);

    await expect(
      client.providers.sync(channelRequest, { ...testInvocation, signal: AbortSignal.abort() })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(resourceCalls).toEqual([]);
    expect(providers.acquisitionCalls).toEqual([]);
    expect(session.mutationCalls()).toEqual([]);
  });

  it.each([
    { abortAfter: undefined, outcome: "Changed", addCalls: 1 },
    { abortAfter: "mutate:marketplace-remove", outcome: "AbortError", addCalls: 0 },
    { abortAfter: "mutate:marketplace-add", outcome: "AbortError", addCalls: 1 },
  ])(
    "honors immediate cancellation during post-mutation inventory ($abortAfter)",
    async ({ abortAfter, outcome, addCalls }) => {
      const controller = new AbortController();
      const content = selectedContent();
      const target = { provider: "antigravity" as const, home: "/tmp/antigravity-sync-cancel" };
      const session = fakeNativeSession({
        target,
        content,
        marketplace: "stale",
        installed: ["cognition"],
        onInventory: () => {
          if (abortAfter !== undefined && session.mutationCalls().at(-1) === abortAfter) {
            controller.abort();
          }
        },
      });
      const add = vi.spyOn(session, "addMarketplace");
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const result = await client.providers
        .sync(
          { ...channelRequest, targets: [target] },
          { ...testInvocation, signal: controller.signal }
        )
        .then(
          (result) => result.classification,
          (error: Error) => error.name
        );
      const aborted = controller.signal.aborted;
      const observed = await Effect.runPromise(session.inventory());

      expect({
        result,
        aborted,
        addCalls: add.mock.calls.length,
        mutations: session.mutationCalls(),
        marketplaceCount: observed.marketplaces.length,
      }).toEqual({
        result: outcome,
        aborted: abortAfter !== undefined,
        addCalls,
        mutations:
          addCalls === 0
            ? ["mutate:marketplace-remove"]
            : ["mutate:marketplace-remove", "mutate:marketplace-add"],
        marketplaceCount: addCalls,
      });
    }
  );

  it.each([{ removedBeforeCancellation: false }, { removedBeforeCancellation: true }])(
    "uses fresh inventory to distinguish an interrupted removal ($removedBeforeCancellation)",
    async ({ removedBeforeCancellation }) => {
      const controller = new AbortController();
      const content = selectedContent();
      const target = { provider: "antigravity" as const, home: "/tmp/antigravity-sync-cancel" };
      const session = fakeNativeSession({
        target,
        content,
        marketplace: "stale",
        installed: ["cognition"],
      });
      const initial = await Effect.runPromise(session.inventory());
      if (session.provider !== "antigravity") throw new Error("Expected the Antigravity session");
      const remove = session.removeMarketplace.bind(session);
      const started = Promise.withResolvers<void>();
      const add = vi.spyOn(session, "addMarketplace");
      vi.spyOn(session, "removeMarketplace").mockImplementation((request) =>
        (removedBeforeCancellation ? remove(request).pipe(Effect.asVoid) : Effect.void).pipe(
          Effect.andThen(Effect.sync(started.resolve)),
          Effect.andThen(Effect.never)
        )
      );
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const outcome = client.providers.sync(
        { ...channelRequest, targets: [target] },
        { ...testInvocation, signal: controller.signal }
      );
      await started.promise;
      controller.abort();
      await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
      expect(add).not.toHaveBeenCalled();

      const observed = await Effect.runPromise(session.inventory());
      expect(observed.marketplaces).toEqual(removedBeforeCancellation ? [] : initial.marketplaces);
      expect(session.mutationCalls()).toEqual(
        removedBeforeCancellation ? ["mutate:marketplace-remove"] : []
      );
    }
  );

  it("previews and applies only the Claude ref rotation admitted by the selected release's prior record", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-marketplace-home" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["cognition"],
    });
    if (session.provider !== "claude") throw new Error("Expected the Claude session");
    const add = session.addMarketplace.bind(session);
    const inspected: unknown[] = [];
    const applied: unknown[] = [];
    Object.assign(session, {
      inspectMarketplaceAdd: (input: unknown) => {
        inspected.push(input);
        return Effect.succeed({
          kind: "RotatePinnedUserRef" as const,
          previousRevision: "agent-plugins-previous",
          policyVisibilityNote: "Claude checks remaining managed policy during native add.",
        });
      },
      addMarketplace: (source: Parameters<typeof add>[0], options: unknown) => {
        applied.push(options);
        return add(source);
      },
    });
    const previousSelectionReads: string[] = [];
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]), {
      transformContentWorkspace: (resource) => ({
        ...resource,
        readGitBlobAtPath: (input) =>
          resource.readGitBlobAtPath(input).pipe(
            Effect.map((observation) => {
              if (
                input.path !== CURRENT_MAIN_V3_RECORD_PATH ||
                !input.refName.startsWith("refs/tags/")
              ) {
                return observation;
              }
              previousSelectionReads.push(input.refName);
              const current = decodeCurrentMainRecord(observation.bytes);
              if (typeof current === "string") throw new Error("Invalid current-main fixture");
              return {
                ...observation,
                refCommit: input.commit,
                commit: input.commit,
                tree: input.tree,
                bytes: canonicalSerializeCurrentMainRecord({
                  ...current,
                  sourceRef: "refs/tags/agent-plugins-previous",
                  contentCommit: "3".repeat(40),
                  contentTree: "4".repeat(40),
                }),
              };
            })
          ),
      }),
    });
    const request = { ...channelRequest, targets: [target] };
    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview.classification).toBe("Planned");
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "MarketplaceDrift",
        detail: expect.stringContaining(
          "would rotate its user settings ref from agent-plugins-previous to agent-plugins-v1"
        ),
      })
    );
    expect(session.mutationCalls()).toEqual([]);
    const admission = { identity: "rawr-hq", authorizedPreviousRevision: "agent-plugins-previous" };
    expect(inspected).toEqual([{ ...admission, source: content.marketplace.source }]);
    expect(previousSelectionReads).toEqual(["refs/tags/agent-plugins-v1"]);
    const result = await client.providers.sync(request, testInvocation);
    expect(result.classification).toBe("Changed");
    expect(session.mutationCalls()).toEqual(["mutate:marketplace-add"]);
    expect(applied).toEqual([admission]);
    expect(inspected).toEqual(Array(3).fill({ ...admission, source: content.marketplace.source }));
    expect(previousSelectionReads).toEqual(Array(3).fill("refs/tags/agent-plugins-v1"));
  });

  it.each([true, false])(
    "blocks every target before writes on an unverified Claude declaration (dryRun %s)",
    async (dryRun) => {
      const content = selectedContent();
      const target = { provider: "claude" as const, home: "/tmp/claude-marketplace-home" };
      const claude = fakeNativeSession({ target, content, marketplace: "stale" });
      const codex = fakeNativeSession({
        target: channelRequest.targets[0],
        content,
        marketplace: "absent",
      });
      const inspected: unknown[] = [];
      Object.assign(claude, {
        inspectMarketplaceAdd: (input: unknown) => {
          inspected.push(input);
          return Effect.succeed({
            kind: "Blocked" as const,
            detail:
              "Claude marketplace rawr-hq has an unverified old ref. Review its user settings declaration before retrying.",
          });
        },
      });
      const { client } = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([codex, claude])
      );
      const result = await client.providers.sync(
        {
          ...channelRequest,
          targets: [channelRequest.targets[0], target],
          ...(dryRun ? { dryRun: true as const } : {}),
        },
        testInvocation
      );
      expect(result.classification).toBe("Blocked");
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "MarketplaceCollision",
          detail: expect.stringContaining("unverified old ref"),
        })
      );
      expect(inspected).toEqual([{ identity: "rawr-hq", source: content.marketplace.source }]);
      expect(claude.mutationCalls()).toEqual([]);
      expect(codex.mutationCalls()).toEqual([]);
    }
  );

  it.each([
    ["absent", "unobserved"],
    ["unrelated", "https://example.com/other.git (ref v1)"],
  ] as const)(
    "keeps the reported Claude registration distinct from an %s marketplace",
    async (marketplace, source) => {
      const content = selectedContent();
      const target = { provider: "claude" as const, home: "/tmp/claude-marketplace-home" };
      const session = fakeNativeSession({ target, content, marketplace, installed: ["cognition"] });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const result = await client.providers.sync(
        { ...channelRequest, targets: [target], dryRun: true },
        testInvocation
      );

      const facts = result.targets[0]!.facts;
      const registration = facts.find(
        ({ kind, subject }) => kind === "plugin-installed" && subject === "cognition@rawr-hq"
      );
      expect(registration?.detail).toContain(`Observed marketplace source: ${source}.`);
      expect(registration?.detail).not.toContain("from the selected marketplace");
      expect(facts.some(({ kind }) => kind === "marketplace-source")).toBe(false);
      expect(session.mutationCalls()).toEqual([]);
    }
  );

  it("keeps the registration omission count when a Claude marketplace blocker fills the report", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-marketplace-home" };
    const session = fakeNativeSession({ target, content, marketplace: "stale" });
    for (let index = 0; index < 254; index++) {
      session.setForeignPlugin("cognition", `external-${index}`, true, { enabled: false });
    }
    Object.assign(session, {
      inspectMarketplaceAdd: () =>
        Effect.succeed({
          kind: "Blocked" as const,
          detail: "Claude marketplace settings require review.",
        }),
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target], dryRun: true },
      testInvocation
    );

    expect(result.classification).toBe("Blocked");
    const preview = result.targets[0]!;
    expect(preview.issues).toHaveLength(256);
    expect(preview.issues[0]).toMatchObject({
      code: "MarketplaceCollision",
      detail: "Claude marketplace settings require review.",
    });
    expect(preview.facts.filter(({ kind }) => kind === "plugin-installed")).toHaveLength(32);
    // 222 registrations and two issues displaced by the summary and the blocker.
    const omitted = { code: "ProviderObservationsOmitted", omittedCount: 224 };
    expect(preview.issues.at(-1)).toMatchObject(omitted);
    expect(result.issues.at(-1)).toMatchObject(omitted);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("retains Claude registration evidence when marketplace inspection fails during preview", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-marketplace-home" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["cognition"],
    });
    Object.assign(session, {
      inspectMarketplaceAdd: () =>
        Effect.succeed({
          kind: "RotatePinnedUserRef" as const,
          previousRevision: "unverified-revision",
        }),
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target], dryRun: true },
      testInvocation
    );

    expect(result.classification).toBe("Failed");
    expect(result.targets[0]).toMatchObject({
      target,
      classification: "Failed",
      operations: [],
      plannedSteps: [],
      facts: [
        {
          kind: "plugin-installed",
          subject: "cognition@rawr-hq",
          detail: expect.stringContaining(
            "Claude registration. Scope: unobserved. Installed: yes."
          ),
        },
      ],
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it("reports an unsupported Antigravity hook before mutating any target", async () => {
    const content = selectedContentWithClaudeHook("Bash");
    const antigravity = { provider: "antigravity" as const, home: "/private/tmp/antigravity-home" };
    const targets = [channelRequest.targets[0], antigravity] as const;
    const sessions = targets.map((target) =>
      fakeNativeSession({ target, content, marketplace: "absent", installed: [] })
    );
    const { client, remoteObservationCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders(sessions)
    );

    const result = await client.providers.sync({ ...channelRequest, targets }, testInvocation);

    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "DesiredContentInvalid",
        detail: expect.stringContaining("Claude hook in hooks/hooks.json"),
        pluginId: "cognition",
      })
    );
    expect(result.classification).toBe("Failed");
    expect(result.targets.map((target) => target.operations)).toEqual([[], []]);
    expect(remoteObservationCalls).toEqual([]);
    for (const session of sessions) expect(session.mutationCalls()).toEqual([]);
  });

  it("reports a missing Antigravity skill guide before mutating a drifted target", async () => {
    const content = selectedContentWithMissingLinkedGuide();
    const antigravity = { provider: "antigravity" as const, home: "/private/tmp/antigravity-home" };
    const codex = channelRequest.targets[0];
    const sessions = [
      fakeNativeSession({ target: antigravity, content, marketplace: "exact" }),
      fakeNativeSession({
        target: codex,
        content,
        marketplace: "stale",
        installed: ["cognition"],
      }),
    ];
    const nativeProviders = new FakeNativeProviders(sessions);
    const { client, remoteObservationCalls } = createProviderLifecycleClient(
      content,
      nativeProviders
    );
    const result = await client.providers.sync(
      { ...channelRequest, targets: [antigravity, codex] },
      testInvocation
    );

    expect(result.classification).toBe("Failed");
    expect(result.targets).toEqual([
      expect.objectContaining({
        target: antigravity,
        classification: "Failed",
        operations: [],
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: "DesiredContentInvalid",
            pluginId: "cognition",
            detail: expect.stringContaining("skills/cognition/SKILL.md: CONNECTORS.md is absent"),
          }),
        ]),
      }),
      expect.objectContaining({
        target: codex,
        classification: "NotAttempted",
        operations: [],
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "MarketplaceDrift" }),
          expect.objectContaining({ code: "NotAttempted" }),
        ]),
      }),
    ]);
    expect(remoteObservationCalls).toEqual([]);
    for (const session of sessions) {
      expect(session.calls).toContain("inventory");
      expect(session.mutationCalls()).toEqual([]);
    }
  });

  it("refuses a wrong current-main repository before resolving selected content or observing native state", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const nativeProviders = new FakeNativeProviders([session]);
    const { client, resourceCalls } = createProviderLifecycleClient(content, nativeProviders);

    const result = await client.providers.sync(wrongRepositoryChannelRequest, testInvocation);

    expect(result.classification).toBe("Blocked");
    expect(resourceCalls).toEqual(["inspect:refs/heads/main"]);
    expect(nativeProviders.acquisitionCalls).toEqual([]);
    expect(session.calls).toEqual([]);
  });

  it("completes two exact current-main selections before the first native mutation", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const { client, remoteObservationCalls, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session])
    );
    if (session.provider !== "codex") throw new Error("Expected a Codex session fixture");
    const originalAddMarketplace = session.addMarketplace.bind(session);
    let selectionsAtFirstMutation = -1;
    let channelSelectionsAtFirstMutation = -1;
    let resourceCallsAtFirstMutation = -1;
    let remoteObservationsAtFirstMutation = -1;
    session.addMarketplace = (source) =>
      Effect.suspend(() => {
        selectionsAtFirstMutation = countCompleteCurrentMainSelections(resourceCalls);
        channelSelectionsAtFirstMutation = countCompleteChannelSelections(resourceCalls);
        resourceCallsAtFirstMutation = resourceCalls.length;
        remoteObservationsAtFirstMutation = remoteObservationCalls.length;
        return originalAddMarketplace(source);
      });

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(selectionsAtFirstMutation).toBe(2);
    expect(channelSelectionsAtFirstMutation).toBe(2);
    expect(resourceCallsAtFirstMutation).toBe(COMPLETE_CHANNEL_SELECTION_CALLS.length * 2);
    expect(remoteObservationsAtFirstMutation).toBe(1);
    expect(countCompleteCurrentMainSelections(resourceCalls)).toBe(2);
    expect(countCompleteChannelSelections(resourceCalls)).toBe(2);
    expect(remoteObservationCalls).toEqual([
      {
        repositoryIdentity: "https://github.com/rawr-ai/rawr-hq.git",
        refName: "refs/tags/agent-plugins-v1",
        sourcePath: "",
        maxEntries: MAX_VERSIONED_CONTENT_ENTRIES,
      },
    ]);
    expect(session.marketplaceAddSources()).toEqual([
      expect.objectContaining({ kind: "git", revision: "agent-plugins-v1" }),
    ]);
  });

  it("acquires once per target when the initial native preflight is converged", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    const nativeProviders = new FakeNativeProviders([session]);
    const { client } = createProviderLifecycleClient(content, nativeProviders);

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Converged");
    expect(nativeProviders.acquisitionCalls).toEqual(["codex:/tmp/codex-home"]);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("previews conditional replacement and owned retirement through the same guarded sync plan", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["docs"],
    });
    session.setForeignPlugin("docs", "independent", true);
    const nativeProviders = new FakeNativeProviders([session]);
    const { client, remoteObservationCalls, resourceCalls } = createProviderLifecycleClient(
      content,
      nativeProviders
    );

    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );

    expect(preview).toMatchObject({
      operation: "sync",
      dryRun: true,
      classification: "Planned",
      managedOperationCount: 5,
      selection: { sourceCommit: content.sourceCommit, sourceTree: content.sourceTree },
      targets: [
        {
          classification: "Planned",
          codexSkillDiscovery: { status: "Unavailable", reason: "ObservationMissing" },
          operations: [],
          plannedSteps: [
            { kind: "guard-marketplace-removal", identity: "rawr-hq" },
            {
              kind: "command",
              action: "marketplace-remove",
              identity: "rawr-hq",
              condition: "Always",
            },
            {
              kind: "command",
              action: "marketplace-add",
              identity: "rawr-hq",
              condition: "Always",
            },
            {
              kind: "command",
              action: "plugin-remove",
              selector: "cognition@rawr-hq",
              condition: "IfInstalled",
            },
            {
              kind: "command",
              action: "plugin-install",
              selector: "cognition@rawr-hq",
              condition: "IfMissing",
            },
            { kind: "verify-member", selector: "cognition@rawr-hq" },
            {
              kind: "retire-omitted",
              identity: "rawr-hq",
              observedPluginSelectors: ["docs@rawr-hq"],
              observedMcpNames: [],
            },
          ],
        },
      ],
    });
    expect(session.mutationCalls()).toEqual([]);
    expect(nativeProviders.acquisitionCalls).toHaveLength(1);
    expect(session.calls.filter((call) => call === "probe")).toHaveLength(1);
    expect(session.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(session.inventoryOptionsCalls).toEqual([
      expect.objectContaining({
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
        observePluginConfigForMarketplace: "rawr-hq",
      }),
    ]);
    expect(countCompleteCurrentMainSelections(resourceCalls)).toBe(2);
    expect(remoteObservationCalls).toEqual([
      expect.objectContaining({ refName: "refs/tags/agent-plugins-v1", sourcePath: "" }),
    ]);

    const applied = await client.providers.sync(channelRequest, testInvocation);
    expect(applied.selection).toEqual(preview.selection);
    expect(applied.classification).toBe("Changed");
    expect(applied.targets[0]?.operations).toEqual([
      { kind: "marketplace-removed", identity: "rawr-hq" },
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-removed", selector: "cognition@rawr-hq" },
      { kind: "plugin-installed", selector: "cognition@rawr-hq" },
      { kind: "plugin-removed", selector: "docs@rawr-hq" },
    ]);
    const inventory = await Effect.runPromise(session.inventory());
    expect(inventory.plugins).toContainEqual(
      expect.objectContaining({ selector: "docs@independent", installed: true })
    );
    const repeat = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);
    expect(repeat).toMatchObject({
      dryRun: true,
      classification: "Incomplete",
      managedOperationCount: 0,
      targets: [
        {
          classification: "Converged",
          plannedSteps: [],
          operations: [],
          codexSkillDiscovery: { status: "Unavailable", reason: "ObservationMissing" },
        },
      ],
    });
  });

  it("refuses Codex preview without a qualified inventory guard and still admits normal apply", async () => {
    const target = channelRequest.targets[0];
    const content = selectedContent();
    const session = fakeNativeSession({ target, content, installed: ["cognition"] });
    const providers = new FakeNativeProviders([session]);
    const { acquire, listLocalPlugins, readSkillDiscoveryScope } = providers.codex;
    const { client } = createProviderLifecycleClient(content, {
      ...providers,
      codex: { acquire, listLocalPlugins, readSkillDiscoveryScope },
    });

    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );
    expect(preview).toMatchObject({
      classification: "Failed",
      managedOperationCount: 0,
      targets: [
        {
          target,
          classification: "Failed",
          operations: [],
          plannedSteps: [],
          issues: [
            {
              code: "TargetUnavailable",
              detail: "OS-enforced read-only Codex inventory is unavailable for this provider.",
            },
          ],
        },
      ],
    });
    expect(preview.targets[0]).not.toHaveProperty("readOnlyCodexInventory");
    expect(providers.acquisitionCalls).toEqual([]);
    expect(session.mutationCalls()).toEqual([]);

    const applied = await client.providers.sync(channelRequest, testInvocation);
    expect(applied.classification).toBe("Converged");
    expect(providers.acquisitionCalls).toHaveLength(1);
  });

  it("requires exact native identity and fresh scoped discovery before claiming no overlap", async () => {
    const target = channelRequest.targets[0];
    const content = selectedContent();
    const session = fakeNativeSession({ target, content, installed: ["cognition"] });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const name = "cognition:cognition";
    const cwd = "/fixture/working-directory";
    const managed = {
      name,
      path: `${target.home}/plugins/cache/rawr-hq/cognition/skills/cognition/SKILL.md`,
      scope: "user",
      enabled: true,
      pluginId: "cognition@rawr-hq",
    } as const;
    const loose = {
      name,
      path: "/fixture/working-directory/.agents/skills/cognition/SKILL.md",
      scope: "repo",
      enabled: true,
    } as const;
    const evidence = {
      source: "codex.skills/list",
      host: hostname(),
      userHome: homedir(),
      codexHome: target.home,
      cwd,
      forceReload: true,
      codexVersion: "0.174.0",
      observedAtMs: Date.now(),
    } as const;

    async function preview(
      skills: readonly {
        name: string;
        path: string;
        scope: "user" | "repo";
        enabled: boolean;
        pluginId?: string | null;
      }[],
      attribution: Omit<typeof evidence, "observedAtMs"> & { observedAtMs: number } = evidence,
      errors: readonly unknown[] = []
    ) {
      return client.providers.sync(
        {
          ...channelRequest,
          dryRun: true,
          codexSkillObservation: { ...attribution, result: { data: [{ cwd, skills, errors }] } },
        },
        testInvocation
      );
    }

    const foreign = {
      ...managed,
      name: "vendor:skill",
      pluginId: "vendor@other",
      path: `${target.home}/plugins/cache/other/vendor/skills/skill/SKILL.md`,
    };
    session.setForeignPlugin("vendor", "other", true, { enabled: true });
    const independent = { ...loose, name: foreign.name, pluginId: null };
    expect(await preview([managed, foreign, independent])).toMatchObject({
      classification: "Overlap",
      managedOperationCount: 0,
      targets: [
        {
          plannedSteps: [],
          codexSkillDiscovery: {
            status: "Overlap",
            overlaps: [{ qualifiedName: foreign.name, managed: [foreign], loose: [independent] }],
          },
        },
      ],
    });
    expect(await preview([managed])).toMatchObject({
      targets: [{ codexSkillDiscovery: { status: "NoOverlap", pluginEntries: [managed] } }],
    });
    const unidentified = { ...loose, name: foreign.name, path: foreign.path, scope: foreign.scope };
    const nullId = { ...unidentified, pluginId: null };
    const absentPlugin = { ...foreign, pluginId: "vendor@absent" };
    const possibleLoose = { ...loose, name: foreign.name };
    for (const [first, second, unresolved] of [
      [unidentified, possibleLoose, [unidentified, possibleLoose]],
      [possibleLoose, unidentified, [possibleLoose, unidentified]],
      [nullId, possibleLoose, [nullId, possibleLoose]],
      [absentPlugin, possibleLoose, [absentPlugin, possibleLoose]],
      [foreign, possibleLoose, [possibleLoose]],
      [unidentified, independent, [unidentified]],
      [nullId, independent, [nullId]],
      [absentPlugin, independent, [absentPlugin]],
    ] as const) {
      const result = await preview([managed, first, second]);
      expect(result).toMatchObject({
        classification: "Incomplete",
        managedOperationCount: 0,
        targets: [
          {
            plannedSteps: [],
            codexSkillDiscovery: {
              status: "Insufficient",
              reason: "EntryIdentityUnobserved",
              unattributedEntries: unresolved,
              overlaps: [],
            },
          },
        ],
      });
    }
    for (const entry of [possibleLoose, independent]) {
      const unrelated = { ...entry, name: "other:skill" };
      expect(await preview([managed, unidentified, unrelated])).toMatchObject({
        classification: "Converged",
        targets: [{ codexSkillDiscovery: { status: "NoOverlap" } }],
      });
    }
    const secondPlugin = { ...possibleLoose, pluginId: managed.pluginId };
    expect(await preview([managed, foreign, secondPlugin])).toMatchObject({
      classification: "Converged",
      targets: [{ codexSkillDiscovery: { status: "NoOverlap", overlaps: [] } }],
    });
    const affected = "/fixture/broken/SKILL.md";
    const contradictory = await preview(
      [managed, { ...loose, path: managed.path, pluginId: null }],
      evidence,
      [{ path: affected, message: "private error" }, { path: "private payload" }]
    );
    expect(contradictory).toMatchObject({
      classification: "Incomplete",
      targets: [
        {
          codexSkillDiscovery: {
            status: "Insufficient",
            contradictoryPaths: [managed.path],
            errorPaths: [affected],
            overlaps: [],
          },
        },
      ],
    });
    expect(JSON.stringify(contradictory)).not.toMatch(/private (error|payload)/);
    expect(
      await preview([managed, { ...loose, name: "other:cognition", pluginId: null }])
    ).toMatchObject({
      classification: "Converged",
      targets: [{ codexSkillDiscovery: { status: "NoOverlap", overlaps: [] } }],
    });
    expect(await preview([managed, loose])).toMatchObject({
      classification: "Incomplete",
      targets: [
        {
          codexSkillDiscovery: {
            status: "Insufficient",
            reason: "EntryIdentityUnobserved",
            unattributedEntries: [loose],
            overlaps: [],
          },
        },
      ],
    });
    expect(await preview([{ ...loose, pluginId: null }])).toMatchObject({
      classification: "Incomplete",
      targets: [
        {
          codexSkillDiscovery: {
            status: "Insufficient",
            reason: "ManagedInstallationUnverified",
            unobservedInstallations: ["cognition@rawr-hq"],
          },
        },
      ],
    });
    expect(
      await preview([managed], {
        ...evidence,
        observedAtMs: evidence.observedAtMs - 301_000,
      })
    ).toMatchObject({
      classification: "Incomplete",
      targets: [{ codexSkillDiscovery: { status: "Insufficient", reason: "ObservationExpired" } }],
    });
    expect(
      await preview([managed, { ...loose, pluginId: null }], evidence, [{ message: "failed" }])
    ).toMatchObject({
      classification: "Overlap",
      targets: [
        {
          codexSkillDiscovery: {
            status: "Insufficient",
            reason: "NativeDiscoveryIncomplete",
            overlaps: [{ qualifiedName: name }],
          },
        },
      ],
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it("returns no plan when preview detects an exact remote tree change", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const { client, remoteObservationCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session]),
      { remoteTree: "9".repeat(40) }
    );
    const result = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);

    expect(result).toMatchObject({
      dryRun: true,
      classification: "Blocked",
      targets: [{ classification: "Blocked", plannedSteps: [], operations: [] }],
      issues: [expect.objectContaining({ code: "SourceChanged" })],
    });
    expect(remoteObservationCalls).toHaveLength(1);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("withholds every preview plan when a flat Antigravity install identity is occupied", async () => {
    const content = selectedContent();
    const antigravity = { provider: "antigravity" as const, home: "/private/tmp/antigravity-home" };
    const targets = [channelRequest.targets[0], antigravity] as const;
    const codex = fakeNativeSession({ target: targets[0], content, marketplace: "absent" });
    const agy = fakeNativeSession({ target: antigravity, content, marketplace: "absent" });
    codex.setForeignPlugin("cognition", "independent", true);
    agy.setForeignPlugin("Cognition", "antigravity-marketplace", true);
    const { client, remoteObservationCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([codex, agy])
    );

    const preview = await client.providers.sync(
      { ...channelRequest, targets, dryRun: true },
      testInvocation
    );

    expect(preview).toMatchObject({
      dryRun: true,
      classification: "Blocked",
      targets: [
        {
          target: antigravity,
          classification: "Blocked",
          operations: [],
          plannedSteps: [],
          issues: expect.arrayContaining([expect.objectContaining({ code: "PluginCollision" })]),
        },
        {
          target: targets[0],
          classification: "Blocked",
          operations: [],
          plannedSteps: [],
          issues: expect.arrayContaining([expect.objectContaining({ code: "NotAttempted" })]),
        },
      ],
    });
    expect(remoteObservationCalls).toEqual([]);
    expect(codex.mutationCalls()).toEqual([]);
    expect(agy.mutationCalls()).toEqual([]);
  });

  it("preflights every target again and mutates only through the retained final session", async () => {
    const content = selectedContent();
    const targets = [
      channelRequest.targets[0],
      { provider: "claude" as const, home: "/tmp/claude-home" },
    ] as const;
    const initialCodex = fakeNativeSession({
      target: targets[0],
      content,
      marketplace: "absent",
    });
    const initialClaude = fakeNativeSession({
      target: targets[1],
      content,
      marketplace: "absent",
    });
    let acquisitionsAtFirstMutation: readonly string[] = [];
    let finalCodexCallsAtFirstMutation: readonly string[] = [];
    const finalClaude = fakeNativeSession({
      target: targets[1],
      content,
      marketplace: "absent",
      onMutation: () => {
        if (acquisitionsAtFirstMutation.length > 0) return;
        acquisitionsAtFirstMutation = [...nativeProviders.acquisitionCalls];
        finalCodexCallsAtFirstMutation = [...finalCodex.calls];
      },
    });
    const finalCodex = fakeNativeSession({
      target: targets[0],
      content,
      marketplace: "absent",
    });
    const nativeProviders = new FakeNativeProviders([
      initialCodex,
      finalCodex,
      initialClaude,
      finalClaude,
    ]);
    const { client } = createProviderLifecycleClient(content, nativeProviders);

    const result = await client.providers.sync({ ...channelRequest, targets }, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(acquisitionsAtFirstMutation).toEqual([
      "claude:/tmp/claude-home",
      "codex:/tmp/codex-home",
      "claude:/tmp/claude-home",
      "codex:/tmp/codex-home",
    ]);
    expect(finalCodexCallsAtFirstMutation).toEqual(expect.arrayContaining(["probe", "inventory"]));
    expect(initialClaude.mutationCalls()).toEqual([]);
    expect(initialCodex.mutationCalls()).toEqual([]);
    expect(finalClaude.mutationCalls()).not.toEqual([]);
    expect(finalCodex.mutationCalls()).not.toEqual([]);
  });

  it("refreshes an exact Codex marketplace with an unobservable revision before installing a missing selected member", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "exact",
    });
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session])
    );

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations.map((operation) => operation.kind)).toEqual([
      "marketplace-removed",
      "marketplace-added",
      "plugin-installed",
    ]);
    expect(session.hasPlugin("cognition")).toBe(true);

    const mutationCount = session.mutationCalls().length;
    const selectionCount = countCompleteChannelSelections(resourceCalls);
    const repeat = await client.providers.sync(channelRequest, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(countCompleteChannelSelections(resourceCalls)).toBe(selectionCount + 1);
    expect(session.mutationCalls()).toHaveLength(mutationCount);
  });

  it("detects and repairs drift in a selected reference file, then repeats without mutation", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "exact",
      installed: ["cognition"],
    });
    session.setPluginFile(
      "cognition",
      "skills/cognition/references/guide.md",
      new TextEncoder().encode("stale reference\n")
    );
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations.map((operation) => operation.kind)).toEqual([
      "marketplace-removed",
      "marketplace-added",
      "plugin-removed",
      "plugin-installed",
    ]);
    expect(
      result.targets[0]?.facts.some(
        (fact) =>
          fact.kind === "plugin-file" &&
          fact.subject === "cognition@rawr-hq/skills/cognition/references/guide.md"
      )
    ).toBe(true);

    const mutationCount = session.mutationCalls().length;
    const repeat = await client.providers.sync(channelRequest, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(session.mutationCalls()).toHaveLength(mutationCount);
  });

  it("treats an oversized selected file as repairable drift", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "exact",
      installed: ["cognition"],
    });
    session.setPluginFile(
      "cognition",
      "skills/cognition/references/guide.md",
      new TextEncoder().encode("x".repeat(1_024))
    );
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations.map((operation) => operation.kind)).toEqual([
      "marketplace-removed",
      "marketplace-added",
      "plugin-removed",
      "plugin-installed",
    ]);
    const mutationCount = session.mutationCalls().length;
    const repeat = await client.providers.sync(channelRequest, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(session.mutationCalls()).toHaveLength(mutationCount);
  });

  it("enables a Claude plugin with unknown enablement and repeats without mutation", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-home" };
    const session = fakeNativeSession({ target, content, installed: ["cognition"] });
    session.setPluginEnabled("cognition", null);
    const request = { ...channelRequest, targets: [target] as const };
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(request, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations).toEqual([
      { kind: "plugin-enabled", selector: "cognition@rawr-hq" },
    ]);
    const mutationCount = session.mutationCalls().length;
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(session.mutationCalls()).toHaveLength(mutationCount);
  });

  it("retires an alias-shaped managed residue omitted from the canonical member set", async () => {
    const content = selectedContentWithAliases(["cognition"], { cognition: ["cog"] });
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      omitted: ["cog"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations).toContainEqual({
      kind: "plugin-removed",
      selector: "cog@rawr-hq",
    });
    expect(session.hasPluginObservation("cog")).toBe(false);
  });

  it("removes omitted native selector residue even when it is no longer installed", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-home" };
    const request = { ...channelRequest, targets: [target] };
    const session = fakeNativeSession({
      target,
      content,
      installed: ["cognition"],
      omitted: ["docs"],
    });
    session.setPluginInstalled("docs", false);
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(request, testInvocation);

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations).toContainEqual({
      kind: "plugin-removed",
      selector: "docs@rawr-hq",
    });
    expect(session.hasPluginObservation("docs")).toBe(false);
    const mutationCount = session.mutationCalls().length;
    const repeat = await client.providers.sync(request, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(session.mutationCalls()).toHaveLength(mutationCount);
  });

  it("retires the exact formerly installed Codex selector after refresh hides it and preserves a same-name foreign plugin", async () => {
    const content = selectedContent();
    const selector = "docs@rawr-hq";
    const foreignSelector = "docs@other";
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["docs"],
      codexConfiguredPluginSelectors: [selector, foreignSelector],
      hideCodexPluginOnMarketplaceAdd: selector,
    });
    session.setForeignPlugin("docs", "other", true);
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const first = await client.providers.sync(channelRequest, testInvocation);
    expect(first.classification).toBe("Changed");
    const identity = content.marketplace.identity;
    expect(
      first.targets[0]?.operations.filter(
        (operation) =>
          ("identity" in operation && operation.identity === identity) ||
          (operation.kind === "plugin-removed" && operation.selector === selector)
      )
    ).toEqual([
      { kind: "marketplace-removed", identity },
      { kind: "marketplace-added", identity },
      { kind: "plugin-removed", selector },
    ]);
    expect(session.mutationCalls().filter((call) => call.includes("docs@"))).toEqual([
      `mutate:plugin-remove:${selector}`,
    ]);
    const selectedScope = await Effect.runPromise(
      session.inventory({ observePluginConfigForMarketplace: "rawr-hq" })
    );
    const foreignScope = await Effect.runPromise(
      session.inventory({ observePluginConfigForMarketplace: "other" })
    );
    expect(selectedScope.pluginConfig?.selectors).toEqual([]);
    expect(selectedScope.plugins).not.toContainEqual(expect.objectContaining({ selector }));
    expect(foreignScope.pluginConfig?.selectors).toEqual([foreignSelector]);
    expect(foreignScope.plugins).toContainEqual(
      expect.objectContaining({ selector: foreignSelector, installed: true })
    );

    const repeat = await client.providers.sync(channelRequest, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(repeat.targets[0]?.operations).toEqual([]);
  });

  it.each([true, false])(
    "checks a previously installed omission that vanishes before removal without refresh (configured %s)",
    async (configured) => {
      const content = selectedContent();
      const selector = "docs@rawr-hq";
      const session = fakeNativeSession({
        target: channelRequest.targets[0],
        content,
        installed: ["cognition"],
        omitted: ["docs"],
        codexConfiguredPluginSelectors: [selector],
        onInventory: () => {
          if (session.fileReadRequests.length < 3) return;
          session.hidePluginFromCatalog(selector);
          session.setCodexPluginConfigured(selector, configured);
        },
      });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const result = await client.providers.sync(channelRequest, testInvocation);

      expect(result.classification).toBe(configured ? "Failed" : "Converged");
      expect(result.targets[0]?.operations).toEqual([]);
      expect(session.mutationCalls()).toEqual([]);
      if (configured) {
        expect(result.issues).toContainEqual(
          expect.objectContaining({
            code: "PluginCollision",
            detail: expect.stringContaining(selector),
          })
        );
        const retry = await client.providers.sync(channelRequest, testInvocation);
        expect(retry.classification).toBe("Blocked");
        expect(session.mutationCalls()).toEqual([]);
      }
    }
  );

  it.each([
    "hidden after refresh",
    "configured only after refresh",
    "configuration lost after refresh",
    "marketplace addition unconfirmed",
  ])(
    "rejects an omitted selector when the current Codex refresh did not preserve its witness (%s)",
    async (change) => {
      const content = selectedContent();
      const selector = "docs@rawr-hq";
      const lateConfig = change === "configured only after refresh";
      const lateCatalogLoss = change === "hidden after refresh";
      const unconfirmedAddition = change === "marketplace addition unconfirmed";
      const session = fakeNativeSession({
        target: channelRequest.targets[0],
        content,
        installed: ["cognition"],
        staleFiles: ["cognition"],
        omitted: ["docs"],
        codexConfiguredPluginSelectors: lateConfig ? [] : [selector],
        ...(lateCatalogLoss ? {} : { hideCodexPluginOnMarketplaceAdd: selector }),
        onInventory: () => {
          const mutations = session.mutationCalls();
          if (unconfirmedAddition && mutations.includes("mutate:marketplace-add")) {
            session.setMarketplace("exact");
            session.hidePluginFromCatalog(selector);
          }
          if (lateConfig && mutations.includes("mutate:marketplace-add")) {
            session.setCodexPluginConfigured(selector, true);
          }
          const removedSelected = mutations.includes("mutate:plugin-remove:cognition@rawr-hq");
          const installedSelected = mutations.includes("mutate:plugin-install:cognition@rawr-hq");
          if (lateCatalogLoss && installedSelected) session.hidePluginFromCatalog(selector);
          if (change === "configuration lost after refresh" && removedSelected) {
            session.setCodexPluginConfigured(selector, installedSelected);
          }
        },
      });
      if (unconfirmedAddition) session.marketplaceAddFailure = "before";
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const result = await client.providers.sync(channelRequest, testInvocation);

      expect(result.classification).toBe("Partial");
      expect(result.issues).toContainEqual(
        expect.objectContaining({
          code: "PluginCollision",
          detail: expect.stringContaining(selector),
        })
      );
      expect(session.mutationCalls()).toEqual([
        "mutate:marketplace-remove",
        "mutate:marketplace-add",
        "mutate:plugin-remove:cognition@rawr-hq",
        "mutate:plugin-install:cognition@rawr-hq",
      ]);
      expect(result.targets[0]?.operations).not.toContainEqual({
        kind: "plugin-removed",
        selector,
      });
    }
  );

  it("reobserves the first Codex omission after work on another target", async () => {
    const content = selectedContent();
    const targets = [
      { provider: "codex" as const, home: "/tmp/codex-first" },
      { provider: "codex" as const, home: "/tmp/codex-second" },
    ] as const;
    const second = fakeNativeSession({
      target: targets[1],
      content,
      installed: ["cognition"],
      omitted: ["witness"],
      codexConfiguredPluginSelectors: ["witness@rawr-hq"],
    });
    const first = fakeNativeSession({
      target: targets[0],
      content,
      installed: ["cognition"],
      omitted: ["docs"],
      codexConfiguredPluginSelectors: ["docs@rawr-hq"],
      onMutation: () => second.setMarketplace("unrelated"),
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([first, second])
    );

    const result = await client.providers.sync({ ...channelRequest, targets }, testInvocation);

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.operations).toEqual([
      { kind: "plugin-removed", selector: "docs@rawr-hq" },
    ]);
    expect(result.targets[1]).toMatchObject({
      classification: "Failed",
      operations: [],
      issues: [expect.objectContaining({ code: "MarketplaceCollision" })],
    });
    expect(second.mutationCalls()).toEqual([]);
    expect(second.hasPlugin("witness")).toBe(true);
  });

  it.each(["failed read", "invalid inventory", "missing selected scope"])(
    "refuses the first Codex omission when the fresh observation after file verification has %s",
    async (fault) => {
      const content = selectedContent();
      const session = fakeNativeSession({
        target: channelRequest.targets[0],
        content,
        installed: ["cognition"],
        omitted: ["docs"],
        codexConfiguredPluginSelectors: ["docs@rawr-hq"],
        onInventory: () => {
          // The selected plugin is read during each preflight and again during mutation.
          if (session.fileReadRequests.length < 3) return;
          if (fault === "failed read") session.inventoryFailureCount = 1;
          if (fault === "invalid inventory") session.malformedInventory = true;
          if (fault === "missing selected scope")
            session.codexPluginConfigObservationMissing = true;
        },
      });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const result = await client.providers.sync(channelRequest, testInvocation);

      expect(result.classification).toBe("Failed");
      expect(result.targets[0]).toMatchObject({
        classification: "Failed",
        operations: [],
        issues: [expect.objectContaining({ code: "NativeObservationFailed" })],
      });
      expect(session.mutationCalls()).toEqual([]);
      expect(session.hasPlugin("docs")).toBe(true);
    }
  );

  it("reobserves each Codex omission after a successful postcondition for the prior removal", async () => {
    const content = selectedContent();
    const firstSelector = "docs@rawr-hq";
    let observationsAfterFirst = 0;
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      omitted: ["docs", "witness"],
      codexConfiguredPluginSelectors: [firstSelector, "witness@rawr-hq"],
      onInventory: () => {
        if (!session.mutationCalls().includes(`mutate:plugin-remove:${firstSelector}`)) return;
        observationsAfterFirst += 1;
        if (observationsAfterFirst === 2) session.setMarketplace("unrelated");
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      operations: [{ kind: "plugin-removed", selector: firstSelector }],
      issues: [expect.objectContaining({ code: "MarketplaceCollision" })],
    });
    expect(session.mutationCalls()).toEqual([`mutate:plugin-remove:${firstSelector}`]);
    expect(session.hasPlugin("witness")).toBe(true);
  });

  it("stops Codex retirement when another source claims the marketplace after the first removal", async () => {
    const content = selectedContent();
    const firstSelector = "docs@rawr-hq";
    const secondSelector = "witness@rawr-hq";
    let observationsAfterFirst = 0;
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      omitted: ["docs", "witness"],
      codexConfiguredPluginSelectors: [firstSelector, secondSelector],
      onInventory: () => {
        if (!session.mutationCalls().includes(`mutate:plugin-remove:${firstSelector}`)) return;
        observationsAfterFirst += 1;
        session.setMarketplace(observationsAfterFirst === 1 ? "unrelated" : "exact");
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      operations: [{ kind: "plugin-removed", selector: firstSelector }],
      issues: [expect.objectContaining({ code: "MarketplaceCollision" })],
    });
    expect(session.mutationCalls()).toEqual([`mutate:plugin-remove:${firstSelector}`]);
    expect(session.hasPlugin("witness")).toBe(true);
    expect(observationsAfterFirst).toBe(1);
  });

  it("retains a Codex marketplace ownership loss across later host MCP observations", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      omitted: ["docs"],
      codexConfiguredPluginSelectors: ["docs@rawr-hq"],
      managedMcpServers: [
        { name: "first-mcp", url: "http://127.0.0.1:8097/mcp", ownerPluginId: "docs" },
        { name: "second-mcp", url: "http://127.0.0.1:8098/mcp", ownerPluginId: "docs" },
      ],
      onInventory: () => {
        const mutations = session.mutationCalls();
        if (mutations.includes("mutate:mcp-remove:second-mcp")) {
          session.setMarketplace("exact");
        } else if (mutations.includes("mutate:mcp-remove:first-mcp")) {
          session.setMarketplace("unrelated");
        }
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      operations: [
        { kind: "mcp-removed", name: "first-mcp" },
        { kind: "mcp-removed", name: "second-mcp" },
      ],
      issues: [expect.objectContaining({ code: "MarketplaceCollision" })],
    });
    expect(session.mutationCalls()).toEqual([
      "mutate:mcp-remove:first-mcp",
      "mutate:mcp-remove:second-mcp",
    ]);
    expect(session.hasPlugin("docs")).toBe(true);
  });

  it.each(["plugin-remove", "plugin-install"])(
    "stops selected Codex plugin commands when the observation after %s reports a foreign source",
    async (operation) => {
      const content = selectedContent(["cognition", "docs"]);
      const selector = "cognition@rawr-hq";
      const session = fakeNativeSession({
        target: channelRequest.targets[0],
        content,
        marketplace: "stale",
        installed: ["cognition", "docs"],
        staleFiles: ["cognition", "docs"],
        onInventory: () => {
          if (session.mutationCalls().includes(`mutate:${operation}:${selector}`)) {
            session.setMarketplace("unrelated");
          }
        },
      });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const result = await client.providers.sync(channelRequest, testInvocation);

      expect(result.classification).toBe("Partial");
      expect(result.targets[0]).toMatchObject({
        classification: "Failed",
        issues: [expect.objectContaining({ code: "MarketplaceCollision" })],
      });
      expect(session.mutationCalls()).toEqual([
        "mutate:marketplace-remove",
        "mutate:marketplace-add",
        `mutate:plugin-remove:${selector}`,
        ...(operation === "plugin-install" ? [`mutate:plugin-install:${selector}`] : []),
      ]);
      expect(session.hasPlugin("docs")).toBe(true);
    }
  );

  it("refuses marketplace refresh after the Codex guard loses the installed row for an omitted selector", async () => {
    const content = selectedContent();
    const selector = "docs@rawr-hq";
    let observations = 0;
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "stale",
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["docs"],
      codexConfiguredPluginSelectors: [selector],
      hideCodexPluginOnMarketplaceAdd: selector,
      onInventory: () => {
        observations += 1;
        if (observations === 3) {
          session.setMarketplace("exact");
          session.setPluginInstalled("docs", false);
        }
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      operations: [],
      issues: [
        expect.objectContaining({
          code: "PluginCollision",
          detail: expect.stringContaining(selector),
        }),
      ],
    });
    expect(session.mutationCalls()).toEqual([]);
    const inventory = await Effect.runPromise(
      session.inventory({ observePluginConfigForMarketplace: "rawr-hq" })
    );
    expect(inventory.pluginConfig?.selectors).toEqual([selector]);
  });

  it("fails verification when Codex removal leaves the hidden selector configured and refuses removal on repeat", async () => {
    const content = selectedContent();
    const selector = "docs@rawr-hq";
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["docs"],
      codexConfiguredPluginSelectors: [selector],
      hideCodexPluginOnMarketplaceAdd: selector,
    });
    session.retainCodexPluginConfigOnRemoval = true;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const first = await client.providers.sync(channelRequest, testInvocation);
    expect(first.classification).toBe("Partial");
    expect(first.targets[0]?.classification).toBe("Failed");
    expect(first.issues).toContainEqual(expect.objectContaining({ code: "VerificationFailed" }));
    expect(first.targets[0]?.operations).not.toContainEqual({ kind: "plugin-removed", selector });
    expect(session.mutationCalls()).toContain(`mutate:plugin-remove:${selector}`);

    const mutations = session.mutationCalls();
    const repeat = await client.providers.sync(channelRequest, testInvocation);
    expect(repeat.classification).toBe("Blocked");
    expect(repeat.issues).toContainEqual(expect.objectContaining({ code: "PluginCollision" }));
    expect(repeat.issues).not.toContainEqual(
      expect.objectContaining({ code: "OmittedPluginPresent" })
    );
    expect(repeat.targets[0]?.operations).toEqual([]);
    expect(session.mutationCalls()).toEqual(mutations);
  });

  it.each(["config-only", "reported uninstalled"])(
    "refuses a Codex selector whose prior ownership cannot be verified (%s)",
    async (observation) => {
      const content = selectedContent();
      const selector = "docs@rawr-hq";
      const session = fakeNativeSession({
        target: channelRequest.targets[0],
        content,
        installed: ["cognition"],
        omitted: observation === "reported uninstalled" ? ["docs"] : [],
        codexConfiguredPluginSelectors: [selector],
      });
      if (observation === "reported uninstalled") session.setPluginInstalled("docs", false);
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      for (const operation of ["status", "sync", "sync"] as const) {
        const result = await client.providers[operation](channelRequest, testInvocation);
        expect(result.classification).toBe("Blocked");
        expect(result.issues).toContainEqual(
          expect.objectContaining({
            code: "PluginCollision",
            detail: expect.stringContaining(selector),
          })
        );
        expect(result.issues).not.toContainEqual(
          expect.objectContaining({ code: "OmittedPluginPresent" })
        );
      }
      expect(session.mutationCalls()).toEqual([]);
    }
  );

  it("reports failure when Codex cannot observe user-config selectors", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    session.codexPluginConfigObservationMissing = true;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(channelRequest, testInvocation);
    expect(result.classification).toBe("Failed");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "TargetUnavailable",
        detail: expect.stringContaining("did not report user-config plugin selectors"),
      })
    );
    expect(session.mutationCalls()).toEqual([]);
  });

  it("establishes the marketplace and refreshes selected members before retiring omitted residue", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "stale",
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["docs"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync(channelRequest, testInvocation);
    expect(result.classification).toBe("Changed");
    expect(result.targets[0]?.operations.map((operation) => operation.kind)).toEqual([
      "marketplace-removed",
      "marketplace-added",
      "plugin-removed",
      "plugin-installed",
      "plugin-removed",
    ]);
    const calls = session.mutationCalls();
    expect(calls.indexOf("mutate:marketplace-add")).toBeLessThan(
      calls.indexOf("mutate:plugin-remove:cognition@rawr-hq")
    );
    expect(calls.indexOf("mutate:plugin-install:cognition@rawr-hq")).toBeLessThan(
      calls.indexOf("mutate:plugin-remove:docs@rawr-hq")
    );
    expect(session.hasPlugin("docs")).toBe(false);
  });

  it("preserves omitted residue when selected-file verification fails", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["docs"],
    });
    session.installBadFiles = true;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync(channelRequest, testInvocation);
    expect(result.classification).toBe("Partial");
    expect(result.targets[0]?.classification).toBe("Failed");
    expect(result.targets[0]?.operations.map((operation) => operation.kind)).toEqual([
      "marketplace-removed",
      "marketplace-added",
      "plugin-removed",
      "plugin-installed",
    ]);
    expect(session.hasPlugin("docs")).toBe(true);
    expect(session.mutationCalls()).not.toContain("mutate:plugin-remove:docs@rawr-hq");
  });

  it("returns the exact confirmed prefix and uncertain attempted command, then retries from live state", async () => {
    const content = selectedContent();
    const targets = [
      channelRequest.targets[0],
      { provider: "claude" as const, home: "/tmp/claude-home" },
    ] as const;
    const first = fakeNativeSession({ target: targets[0], content });
    const second = fakeNativeSession({
      target: targets[1],
      content,
      marketplace: "absent",
      installed: [],
    });
    second.installFailure = "after";
    second.inventoryFailureAfterInstall = true;
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([first, second])
    );
    const firstResult = await client.providers.sync({ ...channelRequest, targets }, testInvocation);
    expect(firstResult.classification).toBe("Uncertain");
    expect(firstResult.targets.map((target) => target.target.provider)).toEqual([
      "claude",
      "codex",
    ]);
    expect(firstResult.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
    ]);
    expect(firstResult.targets[0]).toMatchObject({
      classification: "Uncertain",
      attempted: {
        operation: { kind: "plugin-installed", selector: "cognition@rawr-hq" },
        commandPhase: "command-returned",
      },
    });
    expect(firstResult.targets[0]?.facts.filter((fact) => fact.kind !== "plugin-file")).toEqual([
      expect.objectContaining({ kind: "marketplace-source", subject: "rawr-hq" }),
      expect.objectContaining({ kind: "plugin-installed", subject: "cognition@rawr-hq" }),
    ]);
    expect(firstResult.targets[1]?.classification).toBe("NotAttempted");

    expect(first.mutationCalls()).toEqual([]);
    expect(second.mutationCalls()).toEqual([
      "mutate:marketplace-add",
      "mutate:plugin-install:cognition@rawr-hq",
    ]);
    const retry = await client.providers.sync({ ...channelRequest, targets }, testInvocation);
    expect(retry.classification).toBe("Changed");
    expect(retry.targets.map((target) => target.classification)).toEqual(["Changed", "Changed"]);
    expect(second.mutationCalls()).toEqual([
      "mutate:marketplace-add",
      "mutate:plugin-install:cognition@rawr-hq",
      "mutate:plugin-enable:cognition@rawr-hq",
    ]);
    expect(first.mutationCalls()).toHaveLength(3);

    const repeatCount = first.mutationCalls().length + second.mutationCalls().length;
    const repeat = await client.providers.sync({ ...channelRequest, targets }, testInvocation);
    expect(repeat.classification).toBe("Converged");
    expect(first.mutationCalls().length + second.mutationCalls().length).toBe(repeatCount);
  });

  it("stops before marketplace add when native removal cannot be observed", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "stale",
      installed: ["cognition"],
      omitted: ["docs"],
    });
    session.marketplaceRemoveFailure = "after";
    session.inventoryFailureAfterMarketplaceRemove = true;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync(channelRequest, testInvocation);
    expect(result.classification).toBe("Uncertain");
    expect(result.targets[0]).toMatchObject({
      classification: "Uncertain",
      operations: [],
      attempted: {
        operation: { kind: "marketplace-removed", identity: "rawr-hq" },
        commandPhase: "command-returned",
      },
    });
    expect(session.mutationCalls()).not.toContain("mutate:marketplace-add");
  });

  it("classifies a not-started plugin install failure without continuing", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-home" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "absent",
      installed: [],
    });
    session.installFailure = "before";
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );

    expect(result.classification).toBe("Partial");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      operations: [{ kind: "marketplace-added", identity: "rawr-hq" }],
      facts: [expect.objectContaining({ kind: "marketplace-source", subject: "rawr-hq" })],
      issues: [expect.objectContaining({ code: "NativeCommandFailed" })],
    });
    expect(result.targets[0]).not.toHaveProperty("attempted");
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-add",
      "mutate:plugin-install:cognition@rawr-hq",
    ]);
  });

  it("confirms a failed plugin install when observation satisfies its postcondition", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-home" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "absent",
      installed: [],
    });
    session.installFailure = "after";
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );

    expect(result.classification).toBe("Changed");
    expect(result.targets[0]).toMatchObject({
      classification: "Changed",
      operations: [
        { kind: "marketplace-added", identity: "rawr-hq" },
        { kind: "plugin-installed", selector: "cognition@rawr-hq" },
        { kind: "plugin-enabled", selector: "cognition@rawr-hq" },
      ],
    });
    expect(result.targets[0]).not.toHaveProperty("attempted");
  });

  it("marks a successful plugin install uncertain when confirmation cannot be observed", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-home" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "absent",
      installed: [],
    });
    session.inventoryFailureAfterInstall = true;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.sync(
      { ...channelRequest, targets: [target] },
      testInvocation
    );

    expect(result.classification).toBe("Uncertain");
    expect(result.targets[0]).toMatchObject({
      classification: "Uncertain",
      operations: [{ kind: "marketplace-added", identity: "rawr-hq" }],
      attempted: {
        operation: { kind: "plugin-installed", selector: "cognition@rawr-hq" },
        commandPhase: "command-returned",
      },
      issues: [expect.objectContaining({ code: "NativeObservationFailed" })],
    });
    expect(result.targets[0]?.facts.filter((fact) => fact.kind !== "plugin-file")).toEqual([
      expect.objectContaining({ kind: "marketplace-source", subject: "rawr-hq" }),
      expect.objectContaining({ kind: "plugin-installed", subject: "cognition@rawr-hq" }),
    ]);
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-add",
      "mutate:plugin-install:cognition@rawr-hq",
    ]);
  });

  it("refuses to claim omitted Codex plugins by adding a marketplace with the same identity", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
      installed: ["cognition"],
      omitted: ["docs"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await client.providers.sync(channelRequest, testInvocation);
      expect(result.classification).toBe("Blocked");
      expect(result.issues).toContainEqual(expect.objectContaining({ code: "PluginCollision" }));
    }
    expect(session.mutationCalls()).toEqual([]);
    expect(session.hasPlugin("docs")).toBe(true);
  });

  it("refuses ambiguous marketplace provenance without removing plugins", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "ambiguous",
      omitted: ["docs"],
    });
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session])
    );
    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Blocked");
    expect(result.issues.some((issue) => issue.code === "MarketplaceCollision")).toBe(true);
    expect(resourceCalls.filter((call) => call === "read-tree")).toHaveLength(1);
    expect(session.mutationCalls()).toEqual([]);
    expect(session.hasPlugin("docs")).toBe(true);
  });

  it.each([
    { installed: true, enabled: true, skill: "cognition:independent" },
    { installed: true, enabled: false, skill: "cognition:cognition" },
    { installed: false, enabled: true, skill: "cognition:cognition" },
  ])(
    "preserves the qualified Codex row with installed=$installed enabled=$enabled skill=$skill",
    async ({ installed, enabled, skill }) => {
      const content = selectedContent();
      const session = fakeNativeSession({ target: channelRequest.targets[0], content });
      const foreignSelector = "cognition@claude-cowork";
      session.setForeignPlugin("cognition", "claude-cowork", installed, {
        enabled,
        runtime: { capabilities: [{ surface: "skill", name: skill }], unobserved: [] },
      });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

      const preview = await client.providers.sync(
        { ...channelRequest, dryRun: true },
        testInvocation
      );
      expect(preview).toMatchObject({
        classification: "Planned",
        targets: [
          {
            plannedSteps: expect.arrayContaining([
              expect.objectContaining({ action: "plugin-install", selector: "cognition@rawr-hq" }),
            ]),
          },
        ],
      });
      expect(session.mutationCalls()).toEqual([]);

      const result = await client.providers.sync(channelRequest, testInvocation);
      expect(result.classification).toBe("Changed");
      expect(session.mutationCalls().filter((call) => call.includes("@"))).toEqual([
        "mutate:plugin-install:cognition@rawr-hq",
      ]);
      const inventory = await Effect.runPromise(session.inventory());
      expect(inventory.plugins).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ selector: foreignSelector, installed, enabled }),
          expect.objectContaining({ selector: "cognition@rawr-hq", installed: true }),
        ])
      );
      const repeat = await client.providers.sync(
        { ...channelRequest, dryRun: true },
        testInvocation
      );
      expect(repeat).toMatchObject({
        classification: "Incomplete",
        managedOperationCount: 0,
        targets: [{ classification: "Converged" }],
      });
    }
  );

  it.each([
    { provider: "codex" as const, entry: "cognition" },
    { provider: "claude" as const, entry: "legacy-entry" },
  ])(
    "blocks all writes for a shared enabled $provider skill lookup",
    async ({ provider, entry }) => {
      const content = selectedContent();
      const target = { provider, home: "/tmp/runtime-overlap" };
      const other = { provider: "antigravity" as const, home: "/tmp/runtime-overlap-other" };
      const session = fakeNativeSession({ target, content });
      const otherSession = fakeNativeSession({ target: other, content });
      session.setForeignPlugin(entry, "independent", true, {
        enabled: true,
        runtime: {
          capabilities: [
            { surface: "skill", name: "cognition:cognition" },
            { surface: "skill", name: "cognition:only-in-old-bundle" },
          ],
          unobserved: [],
        },
      });
      const request = { ...channelRequest, targets: [target, other] };
      const { client } = createProviderLifecycleClient(
        content,
        new FakeNativeProviders([session, otherSession])
      );
      const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
      const live = await client.providers.sync(request, testInvocation);
      for (const result of [preview, live]) {
        expect(result.classification).toBe("Blocked");
        expect(result.issues).toContainEqual(
          expect.objectContaining({
            code: "RuntimeCapabilityConflict",
            detail: expect.stringContaining("cognition:only-in-old-bundle"),
            runtimeConflict: {
              surface: "skill",
              name: "cognition:cognition",
              selectedSelector: "cognition@rawr-hq",
              contender: { kind: "plugin", ownership: "foreign", selector: `${entry}@independent` },
              effectiveEnabledAfterSync: { selected: true, contender: true },
            },
          })
        );
        expect(result.targets.every((result) => result.operations.length === 0)).toBe(true);
      }
      expect(
        preview.targets.every(
          (result) => "plannedSteps" in result && result.plannedSteps.length === 0
        )
      ).toBe(true);
      expect(session.mutationCalls()).toEqual([]);
      expect(otherSession.mutationCalls()).toEqual([]);
    }
  );

  it("blocks the whole group if a hosted Codex skill first conflicts during final preflight", async () => {
    const content = selectedContent();
    const target = channelRequest.targets[0];
    const sibling = { provider: "claude", home: "/tmp/claude-home" } as const;
    const request = { ...channelRequest, targets: [target, sibling] };
    const claude = fakeNativeSession({ target: sibling, content });
    const codex = fakeNativeSession({ target, content });
    const finalCodex = fakeNativeSession({ target, content });
    finalCodex.setForeignPlugin("cognition", "openai-curated-remote", true, {
      enabled: true,
      runtime: {
        capabilities: [{ surface: "skill", name: "cognition:cognition" }],
        unobserved: [],
      },
    });
    // The preview and opening inventory agree. Only the last full read sees the hosted plugin.
    const providers = new FakeNativeProviders([claude, codex, codex, finalCodex]);
    const local: NativeLocalPluginList = {
      provider: "codex",
      scope: "local",
      remote: "not-checked",
      coverage: "complete",
      marketplaces: ["rawr-hq"],
      registrations: [],
      issues: [],
    };
    const listLocalPlugins = vi.fn(() => Effect.succeed(local));
    const { client, remoteObservationCalls } = createProviderLifecycleClient(content, {
      ...providers,
      codex: { ...providers.codex, listLocalPlugins },
    });
    const preview = await client.providers.sync({ ...request, dryRun: true }, testInvocation);
    expect(preview.classification).toBe("Planned");
    const remoteChecks = remoteObservationCalls.length;
    const listed = await client.providers.listLocal(
      { target: { provider: "codex", home: target.home } },
      testInvocation
    );
    expect(listed).toEqual({ schemaVersion: 1, ...local });

    const result = await client.providers.sync(
      { ...request, expectedSelectionPin: preview.selection!.selectionPin! },
      testInvocation
    );
    expect(result.classification).toBe("Blocked");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "RuntimeCapabilityConflict",
        runtimeConflict: expect.objectContaining({
          contender: expect.objectContaining({ selector: "cognition@openai-curated-remote" }),
        }),
      })
    );
    expect(listLocalPlugins).toHaveBeenCalledTimes(1);
    expect(finalCodex.inventoryOptionsCalls).toHaveLength(1);
    expect(remoteObservationCalls).toHaveLength(remoteChecks);
    for (const session of [claude, codex, finalCodex]) expect(session.mutationCalls()).toEqual([]);
  });

  it("revalidates channel selection after the single dry-run inventory read and reports SourceChanged", async () => {
    const content = selectedContent();
    let channelChanged = false;
    let inventories = 0;
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
      onInventory: () => {
        inventories += 1;
        channelChanged = true;
      },
    });
    const nativeProviders = new FakeNativeProviders([session]);
    const { client, remoteObservationCalls, resourceCalls } = createProviderLifecycleClient(
      content,
      nativeProviders,
      {
        transformContentWorkspace: (delegate) =>
          Object.freeze({
            ...delegate,
            inspectGitRef: (
              input: Parameters<ContentWorkspaceResource<never>["inspectGitRef"]>[0]
            ) =>
              Effect.map(delegate.inspectGitRef(input), (observation) =>
                channelChanged && input.refName === CURRENT_MAIN_V3_CANONICAL_REF
                  ? Object.freeze({ ...observation, tree: "9".repeat(40) })
                  : observation
              ),
          }),
      }
    );

    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );

    expect(channelChanged).toBe(true);
    expect(inventories).toBe(1);
    expect(nativeProviders.acquisitionCalls).toHaveLength(1);
    expect(session.calls.filter((call) => call === "probe")).toHaveLength(1);
    expect(countCompleteCurrentMainSelections(resourceCalls)).toBe(1);
    expect(
      resourceCalls.filter((call) => call === `inspect:${CURRENT_MAIN_V3_CANONICAL_REF}`).length
    ).toBeGreaterThan(3);
    expect(remoteObservationCalls).toEqual([]);
    expect(preview).toMatchObject({
      dryRun: true,
      classification: "Blocked",
      selection: {
        releaseInputDigest: content.releaseInputDigest,
        pluginIds: ["cognition"],
      },
      targets: [{ classification: "Blocked", plannedSteps: [], operations: [] }],
      issues: [expect.objectContaining({ code: "SourceChanged" })],
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it("re-observes fresh mutable state on apply after a foreign conflict or convergence appears post-preview", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const nativeProviders = new FakeNativeProviders([session]);
    const { client } = createProviderLifecycleClient(content, nativeProviders);

    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );
    expect(preview.classification).toBe("Planned");
    expect(nativeProviders.acquisitionCalls).toHaveLength(1);
    expect(session.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(session.mutationCalls()).toEqual([]);

    // State changes between preview and apply must be caught fresh by apply.
    session.setForeignPlugin("cognition", "independent", true, {
      enabled: true,
      runtime: {
        capabilities: [{ surface: "skill", name: "cognition:cognition" }],
        unobserved: [],
      },
    });

    const applied = await client.providers.sync(
      { ...channelRequest, expectedSelectionPin: preview.selection!.selectionPin! },
      testInvocation
    );
    expect(applied.classification).toBe("Blocked");
    expect(applied.issues).toContainEqual(
      expect.objectContaining({ code: "RuntimeCapabilityConflict" })
    );
    expect(nativeProviders.acquisitionCalls).toHaveLength(2);
    expect(session.calls.filter((call) => call === "inventory")).toHaveLength(2);
    expect(session.mutationCalls()).toEqual([]);

    // External convergence between preview and apply must also be observed fresh with zero writes.
    const convergedSession = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "stale",
      installed: ["cognition"],
    });
    const convergedHarness = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([convergedSession])
    );
    const secondPreview = await convergedHarness.client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );
    expect(secondPreview.classification).toBe("Planned");
    convergedSession.setMarketplace("exact");
    const convergedApply = await convergedHarness.client.providers.sync(
      { ...channelRequest, expectedSelectionPin: secondPreview.selection!.selectionPin! },
      testInvocation
    );
    expect(convergedApply.classification).toBe("Converged");
    expect(convergedSession.mutationCalls()).toEqual([]);
  });

  it("observes each target once and emits no plan when a dry-run target is blocked or failed", async () => {
    const content = selectedContent();
    const codexTarget = channelRequest.targets[0];
    const claudeTarget = { provider: "claude" as const, home: "/tmp/claude-dry-run-fail" };

    const driftedCodex = fakeNativeSession({
      target: codexTarget,
      content,
      marketplace: "absent",
    });
    const collidingClaude = fakeNativeSession({
      target: claudeTarget,
      content,
      marketplace: "unrelated",
    });
    const blockedProviders = new FakeNativeProviders([driftedCodex, collidingClaude]);
    const blockedClient = createProviderLifecycleClient(content, blockedProviders);
    const blockedPreview = await blockedClient.client.providers.sync(
      { ...channelRequest, targets: [codexTarget, claudeTarget], dryRun: true },
      testInvocation
    );

    expect(blockedPreview.classification).toBe("Blocked");
    expect(
      blockedPreview.targets.every(
        (target) => "plannedSteps" in target && target.plannedSteps.length === 0
      )
    ).toBe(true);
    expect(blockedProviders.acquisitionCalls).toHaveLength(2);
    expect(driftedCodex.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(collidingClaude.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(blockedClient.remoteObservationCalls).toEqual([]);
    expect(driftedCodex.mutationCalls()).toEqual([]);
    expect(collidingClaude.mutationCalls()).toEqual([]);

    // Missing Claude session triggers acquisition failure (Unavailable / Failed target).
    const driftedCodexForFail = fakeNativeSession({
      target: codexTarget,
      content,
      marketplace: "absent",
    });
    const failedProviders = new FakeNativeProviders([driftedCodexForFail]);
    const failedClient = createProviderLifecycleClient(content, failedProviders);
    const failedPreview = await failedClient.client.providers.sync(
      { ...channelRequest, targets: [codexTarget, claudeTarget], dryRun: true },
      testInvocation
    );

    expect(failedPreview.classification).toBe("Failed");
    expect(failedPreview.targets.map((target) => target.classification)).toEqual([
      "Failed",
      "NotAttempted",
    ]);
    expect(
      failedPreview.targets.every(
        (target) => "plannedSteps" in target && target.plannedSteps.length === 0
      )
    ).toBe(true);
    expect(failedProviders.acquisitionCalls).toHaveLength(2);
    expect(driftedCodexForFail.calls.filter((call) => call === "inventory")).toHaveLength(1);
    expect(failedClient.remoteObservationCalls).toEqual([]);
    expect(driftedCodexForFail.mutationCalls()).toEqual([]);
  });

  it("reports an already-disabled imported entry whose uninstall would delete catalog source", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({ target: channelRequest.targets[0], content });
    const cacheRoot = "/tmp/codex-home/plugins/cache/imported/cognition";
    const sourceRoot = `${cacheRoot}/1.0.0`;
    session.setForeignPlugin("cognition", "imported", true, {
      enabled: false,
      localMarketplaceCacheOverlap: { cacheRoot, sourceRoot },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );

    expect(preview.classification).toBe("Planned");
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "CatalogSourceRemovalRisk",
        catalogSourceRemovalRisk: {
          selector: "cognition@imported",
          selectedSelector: "cognition@rawr-hq",
          observedRegistration: "InstalledDisabled",
          cacheRoot,
          sourceRoot,
        },
      })
    );
    expect(preview.targets[0]).toMatchObject({
      plannedSteps: expect.not.arrayContaining([
        expect.objectContaining({ selector: "cognition@imported" }),
      ]),
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it("reports a retained catalog source even when its installed inventory row is gone", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({ target: channelRequest.targets[0], content });
    const selector = "cognition@imported";
    const cacheRoot = "/tmp/codex-home/plugins/cache/imported/cognition";
    const sourceRoot = `${cacheRoot}/1.0.0`;
    session.setCodexRuntimeInventory({
      localMarketplaceCatalogCacheOverlaps: [
        { selector, cacheRoot, sourceRoot, registration: "unknown" },
      ],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );

    expect(preview.classification).toBe("Planned");
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "CatalogSourceRemovalRisk",
        catalogSourceRemovalRisk: {
          selector,
          selectedSelector: "cognition@rawr-hq",
          observedRegistration: "CatalogSourceRetained",
          cacheRoot,
          sourceRoot,
        },
      })
    );
    expect(session.mutationCalls()).toEqual([]);
  });

  it.each([
    { marketplace: "exact", classification: "Planned" },
    { marketplace: "unrelated", classification: "Blocked" },
  ] as const)(
    "keeps missing catalog selectors alongside a readable sibling in a $classification preview",
    async ({ marketplace, classification }) => {
      const content = selectedContent();
      const target = channelRequest.targets[0];
      const selectors = Array.from(
        { length: MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES },
        (_, index) => `missing-${String(index).padStart(4, "0")}@imported`
      );
      const sources = { selectors, additionalCount: 1 };
      const cacheRoot = "/tmp/codex-home/plugins/cache/imported/cognition";
      const readableSource = {
        selector: "cognition@imported",
        cacheRoot,
        sourceRoot: `${cacheRoot}/1.0.0`,
        registration: "unknown" as const,
      };

      for (const observed of [sources, undefined]) {
        const session = fakeNativeSession({ target, content, marketplace });
        session.setCodexRuntimeInventory({
          localMarketplaceCatalogCacheOverlaps: [readableSource],
          ...(observed === undefined ? {} : { codexMissingLocalCatalogSources: observed }),
        });
        const { client } = createProviderLifecycleClient(
          content,
          new FakeNativeProviders([session])
        );

        const result = await client.providers.sync(
          { ...channelRequest, dryRun: true },
          testInvocation
        );

        expect(result.classification).toBe(classification);
        const facts = result.targets[0]?.facts.filter(
          (fact) => fact.kind === "codex-local-catalog-sources-missing"
        );
        expect(facts).toEqual(
          observed === undefined
            ? []
            : [expect.objectContaining({ kind: "codex-local-catalog-sources-missing", sources })]
        );
        expect(result.issues).toContainEqual(
          expect.objectContaining({
            code: "CatalogSourceRemovalRisk",
            catalogSourceRemovalRisk: expect.objectContaining({
              selector: readableSource.selector,
              observedRegistration: "CatalogSourceRetained",
            }),
          })
        );
        expect(result.targets[0]?.operations).toEqual([]);
        expect(session.mutationCalls()).toEqual([]);
      }
    }
  );

  it.each([
    {
      override: { names: ["cognition:cognition"], hasPaths: false },
      detail: "rule targets this skill name",
    },
    { override: { names: [], hasPaths: true }, detail: "path in the plugin cache" },
    {
      override: { names: [], hasPaths: false, unobserved: ["MalformedConfig"] as const },
      detail: "user configuration is malformed",
    },
    {
      override: { names: [], hasPaths: false, unobserved: ["UnreadableConfig"] as const },
      detail: "user configuration could not be read",
    },
  ])("reports an unresolved Codex skill override: $detail", async ({ override, detail }) => {
    const content = selectedContent();
    const session = fakeNativeSession({ target: channelRequest.targets[0], content });
    session.setCodexRuntimeInventory({
      codexSkillOverrides: override,
    });
    session.setForeignPlugin("cognition", "independent", true, {
      enabled: true,
      runtime: {
        capabilities: [{ surface: "skill", name: "cognition:cognition" }],
        unobserved: [],
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );

    expect(preview.classification).toBe("Planned");
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "RuntimeCapabilityUnobserved",
        detail: expect.stringContaining("Effective Codex skill overrides were not resolved"),
        runtimeConflict: expect.objectContaining({
          name: "cognition:cognition",
          effectiveEnabledAfterSync: { selected: true, contender: null },
        }),
      })
    );
    expect(preview.issues.some((issue) => issue.code === "RuntimeCapabilityConflict")).toBe(false);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("reports a Codex MCP lookup shared by differently named enabled plugins", async () => {
    const content = selectedContentWithMcp(["connections"], {
      connections: { example: { url: "https://mcp.example.test/" } },
    });
    const session = fakeNativeSession({ target: channelRequest.targets[0], content });
    session.setForeignPlugin("different-plugin", "independent", true, {
      enabled: true,
      runtime: { capabilities: [{ surface: "mcp", name: "example" }], unobserved: [] },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);
    expect(result.classification).toBe("Planned");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "RuntimeCapabilityShadowed",
        runtimeConflict: expect.objectContaining({
          surface: "mcp",
          name: "example",
          selectedSelector: "connections@rawr-hq",
          contender: {
            kind: "plugin",
            selector: "different-plugin@independent",
            ownership: "foreign",
          },
        }),
      })
    );
    expect(session.inventoryOptionsCalls).toContainEqual(
      expect.objectContaining({ observeMcpServers: true })
    );
    expect(session.mutationCalls()).toEqual([]);
  });

  it("reports a disabled foreign Claude copy in the observed provider-home scope", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-runtime-disabled" };
    const session = fakeNativeSession({ target, content });
    session.setForeignPlugin("cognition", "external", true, {
      enabled: false,
      runtime: {
        capabilities: [{ surface: "skill", name: "cognition:cognition" }],
        unobserved: [],
      },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync(
      { ...channelRequest, targets: [target], dryRun: true },
      testInvocation
    );
    expect(result.classification).toBe("Planned");
    const observation = result.issues.find(({ code }) => code === "RuntimeRegistrationDisabled");
    expect(observation?.detail).toContain("cognition@external remains installed and disabled");
    expect(observation?.detail).toContain("Project settings can re-enable this copy");
    expect(session.mutationCalls()).toEqual([]);
  });

  it("reports incomplete evidence for differently named enabled registrations", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({ target: channelRequest.targets[0], content });
    session.setForeignPlugin("unreadable", "external", true, { enabled: true });
    session.setForeignPlugin("over-budget", "external", true, {
      enabled: true,
      runtime: { capabilities: [], unobserved: ["Plugin file inventory exceeded its bound"] },
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);
    expect(result.classification).toBe("Planned");
    expect(result.targets[0]?.facts).toContainEqual({
      kind: "runtime-visibility",
      subject: "codex",
      detail: expect.stringContaining("incomplete"),
      selectors: ["over-budget@external", "unreadable@external"],
      additionalCount: 0,
    });

    expect(session.mutationCalls()).toEqual([]);
  });

  it("preserves both bounded visibility facts and hard failures past the issue cap", async () => {
    const target = channelRequest.targets[0];
    const endpoint = "http://127.0.0.1:8096/mcp";
    const content = selectedContentWithHostMcp(["example"], {
      example: {
        hostMcpServers: { example: { type: "http", url: endpoint } },
        codexPluginJson: {
          name: "example",
          hooks: {
            hooks: {
              SessionStart: [
                { hooks: [{ type: "command", command: "/opt/tools/bin/guard --check" }] },
              ],
            },
          },
        },
      },
    });
    const session = fakeNativeSession({
      target,
      content,
      mcpServers: [
        { name: "example", transport: "http", url: "http://127.0.0.1:8097/mcp", enabled: true },
      ],
    });
    const sources = { selectors: ["missing@imported"], additionalCount: 0 };
    session.setCodexRuntimeInventory({ codexMissingLocalCatalogSources: sources });
    for (let index = 0; index < 270; index++) {
      session.setForeignPlugin(`foreign-${String(index).padStart(3, "0")}`, "external", true, {
        enabled: true,
        runtime: {
          capabilities: [],
          hooks: [
            { event: "SessionStart", matcher: null, actionDigest: null },
            { event: "SessionStart", matcher: null, actionDigest: "a".repeat(64) },
          ],
          unobserved: ["Installed runtime payload exceeded its bound"],
        },
      });
    }
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);
    expect(result.classification).toBe("Blocked");
    expect(result.targets[0]?.issues).toHaveLength(256);
    expect(result.targets[0]?.issues[0]?.code).toBe("McpServerCollision");
    expect(result.targets[0]?.issues.at(-1)?.code).toBe("ProviderObservationsOmitted");
    const hookRows = result.targets[0]?.issues.filter(
      ({ runtimeConflict }) =>
        runtimeConflict?.contender.kind === "plugin" &&
        runtimeConflict.contender.selector === "foreign-000@external"
    );
    expect(hookRows).toHaveLength(1);
    expect(hookRows?.[0]?.runtimeConflict?.hookComparison?.comparisonCount).toBe(2);
    const scope = result.targets[0]?.facts.find(({ kind }) => kind === "runtime-visibility");
    expect(scope).toMatchObject({ kind: "runtime-visibility", additionalCount: 14 });
    if (scope?.kind !== "runtime-visibility") throw new Error("Missing runtime visibility fact");
    expect(scope.selectors).toHaveLength(256);
    expect(scope.selectors[0]).toBe("foreign-000@external");
    expect(result.targets[0]?.facts).toContainEqual(
      expect.objectContaining({ kind: "codex-local-catalog-sources-missing", sources })
    );
    expect(session.mutationCalls()).toEqual([]);
  });

  it.each([
    { selector: "cognition@independent", classification: "Planned" },
    { selector: "another@independent", classification: "Blocked" },
  ])(
    "limits Codex path override uncertainty to $selector",
    async ({ selector, classification }) => {
      const content = selectedContent();
      const session = fakeNativeSession({ target: channelRequest.targets[0], content });
      session.setCodexRuntimeInventory({
        codexSkillOverrides: { names: [], hasPaths: false, selectors: [selector] },
      });
      session.setForeignPlugin("cognition", "independent", true, {
        enabled: true,
        runtime: {
          capabilities: [{ surface: "skill", name: "cognition:cognition" }],
          unobserved: [],
        },
      });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const preview = await client.providers.sync(
        { ...channelRequest, dryRun: true },
        testInvocation
      );
      expect(preview.classification).toBe(classification);
      expect(session.mutationCalls()).toEqual([]);
    }
  );

  it("reports user-scope Codex MCP precedence over a selected bundled name", async () => {
    const target = channelRequest.targets[0];
    const content = selectedContentWithMcp(["connections"], {
      connections: { example: { url: "https://mcp.example.test/" } },
    });
    const session = fakeNativeSession({
      target,
      content,
      mcpServers: [
        { name: "example", transport: "http", url: "https://mcp.another.test/", enabled: true },
      ],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);
    expect(result.classification).toBe("Planned");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "RuntimeCapabilityShadowed",
        runtimeConflict: expect.objectContaining({
          surface: "mcp",
          name: "example",
          contender: { kind: "host-mcp" },
        }),
      })
    );
    expect(session.mutationCalls()).toEqual([]);
  });

  it("converges a matching unmanaged host MCP in dry run without planning to adopt it", async () => {
    const target = channelRequest.targets[0];
    const endpoint = "http://127.0.0.1:8096/mcp";
    const content = selectedContentWithHostMcp(["example"], {
      example: { hostMcpServers: { example: { type: "http", url: endpoint } } },
    });
    const session = fakeNativeSession({
      target,
      content,
      installed: ["example"],
      mcpServers: [{ name: "example", transport: "http", url: endpoint, enabled: true }],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.sync({ ...channelRequest, dryRun: true }, testInvocation);
    expect(result).toMatchObject({
      classification: "Incomplete",
      managedOperationCount: 0,
      targets: [{ classification: "Converged", plannedSteps: [], operations: [] }],
    });
    expect(session.mutationCalls()).toEqual([]);
    expect((await Effect.runPromise(session.inventory())).managedMcpServers).toEqual([]);
  });

  const hookComparisonCases = [
    ["identical", "^compact$", "^compact$", "Conflict"],
    ["identical wildcard", "*", "*", "Conflict"],
    ["identical empty", "", "", "Conflict"],
    ["identical omitted", undefined, undefined, "Conflict"],
    ["guarded", "^compact$", "^compact$", "Unobserved"],
    ["package-relative", "^compact$", "^compact$", "Unobserved"],
    ["wildcard versus omitted", "*", undefined, "Unobserved"],
    ["empty versus omitted", "", undefined, "Unobserved"],
    ["wildcard versus empty", "*", "", "Unobserved"],
    ["unsupported matchers", "[", "[", "Unobserved"],
    ["explicit null versus omitted", null, undefined, "Unobserved"],
    ["direct literal invocation", "*", "*", "Conflict", "/opt/tools/bin/guard --check"],
    [
      "shell command string",
      "^compact$",
      "^compact$",
      "Unobserved",
      "/bin/sh -c guard",
      "A shell command-string option",
    ],
    [
      "env launcher",
      "^compact$",
      "^compact$",
      "Unobserved",
      "/usr/bin/env guard",
      "An env launcher can change the environment or resolve a command through PATH.",
    ],
    [
      "substitution-shaped argument",
      "^compact$",
      "^compact$",
      "Unobserved",
      "/opt/tools/bin/guard %PATH%",
      "A substitution-shaped argument",
    ],
    [
      "dollar substitution-shaped argument",
      "^compact$",
      "^compact$",
      "Unobserved",
      "/opt/tools/bin/guard $PATH",
      "A substitution-shaped argument",
    ],
  ] as const;

  it.each(
    (["codex", "claude"] as const).flatMap((provider) =>
      hookComparisonCases.map(
        ([
          action,
          selectedMatcher,
          contenderMatcher,
          outcome,
          authoredCommand,
          invocationDetail,
        ]) => ({
          provider,
          action,
          selectedMatcher,
          contenderMatcher,
          outcome,
          authoredCommand,
          invocationDetail,
        })
      )
    )
  )(
    "reports $provider same-event declarations for $action",
    async ({
      provider,
      action,
      selectedMatcher,
      contenderMatcher,
      outcome,
      authoredCommand,
      invocationDetail,
    }) => {
      const command =
        authoredCommand ??
        (action === "package-relative" ? "./hooks/compact.sh" : "/usr/bin/printf ready");
      const encoder = new TextEncoder();
      const manifest = (name: string, action: string, matcher: string | null | undefined) => {
        const definitions = {
          SessionStart: [
            {
              matcher,
              hooks: [
                {
                  type: "command",
                  command: action,
                  timeout: 5,
                  async: false,
                  statusMessage: "Checking",
                },
              ],
            },
          ],
        };
        return { name, hooks: provider === "codex" ? { hooks: definitions } : definitions };
      };
      const pluginName = "selected-plugin";
      const foreignName = "foreign-plugin";
      const content = selectedContentWithHostMcp([pluginName], {
        [pluginName]:
          provider === "codex"
            ? { codexPluginJson: manifest(pluginName, command, selectedMatcher) }
            : { claudePluginJson: manifest(pluginName, command, selectedMatcher) },
      });
      const target = { provider, home: "/tmp/runtime-hooks" };
      const session = fakeNativeSession({ target, content });
      const otherCommand =
        action === "guarded" ? `if test -x /usr/bin/printf; then ${command}; fi` : command;
      const runtime = observePluginRuntime(
        provider,
        foreignName,
        new Map([
          [
            `.${provider}-plugin/plugin.json`,
            encoder.encode(JSON.stringify(manifest(foreignName, otherCommand, contenderMatcher))),
          ],
        ])
      );
      session.setForeignPlugin(foreignName, "external", true, { enabled: true, runtime });
      const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
      const preview = await client.providers.sync(
        { ...channelRequest, targets: [target], dryRun: true },
        testInvocation
      );
      const differentObservedMatchers = (selectedMatcher ?? null) !== (contenderMatcher ?? null);
      expect(preview.classification).toBe(outcome === "Conflict" ? "Blocked" : "Planned");
      expect(preview.issues).toContainEqual(
        expect.objectContaining({
          code: `RuntimeCapability${outcome}`,
          ...(differentObservedMatchers
            ? { detail: expect.stringContaining("Matcher equivalence was not established.") }
            : {}),
          runtimeConflict: expect.objectContaining({
            surface: "hook-effect",
            name: "SessionStart",
            contender: {
              kind: "plugin",
              ownership: "foreign",
              selector: `${foreignName}@external`,
            },
            hookComparison: {
              event: "SessionStart",
              selectedMatcher: selectedMatcher ?? null,
              contenderMatcher: contenderMatcher ?? null,
              declaredAction: action === "guarded" ? "different" : "same",
              executionTrust: "unobserved",
            },
          }),
        })
      );
      const hookIssue = preview.issues.find(
        (issue) => issue.runtimeConflict?.surface === "hook-effect"
      );
      if (differentObservedMatchers || action === "unsupported matchers") {
        expect(hookIssue?.detail).toContain("The event matcher");
        expect(hookIssue?.detail).not.toContain("execution targets");
      }
      if (action === "package-relative") {
        expect(hookIssue?.detail).toContain("execution targets could not be compared");
      }
      if (action === "explicit null versus omitted") {
        expect(hookIssue?.detail).not.toContain("execution targets");
        expect(preview.issues).toContainEqual(
          expect.objectContaining({
            code: "RuntimeCapabilityUnobserved",
            detail: expect.stringContaining("Unobserved hook matcher"),
          })
        );
      }
      if (invocationDetail !== undefined) {
        expect(hookIssue?.detail).toContain(invocationDetail);
        expect(hookIssue?.detail).not.toContain(command);
        expect(preview.targets[0]?.facts).not.toContainEqual(
          expect.objectContaining({ kind: "runtime-visibility" })
        );
      }
      expect(session.mutationCalls()).toEqual([]);
    }
  );

  it("blocks the duplicate Agent Bus skill and reports distinct compact hook declarations", async () => {
    const target = channelRequest.targets[0];
    const oldCommand = "agent-bus compact-context --runtime codex";
    const guardedCommand =
      '[ -f "$HOME/.local/bin/agent-bus" ] && [ -x "$HOME/.local/bin/agent-bus" ] || exit 0; ' +
      'PATH="$HOME/.local/bin:$HOME/.bun/bin:$PATH" exec "$HOME/.local/bin/agent-bus" compact-context --runtime codex';
    const manifest = (command: string) => ({
      name: "agent-bus",
      hooks: {
        hooks: {
          SessionStart: [
            { matcher: "^compact$", hooks: [{ type: "command", command, timeout: 5 }] },
          ],
        },
      },
    });
    const endpoint = "http://127.0.0.1:8096/mcp";
    const content = selectedContentWithHostMcp(["agent-bus"], {
      "agent-bus": {
        hostMcpServers: { "agent-bus": { type: "http", url: endpoint } },
        codexPluginJson: manifest(guardedCommand),
      },
    });
    const session = fakeNativeSession({
      target,
      content,
      mcpServers: [{ name: "agent-bus", transport: "http", enabled: true, url: endpoint }],
    });
    const encoder = new TextEncoder();
    const oldRuntime = observePluginRuntime(
      "codex",
      "agent-bus",
      new Map([
        [".codex-plugin/plugin.json", encoder.encode(JSON.stringify(manifest(oldCommand)))],
        [
          "skills/agent-bus/SKILL.md",
          encoder.encode("---\nname: agent-bus\ndescription: Example skill\n---\n"),
        ],
      ])
    );
    session.setForeignPlugin("agent-bus", "agent-bus", true, {
      enabled: true,
      runtime: oldRuntime,
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const preview = await client.providers.sync(
      { ...channelRequest, dryRun: true },
      testInvocation
    );

    expect(preview.classification).toBe("Blocked");
    expect(preview.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: "RuntimeCapabilityConflict",
          runtimeConflict: expect.objectContaining({
            surface: "skill",
            name: "agent-bus:agent-bus",
          }),
        }),
        expect.objectContaining({
          code: "RuntimeCapabilityUnobserved",
          runtimeConflict: expect.objectContaining({
            surface: "hook-effect",
            hookComparison: expect.objectContaining({
              event: "SessionStart",
              declaredAction: "different",
            }),
          }),
        }),
      ])
    );
    expect(session.mutationCalls()).toEqual([]);
    expect((await Effect.runPromise(session.inventory())).managedMcpServers).toEqual([]);
  });

  it("refuses a reported disabled Codex plugin without inventing enablement", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    session.setPluginEnabled("cognition", false);
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session])
    );
    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.issues.some((issue) => issue.code === "PluginDisabled")).toBe(true);
    expect(result.targets[0]?.facts.some((fact) => fact.kind === "plugin-enabled")).toBe(false);
    expect(resourceCalls.filter((call) => call === "read-tree")).toHaveLength(1);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("blocks without mutation when the second current-main selection fails", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]), {
      failSecondCurrentMainOpening: true,
    });
    const result = await client.providers.sync(channelRequest, testInvocation);
    expect(result.classification).toBe("Blocked");
    expect(result.issues.some((issue) => issue.code === "SourceChanged")).toBe(true);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("maps a rejected second channel read to SourceChanged and retains the first selection", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    let treeReads = 0;
    const failure: ContentWorkspaceFailure = {
      _tag: "ContentWorkspaceFailure",
      operation: "read-git-tree",
      reason: "GitFailed",
      detail: "Second selected tree is unavailable",
    };
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]), {
      transformContentWorkspace: (delegate) =>
        Object.freeze({
          ...delegate,
          readGitTree: (input: Parameters<ContentWorkspaceResource<never>["readGitTree"]>[0]) => {
            treeReads += 1;
            return treeReads === 2 ? Effect.fail(failure) : delegate.readGitTree(input);
          },
        }),
    });

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result).toMatchObject({
      classification: "Blocked",
      selection: {
        sourceCommit: content.sourceCommit,
        sourceTree: content.sourceTree,
        pluginIds: ["cognition"],
      },
      issues: [expect.objectContaining({ code: "SourceChanged" })],
    });
    expect(treeReads).toBe(2);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("refuses a changed second channel observation before native mutation", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    let sourceInspections = 0;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]), {
      transformContentWorkspace: (delegate) =>
        Object.freeze({
          ...delegate,
          inspectGitRef: (input: Parameters<ContentWorkspaceResource<never>["inspectGitRef"]>[0]) =>
            Effect.map(delegate.inspectGitRef(input), (observation) => {
              if (input.refName !== "refs/tags/agent-plugins-v1") return observation;
              sourceInspections += 1;
              return sourceInspections === 6
                ? Object.freeze({ ...observation, tree: "9".repeat(40) })
                : observation;
            }),
        }),
    });

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result).toMatchObject({
      classification: "Blocked",
      selection: {
        sourceCommit: content.sourceCommit,
        sourceTree: content.sourceTree,
        pluginIds: ["cognition"],
      },
      issues: [expect.objectContaining({ code: "SourceChanged" })],
    });
    expect(sourceInspections).toBe(6);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("refuses a remote marketplace tag that no longer resolves to the selected tree", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const { client, remoteObservationCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session]),
      { remoteTree: "9".repeat(40) }
    );

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result).toMatchObject({
      classification: "Blocked",
      selection: {
        sourceCommit: content.sourceCommit,
        sourceTree: content.sourceTree,
      },
      issues: [expect.objectContaining({ code: "SourceChanged" })],
    });
    expect(remoteObservationCalls).toHaveLength(1);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("blocks a typed remote observation failure before native mutation", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const { client, remoteObservationCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([session]),
      {
        remoteFailure: {
          _tag: "VersionedContentFailure",
          operation: "observe-remote",
          reason: "CommandFailed",
          detail: "Selected release tag was unavailable",
        },
      }
    );

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result).toMatchObject({
      classification: "Blocked",
      issues: [
        expect.objectContaining({
          code: "SourceChanged",
          detail: expect.stringContaining("Selected release tag was unavailable"),
        }),
      ],
    });
    expect(remoteObservationCalls).toHaveLength(1);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("refuses an unequal second selected-content result and retains the first observation", async () => {
    const content = selectedContent();
    const changedContent = selectedContent(["cognition", "docs"]);
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]), {
      secondSelectionContent: changedContent,
    });

    const result = await client.providers.sync(channelRequest, testInvocation);

    expect(result).toMatchObject({
      classification: "Blocked",
      selection: {
        releaseInputDigest: content.releaseInputDigest,
        pluginIds: ["cognition"],
      },
      issues: [expect.objectContaining({ code: "SourceChanged" })],
    });
    expect(result.selection?.releaseInputDigest).not.toBe(changedContent.releaseInputDigest);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("converges Antigravity, upgrades stale managed releases, preserves omitted and uppercase foreign plugins, blocks whole-tree edits, and repeats without mutation", async () => {
    const content = selectedContentWithClaudeHook("^Bash$");
    const target = { provider: "antigravity" as const, home: "/private/tmp/antigravity-home" };
    const request = { ...channelRequest, targets: [target] as const };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "absent",
      omitted: ["docs"],
    });
    session.setForeignPlugin("MyPlugin", "antigravity-marketplace", true);
    session.setForeignPlugin("search", "antigravity-marketplace", true);
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const first = await client.providers.sync(request, testInvocation);
    expect(first.classification).toBe("Changed");
    expect(first.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-installed", selector: "cognition@rawr-hq" },
      { kind: "plugin-enabled", selector: "cognition@rawr-hq" },
      { kind: "plugin-removed", selector: "docs@rawr-hq" },
    ]);
    expect(session.hasPlugin("cognition")).toBe(true);
    expect(session.hasPluginObservation("docs")).toBe(false);
    expect(session.hasPlugin("MyPlugin")).toBe(true);
    expect(session.hasPlugin("search")).toBe(true);
    expect(
      session.fileReadRequests.some(({ files }) => {
        const paths = files.map((file) => file.relativePath);
        return (
          paths.includes("hooks.json") &&
          paths.includes("hooks/guard.ts") &&
          paths.includes("hooks/logic.ts") &&
          !paths.includes("hooks/hooks.json")
        );
      })
    ).toBe(true);
    const { files } = await Effect.runPromise(
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: "hooks.json", maxBytes: 4096 },
          { relativePath: "hooks/logic.ts", maxBytes: 4096 },
        ],
      })
    );
    const [hook, logic] = files;
    if (hook?.kind !== "Read" || logic?.kind !== "Read")
      throw new Error("Expected installed hook and support bytes");
    expect(JSON.parse(Buffer.from(hook.contentBase64, "base64").toString("utf8"))).toEqual({
      cognition: {
        enabled: false,
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [{ type: "command", command: 'bun "./hooks/guard.ts"', timeout: 60 }],
          },
        ],
      },
    });
    expect(Buffer.from(logic.contentBase64, "base64").toString("utf8")).toBe("export {};\r\n");

    const mutationsAfterFirst = session.mutationCalls().length;
    const second = await client.providers.sync(request, testInvocation);
    expect(second.classification).toBe("Converged");
    expect(second.targets[0]?.operations).toEqual([]);
    expect(session.mutationCalls()).toHaveLength(mutationsAfterFirst);

    // Simulate a previous Habitat-managed v1 install whose ledger matches v1 bytes while desired is v2:
    session.setStaleManagedPluginFile(
      "cognition",
      "skills/cognition/SKILL.md",
      new TextEncoder().encode("# v1 managed skill\n")
    );
    const repaired = await client.providers.sync(request, testInvocation);
    expect(repaired.classification).toBe("Changed");
    expect(repaired.targets[0]?.operations).toEqual([
      { kind: "plugin-removed", selector: "cognition@rawr-hq" },
      { kind: "plugin-installed", selector: "cognition@rawr-hq" },
      { kind: "plugin-enabled", selector: "cognition@rawr-hq" },
    ]);

    // Simulate direct user tampering of `skills/cognition/SKILL.md` with unchanged `plugin.json`:
    // whole-tree SHA-256 mismatch flips attribution to foreign `antigravity-marketplace` (`Blocked`)!
    const mutationsAfterRepair = session.mutationCalls().length;
    session.setPluginFile(
      "cognition",
      "skills/cognition/SKILL.md",
      new TextEncoder().encode("# user-edited skill\n")
    );
    const collided = await client.providers.sync(request, testInvocation);
    expect(collided.classification).toBe("Blocked");
    expect(collided.issues).toContainEqual(
      expect.objectContaining({ code: "PluginCollision", pluginId: "cognition" })
    );
    expect(session.mutationCalls()).toHaveLength(mutationsAfterRepair);
  });

  it("recovers an Antigravity target when marketplace-added fails after marketplace-removed and retires dropped members", async () => {
    const content = selectedContent(["cognition"]);
    const target = { provider: "antigravity" as const, home: "/private/tmp/antigravity-home" };
    const request = { ...channelRequest, targets: [target] as const };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["cognition"],
      omitted: ["docs"],
    });
    session.marketplaceAddFailure = "before";
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const failedRefresh = await client.providers.sync(request, testInvocation);
    expect(failedRefresh.classification).toBe("Partial");
    expect(failedRefresh.targets[0]).toMatchObject({
      classification: "Failed",
      operations: [{ kind: "marketplace-removed", identity: "rawr-hq" }],
      issues: [expect.objectContaining({ code: "NativeCommandFailed" })],
    });
    expect(session.hasPlugin("cognition")).toBe(true);
    expect(session.hasPlugin("docs")).toBe(true);

    const statusAfterFailure = await client.providers.status(request, testInvocation);
    expect(statusAfterFailure.classification).toBe("Drifted");
    expect(statusAfterFailure.issues).toContainEqual(
      expect.objectContaining({ code: "MarketplaceDrift" })
    );
    expect(statusAfterFailure.issues.some((issue) => issue.code === "PluginCollision")).toBe(false);

    session.marketplaceAddFailure = null;
    const recovered = await client.providers.sync(request, testInvocation);
    expect(recovered.classification).toBe("Changed");
    expect(recovered.targets[0]?.operations).toEqual([
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-removed", selector: "docs@rawr-hq" },
    ]);
    expect(session.hasPlugin("cognition")).toBe(true);
    expect(session.hasPluginObservation("docs")).toBe(false);

    const mutationsAfterRecovery = session.mutationCalls().length;
    const converged = await client.providers.sync(request, testInvocation);
    expect(converged.classification).toBe("Converged");
    expect(converged.targets[0]?.operations).toEqual([]);
    expect(session.mutationCalls()).toHaveLength(mutationsAfterRecovery);
  });
});

const CURRENT_MAIN_SELECTION_CALLS = [
  `inspect:${CURRENT_MAIN_V3_CANONICAL_REF}`,
  `inspect:${CURRENT_MAIN_V3_CANONICAL_REF}`,
  `read-at:${CURRENT_MAIN_V3_RECORD_PATH}`,
  "ancestry",
  "inspect:refs/tags/agent-plugins-v1",
  `read-at:${CURRENT_MAIN_V3_RELEASE_INPUT_PATH}`,
  `inspect:${CURRENT_MAIN_V3_CANONICAL_REF}`,
] as const;

const COMPLETE_CHANNEL_SELECTION_CALLS = [
  ...CURRENT_MAIN_SELECTION_CALLS,
  "inspect:refs/tags/agent-plugins-v1",
  "read-tree",
  "read-blob",
  "read-blob",
  "read-blob",
  "read-blobs",
  "inspect:refs/tags/agent-plugins-v1",
] as const;

function countCompleteCurrentMainSelections(calls: readonly string[]): number {
  return countOrderedSelections(calls, CURRENT_MAIN_SELECTION_CALLS);
}

function countCompleteChannelSelections(calls: readonly string[]): number {
  return countOrderedSelections(
    calls.map((call) => (call.startsWith("read-blob:") ? "read-blob" : call)),
    COMPLETE_CHANNEL_SELECTION_CALLS
  );
}

function countOrderedSelections(
  calls: readonly string[],
  expectedCalls: readonly string[]
): number {
  let count = 0;
  for (let index = 0; index <= calls.length - expectedCalls.length; index += 1) {
    if (expectedCalls.every((expected, offset) => calls[index + offset] === expected)) {
      count += 1;
    }
  }
  return count;
}
