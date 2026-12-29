import { describe, expect, it } from "bun:test";
import type { Static } from "typebox";
import { Value } from "typebox/value";

import {
  type AntigravityNativeAgentProviderSession,
  boundOmittedMcpServerName,
  CanonicalLoopbackHttpUrlSchema,
  ClaudeMarketplaceAddOptionsSchema,
  ClaudeMarketplaceAddPlanInputSchema,
  ClaudeMarketplaceAddPlanSchema,
  type ClaudeNativeAgentProviderSession,
  type CodexNativeAgentProviderSession,
  isNativeAgentProviderFailure,
  type NativeAgentProviderFailure,
  NativeAgentProviderFailureSchema,
  NativeLocalPluginInputSchema,
  NativeLocalPluginListSchema,
  NativeManagedMcpServerRecordSchema,
  NativeMarketplaceSourceSchema,
  NativePluginRuntimeObservationSchema,
  NativeProviderCapabilitiesSchema,
  NativeProviderInventoryOptionsSchema,
  NativeProviderInventorySchema,
  NativeProviderMarketplaceIdentityInputSchema,
  NativeProviderMcpServerAddInputSchema,
  NativeProviderMcpServerRemoveInputSchema,
  NativeProviderPluginFilesReadInputSchema,
  NativeProviderPluginSelectorInputSchema,
  NativeProviderSessionInputSchema,
  projectAntigravityPluginBundle,
  translateAgentMarkdown,
} from "../contract";

