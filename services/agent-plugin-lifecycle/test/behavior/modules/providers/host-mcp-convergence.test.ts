import { describe, expect, it } from "vitest";
import {
  channelRequest,
  createProviderLifecycleClient,
  FakeNativeProviders,
  fakeNativeSession,
  selectedContent,
  selectedContentWithHostMcp,
  testRequest,
} from "../../../support/modules/providers/fixture";
import { testInvocation } from "../../../support/service/client";

const PRIVATE_DISPOSABLE_ROOT = "/private/tmp/rawr-provider-test";
const PRIVATE_DISPOSABLE_MARKETPLACE_ROOT = `${PRIVATE_DISPOSABLE_ROOT}/.rawr-agent-plugin-marketplace`;
const PRIVATE_CHANNEL_REQUEST = Object.freeze({
  ...channelRequest,
  locator: Object.freeze({
    ...channelRequest.locator,
    workspacePath: "/private/tmp/personal-content",
  }),
  targets: Object.freeze([
    Object.freeze({ provider: "codex" as const, home: "/private/tmp/codex-home" }),
  ]),
});
const PRIVATE_TEST_REQUEST = Object.freeze({
  ...testRequest,
  contentWorkspace: Object.freeze({
    ...testRequest.contentWorkspace,
    locator: "/private/tmp/personal-content",
  }),
  disposableRoot: PRIVATE_DISPOSABLE_ROOT,
  targets: Object.freeze([
    Object.freeze({
      provider: "codex" as const,
      home: `${PRIVATE_DISPOSABLE_ROOT}/codex-home`,
    }),
  ]),
});

