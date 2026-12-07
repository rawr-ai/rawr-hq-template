import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  selectedContentWithMcp,
  wrongRepositoryChannelRequest,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

describe("provider status and preflight", () => {
  it("reports drift without invoking a native mutation", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    const nativeProviders = new FakeNativeProviders([session]);
    const { client } = createProviderLifecycleClient(content, nativeProviders);
    const result = await client.providers.status(channelRequest, testInvocation);
    expect(result.classification).toBe("Drifted");
    expect(result.targets[0]?.classification).toBe("Drifted");
    expect(result.targets[0]?.operations).toEqual([]);
    expect(nativeProviders.acquisitionCalls).toEqual(["codex:/tmp/codex-home"]);
    expect(session.mutationCalls()).toEqual([]);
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

    const result = await client.providers.status(wrongRepositoryChannelRequest, testInvocation);

    expect(result.classification).toBe("Blocked");
    expect(resourceCalls).toEqual(["inspect:refs/heads/main"]);
    expect(nativeProviders.acquisitionCalls).toEqual([]);
    expect(session.calls).toEqual([]);
  });

  it("reports when Codex user-scope MCP shadows a bundled server", async () => {
    const content = selectedContentWithMcp(["connections"], {
      connections: { example: { url: "https://mcp.example.test/" } },
    });
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["connections"],
      mcpServers: [
        {
          name: "example",
          transport: "http",
          url: "https://user-mcp.example.test/",
          enabled: true,
        },
      ],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.status(channelRequest, testInvocation);

    expect(result.classification).toBe("Converged");
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "RuntimeCapabilityShadowed",
        runtimeConflict: {
          surface: "mcp",
          name: "example",
          selectedSelector: "connections@rawr-hq",
          contender: { kind: "host-mcp" },
          effectiveEnabledAfterSync: { selected: true, contender: true },
        },
      })
    );
    expect(session.inventoryOptionsCalls).toEqual([
      {
        observeMcpServers: true,
        observePluginConfigForMarketplace: "rawr-hq",
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
      },
    ]);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("requests one bounded native file batch per selected member", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const result = await client.providers.status(channelRequest, testInvocation);

    expect(result.classification).toBe("Converged");
    expect(session.calls.filter((call) => call.startsWith("read-batch:"))).toHaveLength(1);
    expect(session.fileReadRequests[0]).toEqual({
      selector: "cognition@rawr-hq",
      verifyCompleteTree: true,
      files: content.members[0]?.manifest.map((file) => ({
        relativePath: file.path,
        maxBytes: file.byteLength,
        mode: file.mode === 0o755 ? "0755" : "0644",
      })),
    });
  });

  it("converges Claude when its observable marketplace revision matches the selected tag", async () => {
    const content = selectedContent();
    const target = { provider: "claude" as const, home: "/tmp/claude-home" };
    const session = fakeNativeSession({
      target,
      content,
      installed: ["cognition"],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.status(
      { ...channelRequest, targets: [target] },
      testInvocation
    );

    expect(result.classification).toBe("Converged");
    expect(result.targets[0]?.operations).toEqual([]);
  });

  it("keeps Claude-only status converged when .mcp.json has a 300-char or empty server key and surfaces bounded invalid-config facts on Antigravity", async () => {
    const content = selectedContentWithMcp(["cognition"], {
      cognition: {
        "": { url: "https://mcp.linear.app/mcp" },
        [`${"m".repeat(300)}`]: { url: "https://mcp.linear.app/mcp" },
        linear: { type: "http", url: "https://mcp.linear.app/mcp" },
      },
    });
    const claudeTarget = { provider: "claude" as const, home: "/tmp/claude-home" };
    const antigravityTarget = {
      provider: "antigravity" as const,
      home: "/private/tmp/antigravity-home",
    };
    const claudeSession = fakeNativeSession({
      target: claudeTarget,
      content,
      installed: ["cognition"],
    });
    const antigravitySession = fakeNativeSession({
      target: antigravityTarget,
      content,
      installed: ["cognition"],
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([claudeSession, antigravitySession])
    );

    const claudeOnly = await client.providers.status(
      { ...channelRequest, targets: [claudeTarget] },
      testInvocation
    );
    expect(claudeOnly.classification).toBe("Converged");
    expect(claudeOnly.issues).toEqual([
      expect.objectContaining({
        code: "RuntimeCapabilityUnobserved",
        pluginId: "cognition",
        detail: expect.stringContaining("Unobserved MCP server configuration in .mcp.json"),
      }),
    ]);
    expect(claudeOnly.targets[0]?.issues).toEqual(claudeOnly.issues);
    expect(claudeOnly.targets[0]?.facts.filter((fact) => fact.kind === "mcp-omitted")).toEqual([]);

    const antigravityOnly = await client.providers.status(
      { ...channelRequest, targets: [antigravityTarget] },
      testInvocation
    );
    expect(antigravityOnly.classification).toBe("Converged");
    expect(antigravityOnly.issues).toEqual([]);
    expect(antigravityOnly.targets[0]?.facts.filter((fact) => fact.kind === "mcp-omitted")).toEqual(
      [
        expect.objectContaining({
          kind: "mcp-omitted",
          pluginId: "cognition",
          name: "",
          reason: "invalid-config",
        }),
        expect.objectContaining({
          kind: "mcp-omitted",
          pluginId: "cognition",
          name: "m".repeat(256),
          reason: "invalid-config",
        }),
      ]
    );
  });

  it("converges Antigravity over projected files, surfaces non-blocking mcp-omitted facts, preserves unrelated uppercase plugins, and blocks whole-tree or case-colliding foreign installs", async () => {
    const content = selectedContentWithMcp(["cognition"], {
      cognition: {
        loopback: { url: "http://127.0.0.1:8096/mcp" },
        sseLegacy: { type: "sse", url: "https://sse.example.com/events" },
        tokenGated: { url: "https://${API_HOST:-}/mcp" },
        linear: { type: "http", url: "https://mcp.linear.app/mcp" },
      },
    });
    const target = { provider: "antigravity" as const, home: "/private/tmp/antigravity-home" };
    const session = fakeNativeSession({
      target,
      content,
      installed: ["cognition"],
    });
    session.setForeignPlugin("MyPlugin", "antigravity-marketplace", true);
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const converged = await client.providers.status(
      { ...channelRequest, targets: [target] },
      testInvocation
    );

    expect(converged.classification).toBe("Converged");
    expect(converged.targets[0]?.operations).toEqual([]);
    expect(converged.targets[0]?.facts.filter((fact) => fact.kind === "mcp-omitted")).toEqual([
      expect.objectContaining({
        kind: "mcp-omitted",
        pluginId: "cognition",
        name: "loopback",
        reason: "non-remote-https-url",
      }),
      expect.objectContaining({
        kind: "mcp-omitted",
        pluginId: "cognition",
        name: "sseLegacy",
        reason: "unsupported-transport",
      }),
      expect.objectContaining({
        kind: "mcp-omitted",
        pluginId: "cognition",
        name: "tokenGated",
        reason: "requires-variables",
      }),
    ]);
    expect(session.fileReadRequests[0]?.files.map((file) => file.relativePath)).toEqual([
      "mcp_config.json",
      "plugin.json",
      "skills/cognition/SKILL.md",
      "skills/cognition/references/guide.md",
    ]);

    // Modifying an inner skill file without changing plugin.json breaks the whole-tree SHA-256
    // against `.habitat-plugin-ledger.json`, flipping attribution to foreign `antigravity-marketplace`!
    session.setPluginFile(
      "cognition",
      "skills/cognition/SKILL.md",
      new TextEncoder().encode("# locally modified skill\n")
    );
    const modifiedSkillBlocked = await client.providers.status(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(modifiedSkillBlocked.classification).toBe("Blocked");
    expect(modifiedSkillBlocked.issues).toContainEqual(
      expect.objectContaining({
        code: "PluginCollision",
        pluginId: "cognition",
      })
    );

    // Case-colliding foreign plugin (`Cognition`) on Antigravity's flat plugin directory also blocks!
    const caseCollisionSession = fakeNativeSession({
      target,
      content,
      installed: [],
    });
    caseCollisionSession.setForeignPlugin("Cognition", "antigravity-marketplace", true);
    const caseCollisionClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([caseCollisionSession])
    ).client;
    const caseCollisionBlocked = await caseCollisionClient.providers.status(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(caseCollisionBlocked.classification).toBe("Blocked");
    expect(caseCollisionBlocked.issues).toContainEqual(
      expect.objectContaining({
        code: "PluginCollision",
        pluginId: "cognition",
      })
    );

    session.setForeignPlugin("cognition", "imported-claude-code", true);
    const importedBlocked = await client.providers.status(
      { ...channelRequest, targets: [target] },
      testInvocation
    );
    expect(importedBlocked.classification).toBe("Blocked");
    expect(importedBlocked.issues).toContainEqual(
      expect.objectContaining({
        code: "PluginCollision",
        pluginId: "cognition",
      })
    );
  });

  it("blocks every target before mutation when any target has an ownership collision", async () => {
    const content = selectedContent();
    const targets = [
      channelRequest.targets[0],
      { provider: "claude" as const, home: "/tmp/claude-home" },
    ] as const;
    const first = fakeNativeSession({ target: targets[0], content, marketplace: "absent" });
    const second = fakeNativeSession({
      target: targets[1],
      content,
      marketplace: "unrelated",
    });
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([first, second])
    );
    const result = await client.providers.sync({ ...channelRequest, targets }, testInvocation);
    expect(result.classification).toBe("Blocked");
    expect(result.targets.map((target) => target.classification)).toEqual(["Blocked", "Blocked"]);
    expect(result.issues.some((issue) => issue.code === "MarketplaceCollision")).toBe(true);
    expect(resourceCalls.filter((call) => call === "read-tree")).toHaveLength(1);
    expect(first.mutationCalls()).toEqual([]);
    expect(second.mutationCalls()).toEqual([]);
  });

  it("canonicalizes target order independently of caller order", async () => {
    const content = selectedContent();
    const targets = [
      channelRequest.targets[0],
      { provider: "claude" as const, home: "/tmp/claude-home" },
    ] as const;
    const forwardSessions = targets.map((target) =>
      fakeNativeSession({ target, content, installed: ["cognition"] })
    );
    const reverseSessions = targets.map((target) =>
      fakeNativeSession({ target, content, installed: ["cognition"] })
    );
    const forwardClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders(forwardSessions)
    ).client;
    const reverseClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders(reverseSessions)
    ).client;
    const forward = await forwardClient.providers.status(
      { ...channelRequest, targets },
      testInvocation
    );
    const reverse = await reverseClient.providers.status(
      { ...channelRequest, targets: [targets[1], targets[0]] },
      testInvocation
    );

    expect(reverse).toEqual(forward);
    expect(forward.targets.map((target) => target.target.provider)).toEqual(["claude", "codex"]);
  });

  it("classifies operational preflight failure as failed without mutating another target", async () => {
    const content = selectedContent();
    const targets = [
      channelRequest.targets[0],
      { provider: "claude" as const, home: "/tmp/claude-home" },
    ] as const;
    const codex = fakeNativeSession({ target: targets[0], content });
    const claude = fakeNativeSession({ target: targets[1], content });
    codex.inventoryFailureCount = 1;
    const { client, resourceCalls } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([codex, claude])
    );
    const result = await client.providers.sync({ ...channelRequest, targets }, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.targets.map((target) => target.classification)).toEqual([
      "NotAttempted",
      "Failed",
    ]);
    expect(result.issues.some((issue) => issue.code === "TargetUnavailable")).toBe(true);
    expect(resourceCalls.filter((call) => call === "read-tree")).toHaveLength(1);
    expect(codex.mutationCalls()).toEqual([]);
    expect(claude.mutationCalls()).toEqual([]);
  });

  it("classifies a typed capability probe failure without mutating", async () => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      marketplace: "absent",
    });
    session.probeFailure = true;
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.status(channelRequest, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      issues: [expect.objectContaining({ code: "TargetUnavailable" })],
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it.each([
    { kind: "capabilities" as const, issue: "TargetUnavailable" },
    { kind: "inventory" as const, issue: "TargetUnavailable" },
    { kind: "files" as const, issue: "NativeObservationFailed" },
  ])("rejects malformed native $kind facts through TypeBox", async ({ kind, issue }) => {
    const content = selectedContent();
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      installed: ["cognition"],
    });
    switch (kind) {
      case "capabilities":
        session.malformedCapabilities = true;
        break;
      case "inventory":
        session.malformedInventory = true;
        break;
      case "files":
        session.malformedFileBatch = true;
        break;
    }
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const result = await client.providers.status(channelRequest, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.targets[0]).toMatchObject({
      classification: "Failed",
      issues: expect.arrayContaining([expect.objectContaining({ code: issue })]),
    });
    expect(session.mutationCalls()).toEqual([]);
  });

  it("refuses a known disabled Codex member before another target mutates", async () => {
    const content = selectedContent();
    const targets = [
      channelRequest.targets[0],
      { provider: "claude" as const, home: "/tmp/claude-home" },
    ] as const;
    const codex = fakeNativeSession({
      target: targets[0],
      content,
      installed: ["cognition"],
    });
    const claude = fakeNativeSession({ target: targets[1], content });
    codex.setPluginEnabled("cognition", false);
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([codex, claude])
    );
    const result = await client.providers.sync({ ...channelRequest, targets }, testInvocation);

    expect(result.classification).toBe("Failed");
    expect(result.targets.map((target) => target.classification)).toEqual([
      "NotAttempted",
      "Failed",
    ]);
    expect(result.issues.some((issue) => issue.code === "CapabilityMissing")).toBe(true);
    expect(codex.mutationCalls()).toEqual([]);
    expect(claude.mutationCalls()).toEqual([]);
  });

  it("propagates Provider interruption through native inspection and runs its finalizer", async () => {
    const content = selectedContent();
    const started = Promise.withResolvers<void>();
    let finalized = false;
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      probeOverride: () =>
        Effect.sync(() => started.resolve()).pipe(
          Effect.andThen(Effect.never),
          Effect.ensuring(
            Effect.sync(() => {
              finalized = true;
            })
          )
        ),
    });
    const controller = new AbortController();
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));
    const operation = client.providers.sync(channelRequest, {
      ...testInvocation,
      signal: controller.signal,
    });

    await started.promise;
    controller.abort();
    await expect(operation).rejects.toBeDefined();
    expect(finalized).toBe(true);
    expect(session.mutationCalls()).toEqual([]);
  });

  it("propagates a native provider defect instead of classifying it as target unavailability", async () => {
    const content = selectedContent();
    const defect = new Error("native provider defect");
    const session = fakeNativeSession({
      target: channelRequest.targets[0],
      content,
      probeOverride: () => Effect.die(defect),
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    await expect(client.providers.status(channelRequest, testInvocation)).rejects.toBe(defect);
    expect(session.mutationCalls()).toEqual([]);
  });
});