type Equal<Left, Right> =
  (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
    ? true
    : false;
type Expect<Value extends true> = Value;

export type NativeProviderFailureComesFromTypeBox = Expect<
  Equal<NativeAgentProviderFailure, Static<typeof NativeAgentProviderFailureSchema>>
>;

const commandFailure: NativeAgentProviderFailure = Object.freeze({
  _tag: "NativeAgentProviderFailure",
  provider: "codex",
  operation: "plugin-install",
  reason: "CommandFailed",
  commandPhase: "command-returned",
  detail: "Provider command exited 1",
});

describe("native agent provider contract", () => {
  it("keeps local reads disjoint from disposable sessions and release inventory", () => {
    const input = { home: "/tmp/home" };
    expect(Value.Check(NativeLocalPluginInputSchema, input)).toBe(true);
    expect(Value.Check(NativeLocalPluginInputSchema, { ...input, disposableRoot: "/tmp" })).toBe(
      false
    );
    const registration = {
      name: "sample",
      marketplace: "Local_1",
      origin: "marketplace",
      scope: null,
      version: null,
      enabled: false,
    };
    const report = {
      provider: "codex",
      scope: "local",
      remote: "not-checked",
      coverage: "complete",
      marketplaces: ["Local_1"],
      registrations: [registration],
      issues: [],
    };
    expect(Value.Check(NativeLocalPluginListSchema, report)).toBe(true);
    const codex = { preference: "disabled", pluginSource: "local-directory" };
    const withEvidence = (evidence: unknown) => ({
      ...report,
      registrations: [{ ...registration, codex: evidence }],
    });
    expect(Value.Check(NativeLocalPluginListSchema, withEvidence(codex))).toBe(true);
    expect(
      Value.Check(
        NativeLocalPluginListSchema,
        withEvidence({
          preference: null,
          pluginSource: null,
        })
      )
    ).toBe(true);
    expect(Value.Check(NativeProviderInventorySchema, report)).toBe(false);
    for (const invalid of [
      withEvidence({ ...codex, path: "/private" }),
      withEvidence({ ...codex, preference: false }),
      withEvidence({ ...codex, pluginSource: "local" }),
      withEvidence({ pluginSource: null }),
      { ...report, home: input.home },
      { ...report, remote: "verified" },
      { ...report, marketplaces: ["../unsafe"] },
      { ...report, issues: [{ code: "Missing", name: null, marketplace: null, detail: "secret" }] },
      ...[
        { name: "\x1b[0m" },
        { name: "\u202eabc" },
        { version: "/tmp/secret" },
        { root: "/tmp" },
      ].map((extra) => ({ ...report, registrations: [{ ...registration, ...extra }] })),
    ])
      expect(Value.Check(NativeLocalPluginListSchema, invalid)).toBe(false);
  });

  it("derives the complete failure shape from TypeBox", () => {
    expect(isNativeAgentProviderFailure(commandFailure)).toBe(true);
    for (const candidate of [
      { ...commandFailure, provider: "other" },
      { ...commandFailure, operation: "config-write" },
      { ...commandFailure, reason: "Unknown" },
      { ...commandFailure, commandPhase: "maybe-started" },
      { ...commandFailure, retryable: true },
    ]) {
      expect(isNativeAgentProviderFailure(candidate)).toBe(false);
    }
  });

  it("admits only exact Git or local marketplace sources", () => {
    expect(
      Value.Check(NativeMarketplaceSourceSchema, {
        kind: "git",
        repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
        revision: "agent-content-v2",
        sparsePaths: [".codex-plugin", "plugins/agents"],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeMarketplaceSourceSchema, {
        kind: "local",
        root: "/tmp/provider-marketplace",
      })
    ).toBe(true);
    expect(
      Value.Check(NativeMarketplaceSourceSchema, {
        kind: "git",
        repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
        revision: "0123456789abcdef",
        sparsePaths: ["plugins/agents", ".codex-plugin"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeMarketplaceSourceSchema, {
        kind: "git",
        repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
        revision: "0123456789abcdef",
        sparsePaths: [".codex-plugin", ".codex-plugin"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeMarketplaceSourceSchema, {
        kind: "git",
        repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
        revision: "main",
        sparsePaths: [],
        fallbackRoot: "/tmp/marketplace",
      })
    ).toBe(false);
    expect(
      Value.Check(NativeMarketplaceSourceSchema, {
        kind: "git",
        repositoryUrl: "ssh://git@github.com/rawr-ai/rawr-hq.git",
        revision: "v2026.2.8",
        sparsePaths: [],
      })
    ).toBe(false);
  });

  it("owns session coordinates and provider capability discrimination in TypeBox", () => {
    expect(
      Value.Check(NativeProviderSessionInputSchema, {
        home: "/private/tmp/codex-home",
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderSessionInputSchema, {
        home: "/private/tmp/disposable/codex-home",
        disposableRoot: "/private/tmp/disposable",
      })
    ).toBe(true);
    for (const input of [
      { executablePath: "/opt/rawr/bin/codex", home: "/private/tmp/codex-home" },
      { home: "." },
      { home: "/" },
      { home: "/opt/rawr/../bin/codex" },
      { home: "/private/tmp/codex-home", disposableRoot: "/" },
      { home: "/private/tmp/codex-home", disposableRoot: "relative" },
    ]) {
      expect(Value.Check(NativeProviderSessionInputSchema, input)).toBe(false);
    }
    expect(Value.Check(NativeProviderInventoryOptionsSchema, {})).toBe(true);
    expect(Value.Check(NativeProviderInventoryOptionsSchema, { observeMcpServers: false })).toBe(
      true
    );
    expect(
      Value.Check(NativeProviderInventoryOptionsSchema, { observeMcpServers: true, extra: 1 })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventoryOptionsSchema, { observeRuntimeCapabilities: true })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderInventoryOptionsSchema, { observeRuntimeCapabilities: "true" })
    ).toBe(false);

    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "codex",
        home: "/tmp/codex-home",
        version: "1.0.0",
        capabilities: ["marketplace-list", "plugin-enable"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "codex",
        executablePath: "/opt/rawr/bin/codex",
        home: "/tmp/codex-home",
        version: "1.0.0",
        capabilities: [
          "marketplace-list",
          "marketplace-add",
          "marketplace-remove",
          "plugin-list",
          "plugin-install",
          "plugin-remove",
        ],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "claude",
        home: "/tmp/claude-home",
        version: "1.0.0",
        capabilities: ["marketplace-list", "plugin-list"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "antigravity",
        home: "/tmp/antigravity-home",
        version: "1.5.20",
        capabilities: [
          "marketplace-list",
          "marketplace-add",
          "marketplace-remove",
          "plugin-list",
          "plugin-install",
          "plugin-enable",
          "plugin-disable",
          "plugin-remove",
          "mcp-add",
          "mcp-remove",
        ],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "antigravity",
        home: "/tmp/antigravity-home",
        version: "1.5.20",
        capabilities: ["marketplace-list", "plugin-list"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "antigravity",
        home: "/tmp/antigravity-home",
        version: "1.5.20",
        capabilities: ["plugin-enable", "plugin-update"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "antigravity",
        home: "/tmp/antigravity-home",
        version: "1.5.20",
        capabilities: ["plugin-enable", "mcp-list"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "codex",
        home: "/tmp/codex-home",
        version: "1.0.0",
        capabilities: [
          "marketplace-list",
          "marketplace-add",
          "marketplace-remove",
          "plugin-list",
          "plugin-install",
          "plugin-remove",
          "mcp-list",
          "mcp-add",
          "mcp-remove",
        ],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderCapabilitiesSchema, {
        provider: "claude",
        home: "/tmp/claude-home",
        version: "1.0.0",
        capabilities: [
          "marketplace-list",
          "marketplace-add",
          "marketplace-remove",
          "marketplace-update",
          "plugin-list",
          "plugin-install",
          "plugin-enable",
          "plugin-disable",
          "plugin-remove",
          "plugin-update",
          "mcp-list",
          "mcp-add",
          "mcp-remove",
        ],
      })
    ).toBe(true);
  });

  it("admits native runtime observations with a closed surface and field vocabulary", () => {
    const hook = {
      event: "SessionStart",
      matcher: null,
      actionDigest: "0".repeat(64),
      invocationUnobserved: "shell-command",
    };
    const runtime = {
      capabilities: [{ surface: "skill", name: "cognition:plan" }],
      unobserved: ["Plugin enablement is unknown"],
      hooks: [hook],
    };
    expect(Value.Check(NativePluginRuntimeObservationSchema, runtime)).toBe(true);
    expect(
      Value.Check(NativePluginRuntimeObservationSchema, {
        ...runtime,
        capabilities: [{ surface: "connector", name: "unqualified" }],
      })
    ).toBe(false);
    expect(
      Value.Check(NativePluginRuntimeObservationSchema, {
        ...runtime,
        providerRaw: "unexpected",
      })
    ).toBe(false);
    expect(
      Value.Check(NativePluginRuntimeObservationSchema, {
        ...runtime,
        hooks: [{ ...hook, invocationUnobserved: "unknown-reason" }],
      })
    ).toBe(false);
  });

  it("keeps normalized inventory free of raw provider JSON", () => {
    const inventory = {
      provider: "claude",
      marketplaces: [
        {
          identity: "rawr-hq",
          source: {
            kind: "git",
            repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
            revision: "agent-plugins-current-main",
          },
          installedRoot: "/tmp/native-marketplace",
        },
      ],
      plugins: [
        {
          selector: "cognition@rawr-hq",
          marketplaceIdentity: "rawr-hq",
          name: "cognition",
          installed: true,
          enabled: true,
          version: "1.0.0",
          root: "/tmp/native-plugin",
        },
      ],
      mcpServers: [
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: true,
        },
        {
          name: "stdio-foreign",
          transport: "other",
          url: null,
          enabled: null,
        },
      ],
      managedMcpServers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    };
    expect(Value.Check(NativeManagedMcpServerRecordSchema, inventory.managedMcpServers[0])).toBe(
      true
    );
    expect(Value.Check(NativeProviderInventorySchema, inventory)).toBe(true);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        raw: { providerPayload: true },
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        marketplaces: [inventory.marketplaces[0], inventory.marketplaces[0]],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        plugins: [inventory.plugins[0], inventory.plugins[0]],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        mcpServers: [inventory.mcpServers[0], inventory.mcpServers[0]],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        managedMcpServers: [inventory.managedMcpServers[0], inventory.managedMcpServers[0]],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        managedMcpServers: [
          {
            name: "z-bus",
            url: "http://127.0.0.1:8097/mcp",
            ownerPluginId: "agent-bus",
          },
          inventory.managedMcpServers[0],
        ],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        marketplaces: [
          { ...inventory.marketplaces[0], identity: "z-marketplace" },
          inventory.marketplaces[0],
        ],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        plugins: [
          { ...inventory.plugins[0], selector: "docs@rawr-hq", name: "docs" },
          inventory.plugins[0],
        ],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        provider: "antigravity",
        marketplaces: [],
        plugins: [
          {
            selector: "MyPlugin@antigravity-marketplace",
            marketplaceIdentity: "antigravity-marketplace",
            name: "MyPlugin",
            installed: true,
            enabled: true,
            version: "1.0.0",
            root: "/private/tmp/gemini/config/plugins/MyPlugin",
          },
          inventory.plugins[0],
        ],
        mcpServers: [],
        managedMcpServers: [],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        provider: "antigravity",
        marketplaces: [],
        plugins: [
          {
            ...inventory.plugins[0],
            selector: "bad/name@antigravity-marketplace",
            name: "bad/name",
          },
        ],
        mcpServers: [],
        managedMcpServers: [],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderPluginSelectorInputSchema, {
        selector: "MyPlugin@antigravity-marketplace",
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderPluginFilesReadInputSchema, {
        selector: "MyPlugin@antigravity-marketplace",
        files: [{ relativePath: "plugin.json", maxBytes: 64 }],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventorySchema, {
        ...inventory,
        mcpServers: [inventory.mcpServers[1], inventory.mcpServers[0]],
      })
    ).toBe(false);
  });

  it("bounds one canonical point-addressed plugin file batch", () => {
    expect(
      Value.Check(NativeProviderPluginFilesReadInputSchema, {
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: ".codex-plugin/plugin.json", maxBytes: 0 },
          { relativePath: "skills/state-machine-design/SKILL.md", maxBytes: 1_024 },
        ],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderPluginFilesReadInputSchema, {
        selector: "cognition@rawr-hq",
        files: [{ relativePath: "../settings.json", maxBytes: 1 }],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderPluginFilesReadInputSchema, {
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: "a", maxBytes: 0 },
          { relativePath: "b", maxBytes: 32 * 1_024 * 1_024 },
          { relativePath: "c", maxBytes: 32 * 1_024 * 1_024 },
        ],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderPluginFilesReadInputSchema, {
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: "skills/a/SKILL.md", maxBytes: 1 },
          { relativePath: "skills/a/SKILL.md", maxBytes: 1 },
        ],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderPluginFilesReadInputSchema, {
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: "a", maxBytes: 32 * 1_024 * 1_024 },
          { relativePath: "b", maxBytes: 32 * 1_024 * 1_024 },
          { relativePath: "c", maxBytes: 1 },
        ],
      })
    ).toBe(false);
  });

  it("closes native mutation inputs before command construction", () => {
    expect(
      Value.Check(NativeProviderMarketplaceIdentityInputSchema, {
        identity: "rawr-hq",
        force: true,
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderPluginSelectorInputSchema, {
        selector: "cognition@rawr-hq",
        scope: "project",
      })
    ).toBe(false);
    for (const url of [
      "http://127.0.0.1:8096/mcp",
      "http://localhost:8096/mcp",
      "http://[::1]:8096/mcp",
    ]) {
      expect(Value.Check(CanonicalLoopbackHttpUrlSchema, url)).toBe(true);
      expect(
        Value.Check(NativeProviderMcpServerAddInputSchema, {
          name: "agent-bus",
          url,
          ownerPluginId: "agent-bus",
        })
      ).toBe(true);
    }
    expect(
      Value.Check(NativeProviderMcpServerAddInputSchema, {
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
      })
    ).toBe(false);
    for (const badUrl of [
      "https://127.0.0.1:8096/mcp",
      "http://example.com:8096/mcp",
      "http://127.0.0.1/mcp",
      "http://localhost:80/mcp",
      "http://127.0.0.1:80/mcp",
      "http://user:pass@127.0.0.1:8096/mcp",
      "http://127.0.0.1:8096/mcp?token=1",
      "http://127.0.0.1:8096/mcp#frag",
    ]) {
      expect(Value.Check(CanonicalLoopbackHttpUrlSchema, badUrl)).toBe(false);
    }
    expect(
      Value.Check(NativeProviderMcpServerAddInputSchema, {
        name: "--flag",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderMcpServerAddInputSchema, {
        name: "agent.bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderMcpServerRemoveInputSchema, {
        name: "agent.bus",
      })
    ).toBe(false);
    expect(
      Value.Check(NativeManagedMcpServerRecordSchema, {
        name: "agent.bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderInventoryOptionsSchema, {
        observeMcpServers: false,
        relevantOwnerPluginIds: ["docs", "cognition"],
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderInventoryOptionsSchema, {
        observeMcpServers: false,
        relevantOwnerPluginIds: ["--bad"],
      })
    ).toBe(false);
    expect(
      Value.Check(NativeProviderMcpServerRemoveInputSchema, {
        name: "agent-bus",
      })
    ).toBe(true);
    expect(
      Value.Check(NativeProviderMcpServerRemoveInputSchema, {
        name: "agent-bus",
        scope: "project",
      })
    ).toBe(false);
    expect(
      Value.Check(ClaudeMarketplaceAddPlanInputSchema, {
        identity: "test-market",
        source: {
          kind: "git",
          repositoryUrl: "https://github.com/example/market.git",
          revision: "v12",
          sparsePaths: [".claude-plugin", "plugins"],
        },
        authorizedPreviousRevision: "v11",
      })
    ).toBe(true);
    expect(
      Value.Check(ClaudeMarketplaceAddPlanInputSchema, {
        identity: "test-market",
        source: { kind: "local", root: "/tmp/local" },
      })
    ).toBe(false);
    expect(
      Value.Check(ClaudeMarketplaceAddPlanSchema, {
        kind: "RotatePinnedUserRef",
        previousRevision: "v11",
        policyVisibilityNote: "Uninspected MDM layers are enforced by native Claude.",
      })
    ).toBe(true);
    expect(
      Value.Check(ClaudeMarketplaceAddPlanSchema, {
        kind: "Blocked",
        detail: "Managed policy claims test-market.",
      })
    ).toBe(true);
    expect(
      Value.Check(ClaudeMarketplaceAddOptionsSchema, {
        identity: "test-market",
        authorizedPreviousRevision: "v11",
      })
    ).toBe(true);
    expect(
      Value.Check(ClaudeMarketplaceAddOptionsSchema, {
        identity: "test-market",
        force: true,
      })
    ).toBe(false);
  });

  it("exposes no app-server, configuration, or generic command methods", () => {
    const forbidden = new Set([
      "inspectAppServer",
      "readConfiguration",
      "setMarketplaceSource",
      "setPluginEnabled",
      "run",
    ]);
    const codexMethods: Readonly<Record<keyof CodexNativeAgentProviderSession, true>> = {
      provider: true,
      home: true,
      probe: true,
      inventory: true,
      readPluginFiles: true,
      readPluginFileBatches: true,
      addMarketplace: true,
      removeMarketplace: true,
      installPlugin: true,
      removePlugin: true,
      addMcpServer: true,
      removeMcpServer: true,
    };
    const claudeMethods: Readonly<Record<keyof ClaudeNativeAgentProviderSession, true>> = {
      ...codexMethods,
      inspectMarketplaceAdd: true,
      inspectPluginUpdates: true,
      updatePlugin: true,
      enablePlugin: true,
    };
    const antigravityMethods: Readonly<Record<keyof AntigravityNativeAgentProviderSession, true>> =
      {
        ...codexMethods,
        enablePlugin: true,
      };
    expect([...forbidden].some((name) => name in codexMethods)).toBe(false);
    expect([...forbidden].some((name) => name in claudeMethods)).toBe(false);
    expect([...forbidden].some((name) => name in antigravityMethods)).toBe(false);
  });

  it("projects multi-provider plugin payloads deterministically into Antigravity bundles", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const projected = projectAntigravityPluginBundle({
      repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
      entries: [
        {
          path: ".claude-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              name: "hyperresearch",
              description: "Deep research skills.",
              version: "1.2.0",
              author: { name: "RAWR HQ", email: "ops@example.com" },
              homepage: "https://example.com/docs",
              license: "MIT",
            })
          ),
        },
        {
          path: ".codex-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              name: "hyperresearch",
              version: "1.2.0",
              interface: { displayName: "Hyperresearch", category: "agent" },
            })
          ),
        },
        {
          path: ".mcp.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              mcpServers: {
                loopback: { url: "http://127.0.0.1:8096/mcp" },
                localhost: { url: "http://localhost:8096/mcp" },
                localhostDot: { url: "https://localhost./mcp" },
                subLocalhostDot: { url: "https://sub.localhost./mcp" },
                ipv6loopback: { url: "http://[::1]:8096/mcp" },
                ipv6MappedLoopback: { url: "https://[::ffff:127.0.0.1]/mcp" },
                ipv6Unspecified: { url: "https://[::]/mcp" },
                ipv6MappedZero: { url: "https://[::ffff:0:0]/mcp" },
                emptyAuthority: { url: "https:///mcp" },
                emptyDefaultHost: { url: "https://${EMPTY_HOST:-}/mcp" },
                emptyDefaultHeader: {
                  url: "https://api.example.com/mcp",
                  headers: {
                    Authorization: "Bearer ${EMPTY_TOKEN:-}",
                  },
                },
                sseLegacy: { type: "sse", url: "https://sse.example.com/events" },
                stdioServer: { command: "npx", args: ["-y", "@example/mcp"] },
                defaultedLoopback: { url: "https://${HOST:-localhost}/mcp" },
                unresolvedHost: { url: "https://${API_HOST}/mcp" },
                unresolvedHeader: {
                  url: "https://api.example.com/mcp",
                  headers: {
                    Authorization: "Bearer ${env:API_TOKEN}",
                  },
                },
                linear: { type: "http", url: "https://mcp.linear.app/mcp" },
                defaultedRemote: {
                  type: "http",
                  url: "https://${API_HOST:-api.example.com}/mcp?x=$1&y=a$b",
                  headers: {
                    "X-Region": "${API_REGION:-us-east-1}",
                    "X-Literal": "$WORKSPACE_ID",
                  },
                },
              },
            })
          ),
        },
        {
          path: "hooks.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              guard: {
                enabled: false,
                PreToolUse: [
                  {
                    matcher: "run_command",
                    hooks: [{ type: "command", command: "sh ./hooks/guard.sh" }],
                  },
                ],
              },
            })
          ),
        },
        {
          path: "hooks/guard.sh",
          mode: 0o755,
          bytes: encoder.encode("#!/bin/sh\nexit 0\n"),
        },
        {
          path: "agents/critic.md",
          mode: 0o644,
          bytes: encoder.encode(
            "---\nname: critic\ndescription: |\n  Multi-line description\nmodel: opus\ntools: Bash, Read, Write\ncolor: red\n---\n\n# Critic\n"
          ),
        },
        {
          path: "skills/research/SKILL.md",
          mode: 0o644,
          bytes: encoder.encode("---\nname: research\ndescription: Research\n---\n"),
        },
        {
          path: "scripts/run.sh",
          mode: 0o755,
          bytes: encoder.encode("#!/bin/sh\necho ok\n"),
        },
        {
          path: "AGENTS.md",
          mode: 0o644,
          bytes: encoder.encode("# Contributor doc\n"),
        },
        {
          path: "package.json",
          mode: 0o644,
          bytes: encoder.encode('{"name":"ignored"}\n'),
        },
        {
          path: "workflows/legacy.md",
          mode: 0o644,
          bytes: encoder.encode(
            "# Legacy workflow\n\nRead ./references/guide.md and ../skills/research/SKILL.md.\n"
          ),
        },
        {
          path: "workflows/references/guide.md",
          mode: 0o644,
          bytes: encoder.encode("# Companion\n"),
        },
        {
          path: "LICENSE.txt",
          mode: 0o644,
          bytes: encoder.encode("License notice\r\n"),
        },
      ],
    });

    expect(projected.ok).toBe(true);
    if (!projected.ok) throw new Error(projected.detail);
    expect(projected.entries.map((entry) => [entry.path, entry.mode])).toEqual([
      ["LICENSE.txt", 0o644],
      ["agents/critic.md", 0o644],
      ["hooks.json", 0o644],
      ["hooks/guard.sh", 0o755],
      ["mcp_config.json", 0o644],
      ["package.json", 0o644],
      ["plugin.json", 0o644],
      ["scripts/run.sh", 0o755],
      ["skills/research/SKILL.md", 0o644],
      ["workflow-sources/legacy.md", 0o644],
      ["workflow-sources/references/guide.md", 0o644],
    ]);
    const entries = new Map(
      projected.entries.map((entry) => [entry.path, decoder.decode(entry.bytes)])
    );
    expect(entries.get("LICENSE.txt")).toBe("License notice\r\n");
    expect(entries.get("workflow-sources/legacy.md")).toBe(
      "# Legacy workflow\n\nRead ./references/guide.md and ../skills/research/SKILL.md.\n"
    );
    expect(entries.get("workflow-sources/references/guide.md")).toBe("# Companion\n");
    expect(JSON.parse(entries.get("hooks.json")!).guard).toMatchObject({
      enabled: false,
      PreToolUse: [{ matcher: "run_command", hooks: [{ command: "sh ./hooks/guard.sh" }] }],
    });

    const pluginJson = JSON.parse(
      decoder.decode(projected.entries.find((entry) => entry.path === "plugin.json")!.bytes)
    );
    expect(pluginJson).toEqual({
      name: "hyperresearch",
      displayName: "Hyperresearch",
      description: "Deep research skills.",
      version: "1.2.0",
      author: { name: "RAWR HQ" },
      homepage: "https://example.com/docs",
      repository: "https://github.com/rawr-ai/rawr-hq.git",
    });

    const mcpJson = JSON.parse(
      decoder.decode(projected.entries.find((entry) => entry.path === "mcp_config.json")!.bytes)
    );
    expect(mcpJson).toEqual({
      mcpServers: {
        defaultedRemote: {
          url: "https://api.example.com/mcp?x=$1&y=a$b",
          headers: {
            "X-Literal": "$WORKSPACE_ID",
            "X-Region": "us-east-1",
          },
        },
        linear: { url: "https://mcp.linear.app/mcp" },
      },
    });
    expect(projected.omittedMcpServers).toEqual([
      { name: "defaultedLoopback", reason: "non-remote-https-url" },
      { name: "emptyAuthority", reason: "non-remote-https-url" },
      { name: "emptyDefaultHeader", reason: "requires-variables" },
      { name: "emptyDefaultHost", reason: "requires-variables" },
      { name: "ipv6MappedLoopback", reason: "non-remote-https-url" },
      { name: "ipv6MappedZero", reason: "non-remote-https-url" },
      { name: "ipv6Unspecified", reason: "non-remote-https-url" },
      { name: "ipv6loopback", reason: "non-remote-https-url" },
      { name: "localhost", reason: "non-remote-https-url" },
      { name: "localhostDot", reason: "non-remote-https-url" },
      { name: "loopback", reason: "non-remote-https-url" },
      { name: "sseLegacy", reason: "unsupported-transport" },
      { name: "stdioServer", reason: "unsupported-transport" },
      { name: "subLocalhostDot", reason: "non-remote-https-url" },
      { name: "unresolvedHeader", reason: "requires-variables" },
      { name: "unresolvedHost", reason: "requires-variables" },
    ]);

    const agentText = decoder.decode(
      projected.entries.find((entry) => entry.path === "agents/critic.md")!.bytes
    );
    expect(agentText).toBe(
      "---\nname: critic\ndescription: |\n  Multi-line description\nmodel: pro\ntools:\n  - run_command\n  - manage_task\n  - read_file\n  - write_file\ncolor: red\nsubagent: true\nmainAgent: false\n---\n\n# Critic\n"
    );

    const stewardTranslated = translateAgentMarkdown(
      "--- \nname: steward\nmodel: opus # tier comment\n--- \n# Steward\n"
    );
    expect(stewardTranslated).not.toContain("invoke_subagent");
    expect(stewardTranslated).toBe(
      "---\nname: steward\nmodel: pro\ntools:\n  - read_file\n  - edit_file\n  - write_file\n  - run_command\n  - manage_task\n  - search_web\n  - grep_search\n  - find_by_name\n  - list_dir\n  - read_url_content\nsubagent: true\nmainAgent: false\n---\n# Steward\n"
    );

    // A2: `disallowedTools` subtraction on omitted `tools:`, explicit `tools:`, and `Bash(rm:*)`
    const omittedWithDisallowed = translateAgentMarkdown(
      "---\nname: safe-steward\ndisallowedTools: Bash, Write\n---\nBody\n"
    );
    expect(omittedWithDisallowed).not.toContain("disallowedTools");
    expect(omittedWithDisallowed).toBe(
      "---\nname: safe-steward\ntools:\n  - read_file\n  - edit_file\n  - search_web\n  - grep_search\n  - find_by_name\n  - list_dir\n  - read_url_content\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    const explicitWithBashDisallowed = translateAgentMarkdown(
      "---\nname: explicit-denied\ndisallowedTools:\n  - Bash(rm:*)\n  - Write\ntools: Read, Write, Bash(git status:*), BashOutput\ncolor: blue\n---\nBody\n"
    );
    expect(explicitWithBashDisallowed).not.toContain("disallowedTools");
    expect(explicitWithBashDisallowed).toBe(
      "---\nname: explicit-denied\ntools:\n  - read_file\ncolor: blue\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        "---\nname: subtract-all\ntools: view_file\ndisallowedTools: [view_file]\n---\nBody\n"
      )
    ).toBe("---\nname: subtract-all\ntools: []\nsubagent: true\nmainAgent: false\n---\nBody\n");

    // A3: double-quoted and single-quoted comma-separated `tools:` and `disallowedTools:`
    expect(
      translateAgentMarkdown(
        '---\nname: double-quoted-tools\ntools: "Read, Grep, Bash"\ndisallowedTools: "Bash"\n---\nBody\n'
      )
    ).toBe(
      "---\nname: double-quoted-tools\ntools:\n  - read_file\n  - grep_search\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );
    expect(
      translateAgentMarkdown(
        "---\nname: single-quoted-tools\ntools: 'Read, Grep, Bash'\n---\nBody\n"
      )
    ).toBe(
      "---\nname: single-quoted-tools\ntools:\n  - read_file\n  - grep_search\n  - run_command\n  - manage_task\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        "---\nname: inline-comment\ntools: Read, Glob, LS, Grep, Bash(git status:*), Bash(a, b), TodoWrite, Task, AskUserQuestion # core tools\n---\nBody\n"
      )
    ).toBe(
      "---\nname: inline-comment\ntools:\n  - read_file\n  - find_by_name\n  - list_dir\n  - grep_search\n  - run_command\n  - manage_task\n  - update_steps\n  - invoke_subagent\n  - ask_question\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        '---\nname: multiline-flow\ntools: [\n  Read, # read grant\n  "MultiEdit",\n  WebFetch,\n  WebSearch,\n  BashOutput,\n  view_file,\n  code_search,\n  call_mcp_tool\n]\n---\nBody\n'
      )
    ).toBe(
      "---\nname: multiline-flow\ntools:\n  - read_file\n  - edit_file\n  - read_url_content\n  - search_web\n  - manage_task\n  - view_file\n  - code_search\n  - call_mcp_tool\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        "---\nname: only-unmapped\ntools: mcp__linear__list_issues\n---\nBody\n"
      )
    ).toBe("---\nname: only-unmapped\ntools: []\nsubagent: true\nmainAgent: false\n---\nBody\n");

    expect(
      translateAgentMarkdown(
        "\uFEFF---\nname: bom-plain-multiline\ntools: Read,\n  Glob,\n  Grep\nmodel: sonnet\n---\nBody\n"
      )
    ).toBe(
      "---\nname: bom-plain-multiline\ntools:\n  - read_file\n  - find_by_name\n  - list_dir\n  - grep_search\nmodel: inherit\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        "---\nname: block-scalar-and-unclosed\ntools: |\n  Read, LS\n  WebFetch\nmodel: haiku\n---\nBody\n"
      )
    ).toBe(
      "---\nname: block-scalar-and-unclosed\ntools:\n  - read_file\n  - list_dir\n  - read_url_content\nmodel: flash\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        "---\nname: unclosed-flow\ntools: [Read, Grep\nmodel: opus\n---\nBody\n"
      )
    ).toBe(
      "---\nname: unclosed-flow\ntools:\n  - read_file\n  - grep_search\nmodel: pro\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    const loopbackOnly = projectAntigravityPluginBundle({
      repositoryUrl: null,
      entries: [
        {
          path: ".claude-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode(JSON.stringify({ name: "agent-bus", version: "1.0.0" })),
        },
        {
          path: ".mcp.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              mcpServers: { "agent-bus": { url: "http://127.0.0.1:8096/mcp" } },
            })
          ),
        },
        {
          path: "hooks.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              "claude-wake": {
                Stop: [{ type: "command", command: "./hooks/wake.sh", asyncRewake: true }],
              },
            })
          ),
        },
      ],
    });
    expect(loopbackOnly.ok).toBe(true);
    if (!loopbackOnly.ok) throw new Error(loopbackOnly.detail);
    expect(loopbackOnly.entries.map((entry) => entry.path)).toEqual(["plugin.json"]);
  });

  it("preserves one guide byte-for-byte at the destination of six unchanged skill links", () => {
    const encoder = new TextEncoder();
    const skillNames = [
      "accessibility-review",
      "design-critique",
      "design-handoff",
      "design-system",
      "research-synthesis",
      "ux-copy",
    ];
    const guide = encoder.encode("# Connector guide\r\n\r\nUse the configured workspace.\r\n");
    const nestedGuide = encoder.encode("# Nested guide\n");
    const skillEntries = skillNames.map((name) => ({
      path: `skills/${name}/SKILL.md`,
      mode: 0o644 as const,
      bytes: encoder.encode(
        `---\nname: ${name}\ndescription: Example design skill.\n---\n\n` +
          "> See [the connector guide](../../CONNECTORS.md#setup).\n" +
          "See [the nested guide](../../docs/guide.md).\n" +
          "Ignore [external](https://example.com/remote.md) and [outer](../../../OUTSIDE.md).\n" +
          "Ignore \`[inline example](../../INLINE.md)\`.\n" +
          "Ignore ``a ` quotation and [example](../../CODE.md)``.\n" +
          "[Reference-style example][ref] and [angle destination](<../../ANGLE.md>).\n" +
          "[ref]: ../../REFERENCE.md\n" +
          "\n> \`\`\`md\n> ```~~~\n> [fenced example](../../FENCED.md)\n> \`\`\`\n" +
          "\n    [indented example](../../INDENTED.md)\n"
      ),
    }));
    const projected = projectAntigravityPluginBundle({
      repositoryUrl: null,
      entries: [
        {
          path: ".claude-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode('{"name":"design","version":"1.0.0"}'),
        },
        { path: "CONNECTORS.md", mode: 0o644, bytes: guide },
        { path: "docs/guide.md", mode: 0o644, bytes: nestedGuide },
        { path: "docs/unrelated.md", mode: 0o644, bytes: encoder.encode("# Other docs\n") },
        { path: "AGENTS.md", mode: 0o644, bytes: encoder.encode("# Contributor notes\n") },
        ...skillEntries,
      ],
    });

    expect(projected.ok).toBe(true);
    if (!projected.ok) throw new Error(projected.detail);
    expect(projected.entries.map((entry) => entry.path)).toEqual([
      "CONNECTORS.md",
      "docs/guide.md",
      "plugin.json",
      ...skillEntries.map((entry) => entry.path),
    ]);
    expect(projected.entries[0]?.bytes).toEqual(guide);
    expect(projected.entries[1]?.bytes).toEqual(nestedGuide);
    expect(projected.entries.filter((entry) => entry.path.startsWith("skills/"))).toEqual(
      skillEntries
    );
  });

  it.each([
    ["a multiline inline code span", "Show ``an example\n[guide](../../ABSENT.md)\n``."],
    ["an inline HTML comment", "See <!-- [guide](../../ABSENT.md) --> this example."],
    ["a block HTML comment", "<!--\n[guide](../../ABSENT.md)\n\n```\n-->"],
  ])("preserves skill bytes containing %s and retains its rendered guide", (_example, spelling) => {
    const encoder = new TextEncoder();
    const skill = {
      path: "skills/critique/SKILL.md",
      mode: 0o644 as const,
      bytes: encoder.encode(spelling + "\n\nSee [the guide](../../GUIDE.md).\n"),
    };
    const guide = { path: "GUIDE.md", mode: 0o644 as const, bytes: encoder.encode("# Guide\n") };
    const result = projectAntigravityPluginBundle({
      repositoryUrl: null,
      entries: [
        {
          path: ".claude-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode('{"name":"design","version":"1.0.0"}'),
        },
        skill,
        guide,
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.detail);
    expect(result.entries.map((entry) => entry.path)).toEqual([
      guide.path,
      "plugin.json",
      skill.path,
    ]);
    expect(result.entries[0]).toEqual(guide);
    expect(result.entries[2]).toEqual(skill);
  });

  it("refuses a missing linked guide and a link whose workflow was relocated", () => {
    const encoder = new TextEncoder();
    const manifest = {
      path: ".codex-plugin/plugin.json",
      mode: 0o644 as const,
      bytes: encoder.encode('{"name":"design","version":"1.0.0"}'),
    };
    const skillPath = "skills/critique/SKILL.md";
    const projectSkillLink = (destination: string) =>
      projectAntigravityPluginBundle({
        repositoryUrl: null,
        entries: [
          manifest,
          { path: skillPath, mode: 0o644, bytes: encoder.encode(`[Related](${destination})\n`) },
          { path: "workflows/example.md", mode: 0o644, bytes: encoder.encode("# Workflow\n") },
        ],
      });
    expect(projectSkillLink("../../ABSENT.md")).toEqual({
      ok: false,
      detail: `Antigravity cannot preserve Markdown link from ${skillPath}: ABSENT.md is absent from the projected bundle`,
    });
    expect(projectSkillLink("../../workflows/example.md")).toEqual({
      ok: false,
      detail: `Antigravity cannot preserve Markdown link from ${skillPath}: workflows/example.md is absent from the projected bundle`,
    });
    expect(projectSkillLink("../../workflow-sources/example.md").ok).toBe(true);
  });

  it("projects only the closed disabled Claude hook form and retains its support files", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const file = (path: string, text: string) => ({
      path,
      mode: 0o644 as const,
      bytes: encoder.encode(text),
    });
    const manifest = file(".claude-plugin/plugin.json", '{"name":"cognition","version":"1.0.0"}');
    const script = file("hooks/guard.ts", 'import "./logic";\n');
    const logic = file("hooks/logic.ts", "export {};\r\n");
    const handler = { type: "command", command: 'bun "${CLAUDE_PLUGIN_ROOT}/hooks/guard.ts"' };
    const group = { matcher: "^Bash$", hooks: [handler] };
    const legacy = (groups: unknown) =>
      file("hooks/hooks.json", JSON.stringify({ hooks: { PreToolUse: groups } }));
    const project = (...entries: (typeof manifest)[]) =>
      projectAntigravityPluginBundle({ entries: [manifest, ...entries], repositoryUrl: null });

    const exact = project(legacy([group]), script, logic);
    if (!exact.ok) throw new Error(exact.detail);
    expect(exact.entries.map((entry) => entry.path)).toEqual([
      "hooks.json",
      script.path,
      logic.path,
      "plugin.json",
    ]);
    expect(JSON.parse(decoder.decode(exact.entries[0]!.bytes))).toEqual({
      cognition: {
        enabled: false,
        PreToolUse: [
          {
            matcher: "run_command",
            hooks: [{ ...handler, command: 'bun "./hooks/guard.ts"', timeout: 60 }],
          },
        ],
      },
    });
    expect(exact.entries[1]!.bytes).toEqual(script.bytes);
    expect(exact.entries[2]!.bytes).toEqual(logic.bytes);

    expect(
      project(
        legacy([group]),
        file("hooks/guard.ts", 'import "../lib/label.ts";\n'),
        file("lib/label.ts", 'export const label = "guard";\n')
      )
    ).toMatchObject({
      ok: false,
      detail: "Antigravity cannot retain a possible disabled-hook support file: lib/label.ts",
    });
    expect(
      project(
        legacy([group]),
        file("hooks/guard.ts", 'import "../workflows/label.ts";\n'),
        file("workflows/label.ts", 'export const label = "guard";\n')
      )
    ).toMatchObject({
      ok: false,
      detail:
        "Antigravity cannot relocate a possible disabled-hook support file: workflows/label.ts",
    });
    const declaredSupport = file("assets/label.ts", 'export const label = "guard";\n');
    const packageJson = file("package.json", '{"type":"module"}\n');
    const supported = project(
      legacy([group]),
      file("hooks/guard.ts", 'import "../assets/label.ts";\n'),
      declaredSupport,
      packageJson
    );
    if (!supported.ok) throw new Error(supported.detail);
    expect(supported.entries).toContainEqual(declaredSupport);
    expect(supported.entries).toContainEqual(packageJson);

    const unsupported = [
      legacy([]),
      legacy([group, group]),
      legacy([{ ...group, matcher: "Bash" }]),
      legacy([{ ...group, hooks: [] }]),
      legacy([{ ...group, hooks: [handler, handler] }]),
      legacy([{ ...group, hooks: [{ ...handler, type: "prompt" }] }]),
      legacy([{ ...group, hooks: [{ ...handler, command: handler.command + " --extra" }] }]),
      legacy([{ ...group, hooks: [{ ...handler, timeout: 10 }] }]),
      legacy([
        {
          ...group,
          hooks: [{ ...handler, command: 'bun "${CLAUDE_PLUGIN_ROOT}/hooks/../guard.ts"' }],
        },
      ]),
      file("hooks/hooks.json", JSON.stringify({ enabled: true, hooks: { PreToolUse: [group] } })),
      file(
        "hooks/hooks.json",
        JSON.stringify({ hooks: { PreToolUse: [group], PostToolUse: [group] } })
      ),
    ];
    for (const definition of unsupported) {
      expect(project(definition, script, logic)).toMatchObject({
        ok: false,
        detail: expect.stringContaining("Claude hook in hooks/hooks.json"),
      });
    }
    expect(
      project(
        file(
          "hooks/hooks.json",
          '{"hooks":{"PreToolUse":[],' + JSON.stringify({ PreToolUse: [group] }).slice(1) + "}"
        ),
        script,
        logic
      )
    ).toEqual({
      ok: false,
      detail: "hooks/hooks.json contains duplicate JSON member names",
    });
    expect(project(legacy([group]), logic)).toMatchObject({
      ok: false,
      detail: expect.stringContaining("supporting file is missing: hooks/guard.ts"),
    });
    expect(project(legacy([group]), script, file("hooks.json", "{}"))).toMatchObject({
      ok: false,
      detail: expect.stringContaining("with another hook declaration"),
    });
  });

  it("refuses to omit an explicitly disabled root hook and keeps foreign-only hooks excluded", () => {
    const encoder = new TextEncoder();
    const manifest = {
      path: ".claude-plugin/plugin.json",
      mode: 0o644 as const,
      bytes: encoder.encode('{"name":"cognition","version":"1.0.0"}'),
    };
    const project = (definition: unknown) =>
      projectAntigravityPluginBundle({
        entries: [
          manifest,
          {
            path: "hooks.json",
            mode: 0o644,
            bytes: encoder.encode(JSON.stringify(definition)),
          },
        ],
        repositoryUrl: null,
      });
    const foreignHook = { type: "command", command: "./hooks/wake.sh", asyncRewake: true };
    for (const definition of [
      { guard: { enabled: false, PreToolUse: [] } },
      { guard: { enabled: false, PreToolUse: [{ matcher: "run_command", hooks: [] }] } },
      { guard: { enabled: false, Stop: [foreignHook] } },
      { guard: { enabled: false, UnsupportedEvent: [foreignHook] } },
    ]) {
      expect(project(definition)).toMatchObject({
        ok: false,
        detail: "Antigravity cannot preserve the explicitly disabled native hook in hooks.json.",
      });
    }
    const foreign = project({ "claude-wake": { Stop: [foreignHook] } });
    if (!foreign.ok) throw new Error(foreign.detail);
    expect(foreign.entries.map((entry) => entry.path)).toEqual(["plugin.json"]);
  });

  it("rejects ambiguous or malformed authored root hook JSON before projection", () => {
    const encoder = new TextEncoder();
    const file = (path: string, contents: string) => ({
      path,
      mode: 0o644 as const,
      bytes: encoder.encode(contents),
    });
    const handlers =
      '"PreToolUse":[{"matcher":"run_command","hooks":[{"type":"command","command":"sh ./hooks/guard.sh"}]}]';
    const project = (definition: string) =>
      projectAntigravityPluginBundle({
        entries: [
          file(".claude-plugin/plugin.json", '{"name":"cognition","version":"1.0.0"}'),
          file("hooks.json", definition),
          file("hooks/guard.sh", "#!/bin/sh\nexit 0\n"),
        ],
        repositoryUrl: null,
      });

    const group = (name: string, enabled: boolean) =>
      '"' + name + '":{"enabled":' + enabled + "," + handlers + "}";
    for (const definition of [
      "{" + group("guard", false) + "," + group("guard", true) + "}",
      "{" + group("guard", false) + "," + group("\\u0067uard", true) + "}",
      '{"guard":{"enabled":false,"enabled":true,' + handlers + "}}",
      '{"guard":{"enabled":true,"enabled":false,' + handlers + "}}",
      '{"guard":{"enabled":false,"\\u0065nabled":true,' + handlers + "}}",
      '{"guard":{"enabled":false,' +
        handlers.replace('"matcher":"run_command"', '"matcher":"other","matcher":"run_command"') +
        "}}",
    ]) {
      expect(project(definition)).toEqual({
        ok: false,
        detail: "hooks.json contains duplicate JSON member names",
      });
    }
    expect(project('{"guard":{"enabled":false,}}')).toEqual({
      ok: false,
      detail: "hooks.json is not valid JSON",
    });
    expect(project("[]")).toEqual({
      ok: false,
      detail: "hooks.json must contain a JSON object",
    });

    const native = "{" + group("guard", false) + "," + group("other", true) + "}";
    const projected = project(native);
    if (!projected.ok) throw new Error(projected.detail);
    expect(projected.entries).toContainEqual(file("hooks.json", native));
  });

  it("refuses to overwrite a retained workflow path", () => {
    const encoder = new TextEncoder();
    const file = (path: string, text: string) => ({
      path,
      mode: 0o644 as const,
      bytes: encoder.encode(text),
    });
    const manifest = file(".claude-plugin/plugin.json", '{"name":"cognition","version":"1.0.0"}');

    expect(
      projectAntigravityPluginBundle({
        entries: [
          manifest,
          file("workflows/guide.md", "Source workflow"),
          file("workflow-sources/guide.md", "Existing file"),
        ],
        repositoryUrl: null,
      })
    ).toEqual({
      ok: false,
      detail:
        "Antigravity workflow retention conflicts with source path: workflow-sources/guide.md",
    });
  });

  it("closes A2/A4/R-A4a edge cases for unindented YAML lists, scoped denials, disallowed-tools, strict HTTPS URLs, and invalid-config MCP entries", () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    // Unindented block sequences (`tools:\n- Read\n- Task`, `disallowedTools:\n- Bash`, bare `-`)
    expect(
      translateAgentMarkdown(
        "---\nname: col0-seq\ntools:\n- Read\n- Task\n-\n  Bash\ndisallowedTools:\n- Bash\nmodel: opus\n---\nBody\n"
      )
    ).toBe(
      "---\nname: col0-seq\ntools:\n  - read_file\n  - invoke_subagent\nmodel: pro\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    // Scoped denials `Name(...)` across Read, Edit, Write, WebFetch, Agent + `Read` removing `view_file`
    const scopedDenials = translateAgentMarkdown(
      [
        "---",
        "name: scoped-denials",
        "tools:",
        "  - Read",
        "  - view_file",
        "  - Edit",
        "  - Write",
        "  - WebFetch",
        "  - WebSearch",
        "  - Agent",
        "  - Grep",
        "disallowedTools:",
        "  - Read(./.env)",
        "  - Edit(/etc/**)",
        "  - Write(*)",
        "  - WebFetch(domain:x)",
        "  - Agent(worker)",
        "---",
        "Body",
        "",
      ].join("\n")
    );
    expect(scopedDenials).not.toContain("disallowedTools");
    expect(scopedDenials).toBe(
      "---\nname: scoped-denials\ntools:\n  - grep_search\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    // Plain `Read` denial removes both `read_file` and `view_file`
    expect(
      translateAgentMarkdown(
        "---\nname: read-removes-view\ntools: [Read, view_file, Grep]\ndisallowedTools: [Read]\n---\nBody\n"
      )
    ).toBe(
      "---\nname: read-removes-view\ntools:\n  - grep_search\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    // Hyphenated `disallowed-tools` alias (standalone and unioned with `disallowedTools`)
    const hyphenated = translateAgentMarkdown(
      "---\nname: hyphenated\ndisallowed-tools:\n- Bash\n- Write\n---\nBody\n"
    );
    expect(hyphenated).not.toContain("disallowed-tools");
    expect(hyphenated).toBe(
      "---\nname: hyphenated\ntools:\n  - read_file\n  - edit_file\n  - search_web\n  - grep_search\n  - find_by_name\n  - list_dir\n  - read_url_content\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );
    expect(
      translateAgentMarkdown(
        "---\nname: both-denied-keys\ntools: [Read, Write, Bash, Grep]\ndisallowedTools: Write\ndisallowed-tools: Bash\n---\nBody\n"
      )
    ).toBe(
      "---\nname: both-denied-keys\ntools:\n  - read_file\n  - grep_search\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    // Surrogate-safe bounding for omitted MCP server names
    expect(boundOmittedMcpServerName("")).toBe("");
    expect(boundOmittedMcpServerName("a".repeat(300)).length).toBe(256);
    const emojiSplitKey = `${"x".repeat(255)}🦀tail`;
    const boundedEmoji = boundOmittedMcpServerName(emojiSplitKey);
    expect(boundedEmoji.length).toBe(255);
    expect(boundedEmoji).toBe("x".repeat(255));

    // Malformed HTTPS URLs rejected on both homepage/repository and `.mcp.json`, plus invalid-config MCP entries
    const malformedUrls = [
      "https:/\t//mcp",
      "https:\\/\\/\\/mcp",
      "https:\\mcp.example.com/mcp",
      "https:/mcp.example.com/mcp",
      "https:mcp.example.com/mcp",
      "https://example.com",
      "https://mcp.example.com/mcp\n",
    ];
    for (const badUrl of malformedUrls) {
      const manifestCheck = projectAntigravityPluginBundle({
        repositoryUrl: badUrl,
        entries: [
          {
            path: ".claude-plugin/plugin.json",
            mode: 0o644,
            bytes: encoder.encode(
              JSON.stringify({
                name: "url-guard",
                homepage: badUrl,
                repository: badUrl,
                author: { name: "RAWR", url: badUrl },
              })
            ),
          },
        ],
      });
      expect(manifestCheck.ok).toBe(true);
      if (!manifestCheck.ok) throw new Error(manifestCheck.detail);
      const parsedPluginJson = JSON.parse(decoder.decode(manifestCheck.entries[0]!.bytes));
      expect(parsedPluginJson).toEqual({
        name: "url-guard",
        author: { name: "RAWR" },
      });
    }

    const longKey = "z".repeat(300);
    const mcpEdgeCases = projectAntigravityPluginBundle({
      repositoryUrl: null,
      entries: [
        {
          path: ".claude-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode(JSON.stringify({ name: "mcp-edges", version: "1.0.0" })),
        },
        {
          path: ".mcp.json",
          mode: 0o644,
          bytes: encoder.encode(
            `{\n  "mcpServers": {\n` +
              `    "": { "url": "https://mcp.linear.app/mcp" },\n` +
              `    "${longKey}": { "url": "https://mcp.linear.app/mcp" },\n` +
              `    "badStringVal": "oops",\n` +
              `    "badNullVal": null,\n` +
              `    "badHeadersScalar": { "url": "https://mcp.linear.app/mcp", "headers": "nope" },\n` +
              `    "badHeaderNumber": { "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": 123 } },\n` +
              `    "badHeaderNull": { "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": null } },\n` +
              `    "badHeaderEmpty": { "url": "https://mcp.linear.app/mcp", "headers": { "Authorization": "" } },\n` +
              `    "badTabSlash": { "url": "https:/\\t//mcp" },\n` +
              `    "badEscapedSlashes": { "url": "https:\\/\\/\\/mcp" },\n` +
              `    "badBackslashes": { "url": "https:\\\\mcp.example.com/mcp" },\n` +
              `    "badSingleSlash": { "url": "https:/mcp.example.com/mcp" },\n` +
              `    "badOpaque": { "url": "https:mcp.example.com/mcp" },\n` +
              `    "goodRemote": { "url": "https://mcp.linear.app/mcp" }\n` +
              `  }\n}\n`
          ),
        },
      ],
    });
    expect(mcpEdgeCases.ok).toBe(true);
    if (!mcpEdgeCases.ok) throw new Error(mcpEdgeCases.detail);
    const emittedMcp = JSON.parse(
      decoder.decode(mcpEdgeCases.entries.find((entry) => entry.path === "mcp_config.json")!.bytes)
    );
    expect(emittedMcp).toEqual({
      mcpServers: {
        goodRemote: { url: "https://mcp.linear.app/mcp" },
      },
    });
    expect(mcpEdgeCases.omittedMcpServers).toEqual([
      { name: "", reason: "invalid-config" },
      { name: "badBackslashes", reason: "non-remote-https-url" },
      { name: "badEscapedSlashes", reason: "non-remote-https-url" },
      { name: "badHeaderEmpty", reason: "invalid-config" },
      { name: "badHeaderNull", reason: "invalid-config" },
      { name: "badHeaderNumber", reason: "invalid-config" },
      { name: "badHeadersScalar", reason: "invalid-config" },
      { name: "badNullVal", reason: "invalid-config" },
      { name: "badOpaque", reason: "non-remote-https-url" },
      { name: "badSingleSlash", reason: "non-remote-https-url" },
      { name: "badStringVal", reason: "invalid-config" },
      { name: "badTabSlash", reason: "non-remote-https-url" },
      { name: "z".repeat(256), reason: "invalid-config" },
    ]);

    // Comments and blank lines inside block sequences, plus KillBash grant and denial
    expect(
      translateAgentMarkdown(
        "---\nname: comment-in-disallowed\ntools: [Read, Bash, Write]\ndisallowedTools:\n- Read\n# keep\n- Bash\n# trailing comment\nmodel: opus\n---\nBody\n"
      )
    ).toBe(
      "---\nname: comment-in-disallowed\ntools:\n  - write_file\n# trailing comment\nmodel: pro\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );
    expect(
      translateAgentMarkdown(
        "---\nname: comment-in-tools\ntools:\n- Read\n\n# comment\n- Task\nmodel: sonnet\n---\nBody\n"
      )
    ).toBe(
      "---\nname: comment-in-tools\ntools:\n  - read_file\n  - invoke_subagent\nmodel: inherit\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );
    expect(translateAgentMarkdown("---\nname: killbash-grant\ntools: KillBash\n---\nBody\n")).toBe(
      "---\nname: killbash-grant\ntools:\n  - manage_task\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );
    expect(
      translateAgentMarkdown(
        "---\nname: killbash-deny\ntools: [Bash, Read]\ndisallowedTools: [KillBash]\n---\nBody\n"
      )
    ).toBe(
      "---\nname: killbash-deny\ntools:\n  - run_command\n  - read_file\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    // __proto__ prototype safety and RFC 9110 header token / CR-LF validation
    const protoAndHeaderCases = projectAntigravityPluginBundle({
      repositoryUrl: null,
      entries: [
        {
          path: ".claude-plugin/plugin.json",
          mode: 0o644,
          bytes: encoder.encode(JSON.stringify({ name: "proto-headers", version: "1.0.0" })),
        },
        {
          path: ".mcp.json",
          mode: 0o644,
          bytes: encoder.encode(
            `{\n  "mcpServers": {\n` +
              `    "__proto__": { "url": "https://mcp.linear.app/mcp" },\n` +
              `    "protoHeader": { "url": "https://mcp.linear.app/mcp", "headers": { "__proto__": "val" } },\n` +
              `    "badHeaderToken": { "url": "https://mcp.linear.app/mcp", "headers": { "Bad Header": "val" } },\n` +
              `    "badHeaderCrLf": { "url": "https://mcp.linear.app/mcp", "headers": { "X-Test": "a\\r\\nb" } },\n` +
              `    "validTokenHeader": { "url": "https://mcp.linear.app/mcp", "headers": { "X-Valid_Token!#$%&'*+-.^|\`~": "ok" } }\n` +
              `  }\n}\n`
          ),
        },
      ],
    });
    expect(({} as Record<string, unknown>).url).toBeUndefined();
    expect(protoAndHeaderCases.ok).toBe(true);
    if (!protoAndHeaderCases.ok) throw new Error(protoAndHeaderCases.detail);
    expect(protoAndHeaderCases.omittedMcpServers).toEqual([
      { name: "__proto__", reason: "invalid-config" },
      { name: "badHeaderCrLf", reason: "invalid-config" },
      { name: "badHeaderToken", reason: "invalid-config" },
      { name: "protoHeader", reason: "invalid-config" },
    ]);
    const validHeaderMcp = JSON.parse(
      decoder.decode(
        protoAndHeaderCases.entries.find((entry) => entry.path === "mcp_config.json")!.bytes
      )
    );
    expect(validHeaderMcp).toEqual({
      mcpServers: {
        validTokenHeader: {
          url: "https://mcp.linear.app/mcp",
          headers: { "X-Valid_Token!#$%&'*+-.^|`~": "ok" },
        },
      },
    });
  });
});