describe("host-scoped HTTP MCP convergence", () => {
  it("converges loopback HTTP MCP servers from package.json across Claude (.claude home) and Codex and repeats with zero mutations", async () => {
    const content = selectedContentWithHostMcp(["agent-bus", "cognition"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
          "ipv6-bus": { type: "http", url: "http://[::1]:8097/mcp" },
          "local-bus": { type: "http", url: "http://localhost:8098/mcp" },
        },
      },
    });
    const targets = [
      { provider: "claude" as const, home: "/private/tmp/user/.claude" },
      { provider: "codex" as const, home: "/private/tmp/codex-home" },
    ] as const;
    const claude = fakeNativeSession({
      target: targets[0],
      content,
      marketplace: "absent",
      mcpServers: [
        {
          name: "foreign-stdio",
          transport: "other",
          url: null,
          enabled: null,
        },
      ],
    });
    const codex = fakeNativeSession({
      target: targets[1],
      content,
      marketplace: "absent",
      mcpServers: [
        {
          name: "foreign-http",
          transport: "http",
          url: "http://127.0.0.1:4111/mcp",
          enabled: true,
        },
      ],
    });
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([claude, codex])
    );

    const statusBefore = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(statusBefore.classification).toBe("Drifted");
    expect(statusBefore.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "McpServerMissing", pluginId: "agent-bus" }),
      ])
    );
    expect(claude.mutationCalls()).toEqual([]);
    expect(codex.mutationCalls()).toEqual([]);

    const synced = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(synced.classification).toBe("Changed");
    expect(synced.targets[0]?.operations).toEqual(
      expect.arrayContaining([
        { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8096/mcp" },
        { kind: "mcp-added", name: "ipv6-bus", url: "http://[::1]:8097/mcp" },
        { kind: "mcp-added", name: "local-bus", url: "http://localhost:8098/mcp" },
      ])
    );
    expect(synced.targets[0]?.facts).toEqual(
      expect.arrayContaining([
        {
          kind: "mcp-configured",
          subject: "agent-bus",
          detail: "http://127.0.0.1:8096/mcp",
        },
        {
          kind: "mcp-configured",
          subject: "ipv6-bus",
          detail: "http://[::1]:8097/mcp",
        },
        {
          kind: "mcp-configured",
          subject: "local-bus",
          detail: "http://localhost:8098/mcp",
        },
      ])
    );
    expect(claude.managedMcpServers()).toEqual([
      {
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      },
      {
        name: "ipv6-bus",
        url: "http://[::1]:8097/mcp",
        ownerPluginId: "agent-bus",
      },
      {
        name: "local-bus",
        url: "http://localhost:8098/mcp",
        ownerPluginId: "agent-bus",
      },
    ]);
    expect(claude.mcpServers()).toEqual(
      expect.arrayContaining([
        {
          name: "foreign-stdio",
          transport: "other",
          url: null,
          enabled: null,
        },
      ])
    );
    expect(codex.mcpServers()).toEqual(
      expect.arrayContaining([
        {
          name: "foreign-http",
          transport: "http",
          url: "http://127.0.0.1:4111/mcp",
          enabled: true,
        },
      ])
    );

    const claudeMutations = claude.mutationCalls().length;
    const codexMutations = codex.mutationCalls().length;
    const repeatSync = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(repeatSync.classification).toBe("Converged");
    expect(repeatSync.targets.flatMap((target) => target.operations)).toEqual([]);
    expect(claude.mutationCalls()).toHaveLength(claudeMutations);
    expect(codex.mutationCalls()).toHaveLength(codexMutations);

    const statusAfter = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(statusAfter.classification).toBe("Converged");
  });

  it("blocks duplicate, port-80, and manifest-colliding hostMcpServers across status, sync, and test before native mutation", async () => {
    const duplicated = selectedContentWithHostMcp(
      ["agent-bus", "docs"],
      {
        "agent-bus": {
          hostMcpServers: {
            "shared-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
          },
        },
        docs: {
          hostMcpServers: {
            "shared-bus": { type: "http", url: "http://127.0.0.1:8097/mcp" },
          },
        },
      },
      { kind: "local", root: PRIVATE_DISPOSABLE_MARKETPLACE_ROOT },
      "complete-set"
    );
    const port80 = selectedContentWithHostMcp(
      ["agent-bus"],
      {
        "agent-bus": {
          hostMcpServers: {
            "agent-bus": { type: "http", url: "http://127.0.0.1:80/mcp" },
          },
        },
      },
      { kind: "local", root: PRIVATE_DISPOSABLE_MARKETPLACE_ROOT },
      "complete-set"
    );
    const manifestColliding = selectedContentWithHostMcp(
      ["agent-bus"],
      {
        "agent-bus": {
          hostMcpServers: {
            "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
          },
          mcpJson: {
            mcpServers: {
              "agent-bus": { command: "node", args: ["server.js"] },
            },
          },
        },
      },
      { kind: "local", root: PRIVATE_DISPOSABLE_MARKETPLACE_ROOT },
      "complete-set"
    );

    for (const [invalidContent, expectedPluginId] of [
      [duplicated, "docs"],
      [port80, "agent-bus"],
      [manifestColliding, "agent-bus"],
    ] as const) {
      const nativeProviders = new FakeNativeProviders([]);
      const { client, materializationCalls } = createProviderLifecycleClient(
        invalidContent,
        nativeProviders
      );

      const statusResult = await client.providers.status(PRIVATE_CHANNEL_REQUEST, testInvocation);
      expect(statusResult.classification).toBe("Blocked");
      expect(statusResult.issues).toEqual([
        expect.objectContaining({ code: "DesiredContentInvalid", pluginId: expectedPluginId }),
      ]);

      const syncResult = await client.providers.sync(PRIVATE_CHANNEL_REQUEST, testInvocation);
      expect(syncResult.classification).toBe("Blocked");
      expect(syncResult.issues).toEqual([
        expect.objectContaining({ code: "DesiredContentInvalid", pluginId: expectedPluginId }),
      ]);

      const testResult = await client.providers.test(PRIVATE_TEST_REQUEST, testInvocation);
      expect(testResult.classification).toBe("Blocked");
      expect(testResult.targets[0]?.classification).toBe("Blocked");
      expect(testResult.issues).toEqual([
        expect.objectContaining({ code: "DesiredContentInvalid", pluginId: expectedPluginId }),
      ]);
      expect(nativeProviders.acquisitionCalls).toEqual([]);
      expect(materializationCalls).toEqual([]);
    }
  });

  it("B1 + D: blocks foreign same-name loopback, disabled, non-HTTP, and non-loopback HTTPS entries even when ownerPluginId is installed, and never deletes pre-existing exact-URL foreign entries", async () => {
    const content = selectedContentWithHostMcp(["agent-bus", "cognition"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
    });
    const targets = [
      { provider: "claude" as const, home: "/private/tmp/claude-foreign-port" },
      { provider: "codex" as const, home: "/private/tmp/codex-https-collision" },
    ] as const;

    // Owner plugin `agent-bus` IS already installed from an earlier MCP-less release (`managedMcpServers: []`),
    // while the user has their own hand-added `agent-bus` at :9000 on Claude and an HTTPS remote URL on Codex.
    const foreignPortSession = fakeNativeSession({
      target: targets[0],
      content,
      installed: ["agent-bus", "cognition"],
      managedMcpServers: [],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:9000/mcp",
          enabled: null,
        },
      ],
    });
    const httpsCollisionSession = fakeNativeSession({
      target: targets[1],
      content,
      installed: ["agent-bus", "cognition"],
      managedMcpServers: [],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "https://mcp.example.com/mcp",
          enabled: true,
        },
      ],
    });
    httpsCollisionSession.setForeignPlugin("agent-bus", "independent", true);
    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([foreignPortSession, httpsCollisionSession])
    );

    const statusBlocked = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(statusBlocked.classification).toBe("Blocked");
    expect(statusBlocked.targets.map((target) => target.classification)).toEqual([
      "Blocked",
      "Blocked",
    ]);
    expect(
      statusBlocked.issues.filter((issue) => issue.code === "McpServerCollision")
    ).toHaveLength(2);

    const preview = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets, dryRun: true },
      testInvocation
    );
    expect(preview).toMatchObject({
      classification: "Blocked",
      dryRun: true,
      targets: [
        { classification: "Blocked", operations: [], plannedSteps: [] },
        { classification: "Blocked", operations: [], plannedSteps: [] },
      ],
    });
    expect(preview.issues.filter((issue) => issue.code === "McpServerCollision")).toHaveLength(2);
    expect(preview.issues.some((issue) => issue.code === "PluginCollision")).toBe(false);

    const syncBlocked = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(syncBlocked.classification).toBe("Blocked");
    expect(foreignPortSession.mutationCalls()).toEqual([]);
    expect(httpsCollisionSession.mutationCalls()).toEqual([]);
    expect(foreignPortSession.mcpServers()).toEqual([
      {
        name: "agent-bus",
        transport: "http",
        url: "http://127.0.0.1:9000/mcp",
        enabled: null,
      },
    ]);

    // Pre-existing exact-URL foreign entry (:8096, not in ledger) converges with zero MCP mutations
    // without ledger adoption, and is NOT deleted when `agent-bus` is later omitted!
    const exactForeignTarget = {
      provider: "codex" as const,
      home: "/private/tmp/codex-exact-foreign",
    };
    const exactForeignSession = fakeNativeSession({
      target: exactForeignTarget,
      content,
      installed: ["agent-bus", "cognition"],
      managedMcpServers: [],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: true,
        },
      ],
    });
    const exactClient = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([exactForeignSession])
    );
    const exactSync = await exactClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [exactForeignTarget] },
      testInvocation
    );
    expect(exactSync.classification).toBe("Converged");
    expect(exactForeignSession.mutationCalls()).toEqual([]);
    expect(exactForeignSession.managedMcpServers()).toEqual([]);

    const omittedContent = selectedContent(["cognition"]);
    const afterOmissionSession = fakeNativeSession({
      target: exactForeignTarget,
      content: omittedContent,
      installed: ["cognition"],
      omitted: ["agent-bus"],
      managedMcpServers: exactForeignSession.managedMcpServers(),
      mcpServers: exactForeignSession.mcpServers(),
    });
    const omissionClient = createProviderLifecycleClient(
      omittedContent,
      new FakeNativeProviders([afterOmissionSession])
    );
    const omissionSync = await omissionClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [exactForeignTarget] },
      testInvocation
    );
    expect(omissionSync.classification).toBe("Changed");
    expect(omissionSync.targets[0]?.operations).toEqual([
      { kind: "plugin-removed", selector: "agent-bus@rawr-hq" },
    ]);
    expect(afterOmissionSession.mcpServers()).toEqual([
      {
        name: "agent-bus",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: true,
      },
    ]);
  });

  it("B2: retires dropped or renamed MCP servers when a selected plugin updates from v1 to v2", async () => {
    const v2Content = selectedContentWithHostMcp(["agent-bus"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus-v2": { type: "http", url: "http://127.0.0.1:8097/mcp" },
        },
      },
    });
    const target = { provider: "codex" as const, home: "/private/tmp/codex-rename" };
    const session = fakeNativeSession({
      target,
      content: v2Content,
      installed: ["agent-bus"],
      staleFiles: ["agent-bus"],
      managedMcpServers: [
        {
          name: "agent-bus-v1",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus-v1",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: true,
        },
      ],
    });
    const { client } = createProviderLifecycleClient(v2Content, new FakeNativeProviders([session]));

    const statusBefore = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(statusBefore.classification).toBe("Drifted");
    expect(statusBefore.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "McpServerMissing", pluginId: "agent-bus" }),
        expect.objectContaining({ code: "OmittedMcpServerPresent", pluginId: "agent-bus" }),
      ])
    );

    const synced = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(synced.classification).toBe("Changed");
    expect(synced.targets[0]?.operations).toEqual([
      { kind: "marketplace-removed", identity: "rawr-hq" },
      { kind: "marketplace-added", identity: "rawr-hq" },
      { kind: "plugin-removed", selector: "agent-bus@rawr-hq" },
      { kind: "plugin-installed", selector: "agent-bus@rawr-hq" },
      { kind: "mcp-added", name: "agent-bus-v2", url: "http://127.0.0.1:8097/mcp" },
      { kind: "mcp-removed", name: "agent-bus-v1" },
    ]);
    expect(synced.targets[0]?.facts).toEqual(
      expect.arrayContaining([
        {
          kind: "mcp-configured",
          subject: "agent-bus-v2",
          detail: "http://127.0.0.1:8097/mcp",
        },
        {
          kind: "mcp-absent",
          subject: "agent-bus-v1",
          detail: "Host-scoped HTTP MCP server was retired.",
        },
      ])
    );
    expect(session.mcpServers()).toEqual([
      {
        name: "agent-bus-v2",
        transport: "http",
        url: "http://127.0.0.1:8097/mcp",
        enabled: true,
      },
    ]);
    expect(session.managedMcpServers()).toEqual([
      {
        name: "agent-bus-v2",
        url: "http://127.0.0.1:8097/mcp",
        ownerPluginId: "agent-bus",
      },
    ]);

    const statusAfter = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(statusAfter.classification).toBe("Converged");
  });

  it("B3: recovers owned URL drift (:8095 -> :8096) and disabled state after mid-sync plugin-install failure", async () => {
    const content = selectedContentWithHostMcp(["agent-bus"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
    });
    const targets = [
      { provider: "claude" as const, home: "/private/tmp/claude-drift" },
      { provider: "codex" as const, home: "/private/tmp/codex-disabled" },
    ] as const;

    const claude = fakeNativeSession({
      target: targets[0],
      content,
      // A previous interruption left the owned MCP entry without its plugin.
      installed: [],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8095/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8095/mcp",
          enabled: null,
        },
      ],
    });
    claude.installFailure = "command-failed";

    const codex = fakeNativeSession({
      target: targets[1],
      content,
      installed: ["agent-bus"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: false,
        },
      ],
    });

    const { client } = createProviderLifecycleClient(
      content,
      new FakeNativeProviders([claude, codex])
    );

    // A failed install must leave the existing MCP entry available for recovery.
    const failedSync = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(failedSync.classification).toBe("Failed");
    expect(failedSync.targets[0]?.classification).toBe("Failed");
    expect(failedSync.targets[0]?.operations).toEqual([]);
    expect(claude.mutationCalls()).toEqual(["mutate:plugin-install:agent-bus@rawr-hq"]);
    expect(claude.hasPlugin("agent-bus")).toBe(false);

    // Run 2: Ledger still owns `agent-bus` (:8095), so status/sync classify as McpServerDrift (NOT McpServerCollision), reinstall `agent-bus`, and repair both targets!
    const statusBetween = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(statusBetween.classification).toBe("Drifted");
    expect(statusBetween.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "PluginMissing", pluginId: "agent-bus" }),
        expect.objectContaining({ code: "McpServerDrift", pluginId: "agent-bus" }),
        expect.objectContaining({ code: "McpServerDisabled", pluginId: "agent-bus" }),
      ])
    );

    const recovered = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets },
      testInvocation
    );
    expect(recovered.classification).toBe("Changed");
    expect(recovered.targets[0]?.operations).toEqual([
      { kind: "plugin-installed", selector: "agent-bus@rawr-hq" },
      { kind: "plugin-enabled", selector: "agent-bus@rawr-hq" },
      { kind: "mcp-removed", name: "agent-bus" },
      { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8096/mcp" },
    ]);
    expect(recovered.targets[1]?.operations).toEqual([
      { kind: "mcp-removed", name: "agent-bus" },
      { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8096/mcp" },
    ]);
    expect(claude.mcpServers()).toEqual([
      {
        name: "agent-bus",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: null,
      },
    ]);
    expect(codex.mcpServers()).toEqual([
      {
        name: "agent-bus",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: true,
      },
    ]);
  });

  it("B4: re-points Claude marketplaces in place without cascade and retires omitted plugin MCP servers from the ledger even when the plugin is already gone before recovery", async () => {
    const content = selectedContentWithHostMcp(["cognition"], {
      cognition: { claudePluginJson: { name: "cognition", version: "0.0.2" } },
    });
    const target = { provider: "claude" as const, home: "/private/tmp/claude-cascade" };
    const session = fakeNativeSession({
      target,
      content,
      marketplace: "stale",
      installed: ["cognition"],
      staleFiles: ["cognition"],
      omitted: ["agent-bus"],
      cascadeRemovePluginsOnMarketplaceRemove: true,
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: null,
        },
        {
          name: "foreign-bus",
          transport: "http",
          url: "http://127.0.0.1:9100/mcp",
          enabled: null,
        },
      ],
    });
    if (session.provider !== "claude") throw new Error("Expected Claude fixture");
    session.setRegistration("cognition", "0.0.1");
    session.updateFailure = "before";
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    // The marketplace moves, then update refuses before retirement.
    const interrupted = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(interrupted.classification).toBe("Partial");
    expect(interrupted.targets[0]?.classification).toBe("Failed");
    expect(session.mutationCalls()).toEqual([
      "mutate:marketplace-add",
      "mutate:plugin-update:cognition@rawr-hq",
    ]);
    expect(session.hasPlugin("cognition")).toBe(true);
    expect(session.hasPluginObservation("agent-bus")).toBe(true);
    session.updateFailure = null;
    expect(session.mcpServers().map((entry) => entry.name)).toEqual(["agent-bus", "foreign-bus"]);

    // Simulate `agent-bus` already uninstalled before recovery; Run 2 must still retire
    // its ledger-recorded MCP entry without touching `foreign-bus`.
    session.hidePluginFromCatalog("agent-bus@rawr-hq");
    expect(session.hasPluginObservation("agent-bus")).toBe(false);

    // Run 2: Even though `agent-bus` plugin is already gone, the ledger still records `agent-bus` and retires it cleanly!
    const recovered = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(recovered.classification).toBe("Changed");
    expect(recovered.targets[0]?.operations).toEqual([
      { kind: "plugin-updated", selector: "cognition@rawr-hq" },
      { kind: "mcp-removed", name: "agent-bus" },
    ]);
    expect(recovered.targets[0]?.facts).toContainEqual({
      kind: "mcp-absent",
      subject: "agent-bus",
      detail: "Host-scoped HTTP MCP server was retired.",
    });
    expect(session.managedMcpServers()).toEqual([]);
    expect(session.mcpServers()).toEqual([
      {
        name: "foreign-bus",
        transport: "http",
        url: "http://127.0.0.1:9100/mcp",
        enabled: null,
      },
    ]);
  });

  it("C: passes observeMcpServers: false on plugin-only status/sync so foreign MCP config is skipped when ledger is empty", async () => {
    const content = selectedContent(["cognition"]);
    const target = { provider: "claude" as const, home: "/private/tmp/claude-plugin-only" };
    const session = fakeNativeSession({
      target,
      content,
      installed: ["cognition"],
      managedMcpServers: [],
      mcpServers: [
        {
          name: "foreign-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: null,
        },
      ],
    });
    const { client } = createProviderLifecycleClient(content, new FakeNativeProviders([session]));

    const statusResult = await client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(statusResult.classification).toBe("Converged");
    expect(session.inventoryOptionsCalls).toEqual([
      {
        observeMcpServers: false,
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
      },
    ]);

    const syncResult = await client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [target] },
      testInvocation
    );
    expect(syncResult.classification).toBe("Converged");
    expect(session.inventoryOptionsCalls).toEqual([
      {
        observeMcpServers: false,
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
      },
      {
        observeMcpServers: false,
        observeRuntimeCapabilities: true,
        runtimeSelectedMarketplace: "rawr-hq",
      },
    ]);
  });

  it("D: handles failed/uncertain mcp-add and mcp-remove, transfers ledger ownership across plugins, and enforces disposable .claude containment and test preservation", async () => {
    // 1. Failed and Uncertain MCP mutations (mcpAddFailure + inventoryFailureAfterMcpAdd, mcpRemoveFailure before plugin-removed)
    const addContent = selectedContentWithHostMcp(["agent-bus"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
    });
    const addTarget = { provider: "codex" as const, home: "/private/tmp/codex-mcp-failures" };
    const addSession = fakeNativeSession({
      target: addTarget,
      content: addContent,
      installed: ["agent-bus"],
    });
    addSession.mcpAddFailure = "command-failed";
    addSession.inventoryFailureAfterMcpAdd = true;
    const addClient = createProviderLifecycleClient(
      addContent,
      new FakeNativeProviders([addSession])
    );

    const uncertainAdd = await addClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [addTarget] },
      testInvocation
    );
    expect(uncertainAdd.classification).toBe("Uncertain");
    expect(uncertainAdd.targets[0]?.classification).toBe("Uncertain");
    if (uncertainAdd.targets[0]?.classification === "Uncertain") {
      expect(uncertainAdd.targets[0].attempted).toEqual({
        operation: { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8096/mcp" },
        commandPhase: "command-returned",
      });
    }

    const retireContent = selectedContent(["cognition"]);
    const retireTarget = { provider: "codex" as const, home: "/private/tmp/codex-retire-failure" };
    const retireSession = fakeNativeSession({
      target: retireTarget,
      content: retireContent,
      installed: ["cognition"],
      omitted: ["agent-bus"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: true,
        },
      ],
    });
    retireSession.mcpRemoveFailure = "command-failed";
    const retireClient = createProviderLifecycleClient(
      retireContent,
      new FakeNativeProviders([retireSession])
    );

    const failedRetire = await retireClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [retireTarget] },
      testInvocation
    );
    expect(failedRetire.classification).toBe("Failed");
    expect(failedRetire.targets[0]?.issues).toContainEqual(
      expect.objectContaining({ code: "NativeCommandFailed" })
    );
    // Omitted plugin was NOT removed yet because mcp-removed failed first, and ledger retained ownership for retry!
    expect(retireSession.hasPlugin("agent-bus")).toBe(true);
    expect(retireSession.managedMcpServers()).toHaveLength(1);

    const retriedRetire = await retireClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [retireTarget] },
      testInvocation
    );
    expect(retriedRetire.classification).toBe("Changed");
    expect(retriedRetire.targets[0]?.operations).toEqual([
      { kind: "mcp-removed", name: "agent-bus" },
      { kind: "plugin-removed", selector: "agent-bus@rawr-hq" },
    ]);

    // 2. Ownership transfer from omitted plugin `alpha` to newly selected plugin `beta`
    const transferContent = selectedContentWithHostMcp(["beta"], {
      beta: {
        hostMcpServers: {
          "shared-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
    });
    const transferTarget = { provider: "codex" as const, home: "/private/tmp/codex-transfer" };
    const transferSession = fakeNativeSession({
      target: transferTarget,
      content: transferContent,
      installed: ["beta"],
      omitted: ["alpha"],
      managedMcpServers: [
        {
          name: "shared-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "alpha",
        },
      ],
      mcpServers: [
        {
          name: "shared-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: true,
        },
      ],
    });
    const transferClient = createProviderLifecycleClient(
      transferContent,
      new FakeNativeProviders([transferSession])
    );
    const transferred = await transferClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [transferTarget] },
      testInvocation
    );
    expect(transferred.classification).toBe("Changed");
    expect(transferred.targets[0]?.operations).toEqual([
      { kind: "mcp-removed", name: "shared-bus" },
      { kind: "mcp-added", name: "shared-bus", url: "http://127.0.0.1:8096/mcp" },
      { kind: "plugin-removed", selector: "alpha@rawr-hq" },
    ]);
    expect(transferSession.managedMcpServers()).toEqual([
      {
        name: "shared-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "beta",
      },
    ]);

    // 3. Disposable `test` confirms `mcp-configured`, preserves omitted plugins/MCPs, allows `<disposableRoot>/user/.claude`, and refuses `<disposableRoot>/.claude`!
    const testContent = selectedContentWithHostMcp(
      ["agent-bus"],
      {
        "agent-bus": {
          hostMcpServers: {
            "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
          },
        },
      },
      { kind: "local", root: PRIVATE_DISPOSABLE_MARKETPLACE_ROOT },
      "complete-set"
    );
    const validDisposableClaudeTarget = {
      provider: "claude" as const,
      home: `${PRIVATE_DISPOSABLE_ROOT}/user/.claude`,
    };
    const disposableSession = fakeNativeSession({
      target: validDisposableClaudeTarget,
      content: testContent,
      installed: ["agent-bus"],
      omitted: ["legacy-bus"],
      managedMcpServers: [
        {
          name: "legacy-bus",
          url: "http://127.0.0.1:8090/mcp",
          ownerPluginId: "legacy-bus",
        },
      ],
      mcpServers: [
        {
          name: "legacy-bus",
          transport: "http",
          url: "http://127.0.0.1:8090/mcp",
          enabled: null,
        },
      ],
    });
    const disposableClient = createProviderLifecycleClient(
      testContent,
      new FakeNativeProviders([disposableSession])
    );

    const firstTest = await disposableClient.client.providers.test(
      { ...PRIVATE_TEST_REQUEST, targets: [validDisposableClaudeTarget] },
      testInvocation
    );
    expect(firstTest.classification).toBe("Changed");
    expect(firstTest.targets[0]?.operations).toEqual([
      { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8096/mcp" },
    ]);
    expect(firstTest.targets[0]?.facts).toContainEqual({
      kind: "mcp-configured",
      subject: "agent-bus",
      detail: "http://127.0.0.1:8096/mcp",
    });
    expect(disposableSession.hasPlugin("legacy-bus")).toBe(true);
    expect(disposableSession.mcpServers().map((entry) => entry.name)).toEqual([
      "agent-bus",
      "legacy-bus",
    ]);

    const mutationCount = disposableSession.mutationCalls().length;
    const secondTest = await disposableClient.client.providers.test(
      { ...PRIVATE_TEST_REQUEST, targets: [validDisposableClaudeTarget] },
      testInvocation
    );
    expect(secondTest.classification).toBe("Converged");
    expect(disposableSession.mutationCalls()).toHaveLength(mutationCount);

    const escapedClaudeTarget = {
      provider: "claude" as const,
      home: `${PRIVATE_DISPOSABLE_ROOT}/.claude`,
    };
    const escapedClient = createProviderLifecycleClient(
      testContent,
      new FakeNativeProviders([disposableSession], undefined, {
        hostUserHome: PRIVATE_DISPOSABLE_ROOT,
      })
    );
    const escapedTest = await escapedClient.client.providers.test(
      { ...PRIVATE_TEST_REQUEST, targets: [escapedClaudeTarget] },
      testInvocation
    );
    expect(escapedTest.classification).toBe("Failed");
    expect(escapedTest.issues).toContainEqual(
      expect.objectContaining({
        code: "TargetUnavailable",
        detail: expect.stringContaining("OutsideDisposableRoot"),
      })
    );
  });

  it("R1 + R2 + Minor #2: requires URL-bound HTTP ledger ownership on desired and retired servers, rolls back failed mcp-add, and scopes test MCP config reads to relevantOwnerPluginIds", async () => {
    // 1. R1 Desired server user-repoint (:9000 on Claude, stdio transport: "other" on Codex while ledger holds :8095) -> Blocked!
    const desiredContent = selectedContentWithHostMcp(["agent-bus"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
    });
    const desiredTargets = [
      { provider: "claude" as const, home: "/private/tmp/claude-repointed-desired" },
      { provider: "codex" as const, home: "/private/tmp/codex-stdio-desired" },
    ] as const;
    const claudeRepointed = fakeNativeSession({
      target: desiredTargets[0],
      content: desiredContent,
      installed: ["agent-bus"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8095/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:9000/mcp",
          enabled: null,
        },
      ],
    });
    const codexStdioDesired = fakeNativeSession({
      target: desiredTargets[1],
      content: desiredContent,
      installed: ["agent-bus"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8095/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "other",
          url: null,
          enabled: true,
        },
      ],
    });
    const desiredClient = createProviderLifecycleClient(
      desiredContent,
      new FakeNativeProviders([claudeRepointed, codexStdioDesired])
    );
    const desiredStatus = await desiredClient.client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: desiredTargets },
      testInvocation
    );
    expect(desiredStatus.classification).toBe("Blocked");
    expect(
      desiredStatus.issues.filter((issue) => issue.code === "McpServerCollision")
    ).toHaveLength(2);
    const desiredSync = await desiredClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: desiredTargets },
      testInvocation
    );
    expect(desiredSync.classification).toBe("Blocked");
    expect(claudeRepointed.mutationCalls()).toEqual([]);
    expect(codexStdioDesired.mutationCalls()).toEqual([]);

    // 2. R1 Stale/renamed & omitted ledger records replaced by user (:9000 or stdio transport: "other") -> Blocked!
    const renamedContent = selectedContentWithHostMcp(["agent-bus"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus-v2": { type: "http", url: "http://127.0.0.1:8097/mcp" },
        },
      },
    });
    const renamedTarget = { provider: "codex" as const, home: "/private/tmp/codex-renamed-stdio" };
    const renamedStdioSession = fakeNativeSession({
      target: renamedTarget,
      content: renamedContent,
      installed: ["agent-bus"],
      managedMcpServers: [
        {
          name: "agent-bus-v1",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus-v1",
          transport: "other",
          url: null,
          enabled: true,
        },
      ],
    });
    const renamedClient = createProviderLifecycleClient(
      renamedContent,
      new FakeNativeProviders([renamedStdioSession])
    );
    const renamedStatus = await renamedClient.client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [renamedTarget] },
      testInvocation
    );
    expect(renamedStatus.classification).toBe("Blocked");
    expect(renamedStatus.issues).toContainEqual(
      expect.objectContaining({ code: "McpServerCollision", pluginId: "agent-bus" })
    );
    const renamedSync = await renamedClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [renamedTarget] },
      testInvocation
    );
    expect(renamedSync.classification).toBe("Blocked");
    expect(renamedStdioSession.mutationCalls()).toEqual([]);
    expect(renamedStdioSession.mcpServers()).toEqual([
      {
        name: "agent-bus-v1",
        transport: "other",
        url: null,
        enabled: true,
      },
    ]);

    const omittedContent = selectedContent(["cognition"]);
    const omittedTargets = [
      { provider: "claude" as const, home: "/private/tmp/claude-omitted-repoint" },
      { provider: "codex" as const, home: "/private/tmp/codex-omitted-stdio" },
    ] as const;
    const claudeOmittedRepoint = fakeNativeSession({
      target: omittedTargets[0],
      content: omittedContent,
      installed: ["cognition"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:9000/mcp",
          enabled: null,
        },
      ],
    });
    const codexOmittedStdio = fakeNativeSession({
      target: omittedTargets[1],
      content: omittedContent,
      installed: ["cognition"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "other",
          url: null,
          enabled: true,
        },
      ],
    });
    const omittedClient = createProviderLifecycleClient(
      omittedContent,
      new FakeNativeProviders([claudeOmittedRepoint, codexOmittedStdio])
    );
    const omittedSync = await omittedClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: omittedTargets },
      testInvocation
    );
    expect(omittedSync.classification).toBe("Blocked");
    expect(claudeOmittedRepoint.mutationCalls()).toEqual([]);
    expect(codexOmittedStdio.mutationCalls()).toEqual([]);

    // Orphan ledger record (`live === undefined`) prunes cleanly without error!
    const orphanTarget = { provider: "codex" as const, home: "/private/tmp/codex-orphan-ledger" };
    const orphanSession = fakeNativeSession({
      target: orphanTarget,
      content: omittedContent,
      installed: ["cognition"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
      mcpServers: [],
    });
    const orphanClient = createProviderLifecycleClient(
      omittedContent,
      new FakeNativeProviders([orphanSession])
    );
    const orphanSync = await orphanClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [orphanTarget] },
      testInvocation
    );
    expect(orphanSync.classification).toBe("Changed");
    expect(orphanSync.targets[0]?.operations).toEqual([{ kind: "mcp-removed", name: "agent-bus" }]);
    expect(orphanSession.managedMcpServers()).toEqual([]);

    // 3. R2: Failed `mcp-add` rolls back write-ahead ledger entry so later hand-added :9000 triggers McpServerCollision!
    const rollbackTarget = { provider: "codex" as const, home: "/private/tmp/codex-add-rollback" };
    const rollbackSession = fakeNativeSession({
      target: rollbackTarget,
      content: desiredContent,
      installed: ["agent-bus"],
    });
    rollbackSession.mcpAddFailure = "command-failed";
    const rollbackClient = createProviderLifecycleClient(
      desiredContent,
      new FakeNativeProviders([rollbackSession])
    );
    const failedAddSync = await rollbackClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [rollbackTarget] },
      testInvocation
    );
    expect(failedAddSync.classification).toBe("Failed");
    expect(rollbackSession.managedMcpServers()).toEqual([]);

    rollbackSession.setMcpServer({
      name: "agent-bus",
      transport: "http",
      url: "http://127.0.0.1:9000/mcp",
      enabled: true,
    });
    const afterHandAddStatus = await rollbackClient.client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [rollbackTarget] },
      testInvocation
    );
    expect(afterHandAddStatus.classification).toBe("Blocked");
    expect(afterHandAddStatus.issues).toEqual([
      expect.objectContaining({ code: "McpServerCollision", pluginId: "agent-bus" }),
    ]);

    // 4. Minor #2: Disposable `test` passes `relevantOwnerPluginIds` and skips broken MCP config when testing unrelated plugin `docs`!
    const docsTestContent = selectedContent(
      ["docs"],
      { kind: "local", root: PRIVATE_DISPOSABLE_MARKETPLACE_ROOT },
      "targeted"
    );
    const docsTestTarget = {
      provider: "claude" as const,
      home: `${PRIVATE_DISPOSABLE_ROOT}/claude-docs-only`,
    };
    const docsTestSession = fakeNativeSession({
      target: docsTestTarget,
      content: docsTestContent,
      installed: ["docs"],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    });
    docsTestSession.mcpConfigFailure = true;
    const docsTestClient = createProviderLifecycleClient(
      docsTestContent,
      new FakeNativeProviders([docsTestSession])
    );
    const docsTestResult = await docsTestClient.client.providers.test(
      {
        ...PRIVATE_TEST_REQUEST,
        mode: { kind: "targeted", pluginIds: ["docs" as never] },
        targets: [docsTestTarget],
      },
      testInvocation
    );
    expect(docsTestResult.classification).toBe("Converged");
    expect(docsTestSession.inventoryOptionsCalls[0]).toEqual({
      observeMcpServers: false,
      observeRuntimeCapabilities: true,
      runtimeSelectedMarketplace: "rawr-hq",
      relevantOwnerPluginIds: ["docs"],
    });
  });

  it("converges claude + codex + antigravity together when a plugin declares hostMcpServers, handles Antigravity drift/collisions/omission, and enforces disposableRoot", async () => {
    const multiContent = selectedContentWithHostMcp(["agent-bus", "cognition"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
    });
    const multiTargets = [
      { provider: "antigravity" as const, home: "/private/tmp/multi-antigravity" },
      { provider: "claude" as const, home: "/private/tmp/multi-claude" },
      { provider: "codex" as const, home: "/private/tmp/multi-codex" },
    ] as const;

    const antigravitySession = fakeNativeSession({
      target: multiTargets[0],
      content: multiContent,
      marketplace: "absent",
      installed: [],
    });
    const claudeSession = fakeNativeSession({
      target: multiTargets[1],
      content: multiContent,
      marketplace: "absent",
      installed: [],
    });
    const codexSession = fakeNativeSession({
      target: multiTargets[2],
      content: multiContent,
      marketplace: "absent",
      installed: [],
    });
    const multiClient = createProviderLifecycleClient(
      multiContent,
      new FakeNativeProviders([antigravitySession, claudeSession, codexSession])
    );

    const initialStatus = await multiClient.client.providers.status(
      { ...PRIVATE_CHANNEL_REQUEST, targets: multiTargets },
      testInvocation
    );
    expect(initialStatus.classification).toBe("Drifted");
    const initialAgyStatus = initialStatus.targets.find(
      (entry) => entry.target.provider === "antigravity"
    );
    expect(initialAgyStatus?.issues.map((issue) => issue.code)).toContain("McpServerMissing");
    expect(initialAgyStatus?.issues.map((issue) => issue.code)).not.toContain("CapabilityMissing");

    const syncResult = await multiClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: multiTargets },
      testInvocation
    );
    expect(syncResult.classification).toBe("Changed");
    expect(syncResult.issues).toEqual([]);

    for (const providerName of ["antigravity", "claude", "codex"] as const) {
      const synced = syncResult.targets.find((entry) => entry.target.provider === providerName);
      expect(synced?.classification).toBe("Changed");
      expect(synced?.issues).toEqual([]);
      expect(synced?.operations).toContainEqual({
        kind: "mcp-added",
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
      });
      expect(synced?.facts).toContainEqual({
        kind: "mcp-configured",
        subject: "agent-bus",
        detail: "http://127.0.0.1:8096/mcp",
      });
    }

    const agyMutationsAfterFirstSync = antigravitySession.mutationCalls().length;
    const claudeMutationsAfterFirstSync = claudeSession.mutationCalls().length;
    const codexMutationsAfterFirstSync = codexSession.mutationCalls().length;

    const repeatSync = await multiClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: multiTargets },
      testInvocation
    );
    expect(repeatSync.classification).toBe("Converged");
    expect(repeatSync.issues).toEqual([]);
    expect(antigravitySession.mutationCalls()).toHaveLength(agyMutationsAfterFirstSync);
    expect(claudeSession.mutationCalls()).toHaveLength(claudeMutationsAfterFirstSync);
    expect(codexSession.mutationCalls()).toHaveLength(codexMutationsAfterFirstSync);

    // Antigravity port drift + disabled replacement, unmanaged collision, and omitted retirement
    const driftedPortContent = selectedContentWithHostMcp(["agent-bus", "cognition"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8097/mcp" },
        },
      },
    });
    const agyDriftClient = createProviderLifecycleClient(
      driftedPortContent,
      new FakeNativeProviders([antigravitySession])
    );
    const agyReplaced = await agyDriftClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [multiTargets[0]] },
      testInvocation
    );
    expect(agyReplaced.classification).toBe("Changed");
    expect(agyReplaced.targets[0]?.operations).toEqual([
      { kind: "mcp-removed", name: "agent-bus" },
      { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8097/mcp" },
    ]);

    // Unmanaged collision on Antigravity blocks with McpServerCollision and zero mutations
    const collisionAgySession = fakeNativeSession({
      target: multiTargets[0],
      content: driftedPortContent,
      marketplace: "exact",
      installed: ["agent-bus", "cognition"],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:9999/mcp",
          enabled: true,
        },
      ],
      managedMcpServers: [],
    });
    const collisionClient = createProviderLifecycleClient(
      driftedPortContent,
      new FakeNativeProviders([collisionAgySession])
    );
    const blockedAgy = await collisionClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [multiTargets[0]] },
      testInvocation
    );
    expect(blockedAgy.classification).toBe("Blocked");
    expect(blockedAgy.issues).toContainEqual(
      expect.objectContaining({ code: "McpServerCollision" })
    );
    expect(collisionAgySession.mutationCalls()).toEqual([]);

    // Omitting `agent-bus` from canonical sync retires both the MCP server and the plugin on Antigravity
    const omittedContent = selectedContentWithHostMcp(["cognition"], {});
    const omittedClient = createProviderLifecycleClient(
      omittedContent,
      new FakeNativeProviders([antigravitySession])
    );
    const retiredAgy = await omittedClient.client.providers.sync(
      { ...PRIVATE_CHANNEL_REQUEST, targets: [multiTargets[0]] },
      testInvocation
    );
    expect(retiredAgy.classification).toBe("Changed");
    expect(retiredAgy.targets[0]?.operations).toEqual([
      { kind: "mcp-removed", name: "agent-bus" },
      { kind: "plugin-removed", selector: "agent-bus@rawr-hq" },
    ]);
    expect(retiredAgy.targets[0]?.facts).toContainEqual({
      kind: "mcp-absent",
      subject: "agent-bus",
      detail: "Host-scoped HTTP MCP server was retired.",
    });

    // Disposable `test` with both `<disposableRoot>/antigravity` and `<disposableRoot>/.gemini` layouts
    const localMultiContent = selectedContentWithHostMcp(
      ["agent-bus"],
      {
        "agent-bus": {
          hostMcpServers: {
            "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
          },
        },
      },
      { kind: "local", root: PRIVATE_DISPOSABLE_MARKETPLACE_ROOT },
      "complete-set"
    );
    const namedAgyTarget = {
      provider: "antigravity" as const,
      home: `${PRIVATE_DISPOSABLE_ROOT}/antigravity`,
    };
    const dotGeminiAgyTarget = {
      provider: "antigravity" as const,
      home: `${PRIVATE_DISPOSABLE_ROOT}/.gemini`,
    };
    const namedAgySession = fakeNativeSession({
      target: namedAgyTarget,
      content: localMultiContent,
      marketplace: "absent",
      installed: [],
    });
    const dotGeminiAgySession = fakeNativeSession({
      target: dotGeminiAgyTarget,
      content: localMultiContent,
      marketplace: "absent",
      installed: [],
    });
    const agyTestClient = createProviderLifecycleClient(
      localMultiContent,
      new FakeNativeProviders([namedAgySession, dotGeminiAgySession])
    );

    const namedAgyTest = await agyTestClient.client.providers.test(
      { ...PRIVATE_TEST_REQUEST, targets: [namedAgyTarget] },
      testInvocation
    );
    expect(namedAgyTest.classification).toBe("Changed");
    expect(namedAgyTest.issues).toEqual([]);
    expect(namedAgyTest.targets[0]?.operations).toContainEqual({
      kind: "mcp-added",
      name: "agent-bus",
      url: "http://127.0.0.1:8096/mcp",
    });
    expect(namedAgyTest.targets[0]?.facts).toContainEqual({
      kind: "mcp-configured",
      subject: "agent-bus",
      detail: "http://127.0.0.1:8096/mcp",
    });

    const dotGeminiAgyTest = await agyTestClient.client.providers.test(
      { ...PRIVATE_TEST_REQUEST, targets: [dotGeminiAgyTarget] },
      testInvocation
    );
    expect(dotGeminiAgyTest.classification).toBe("Changed");
    expect(dotGeminiAgyTest.issues).toEqual([]);
    expect(dotGeminiAgyTest.targets[0]?.operations).toContainEqual({
      kind: "mcp-added",
      name: "agent-bus",
      url: "http://127.0.0.1:8096/mcp",
    });
    expect(dotGeminiAgyTest.targets[0]?.facts).toContainEqual({
      kind: "mcp-configured",
      subject: "agent-bus",
      detail: "http://127.0.0.1:8096/mcp",
    });
  });
});
