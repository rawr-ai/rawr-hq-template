import { describe, expect, it } from "bun:test";
import type { Static } from "typebox";
import { Value } from "typebox/value";

import {
  type AntigravityNativeAgentProviderSession,
  type ClaudeNativeAgentProviderSession,
  type CodexNativeAgentProviderSession,
  isNativeAgentProviderFailure,
  type NativeAgentProviderFailure,
  NativeAgentProviderFailureSchema,
  NativeMarketplaceSourceSchema,
  NativeProviderCapabilitiesSchema,
  NativeProviderInventorySchema,
  NativeProviderMarketplaceIdentityInputSchema,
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
        home: "/tmp/codex-home",
      })
    ).toBe(true);
    for (const input of [
      { executablePath: "/opt/rawr/bin/codex", home: "/tmp/codex-home" },
      { home: "." },
      { home: "/" },
      { home: "/opt/rawr/../bin/codex" },
    ]) {
      expect(Value.Check(NativeProviderSessionInputSchema, input)).toBe(false);
    }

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
    };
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
      addMarketplace: true,
      removeMarketplace: true,
      installPlugin: true,
      removePlugin: true,
    };
    const claudeMethods: Readonly<Record<keyof ClaudeNativeAgentProviderSession, true>> = {
      ...codexMethods,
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
                linear: { type: "http", url: "https://mcp.linear.app/mcp" },
                authed: {
                  type: "http",
                  url: "https://${API_HOST:-api.example.com}/mcp",
                  headers: {
                    Authorization: "Bearer ${env:API_TOKEN}",
                    "X-Workspace": "$WORKSPACE_ID",
                  },
                },
              },
            })
          ),
        },
        {
          path: "hooks/hooks.json",
          mode: 0o644,
          bytes: encoder.encode(
            JSON.stringify({
              hooks: {
                PreToolUse: [
                  {
                    matcher: "^Bash$",
                    hooks: [
                      { type: "command", command: "bun ${CLAUDE_PLUGIN_ROOT}/hooks/guard.ts" },
                    ],
                  },
                ],
              },
            })
          ),
        },
        {
          path: "hooks/guard.ts",
          mode: 0o644,
          bytes: encoder.encode(
            'if (!payload.session_id) throw new Error("missing session_id");\n'
          ),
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
          bytes: encoder.encode("# Legacy workflow\n"),
        },
      ],
    });

    expect(projected.ok).toBe(true);
    if (!projected.ok) throw new Error(projected.detail);
    expect(projected.entries.map((entry) => [entry.path, entry.mode])).toEqual([
      ["agents/critic.md", 0o644],
      ["mcp_config.json", 0o644],
      ["plugin.json", 0o644],
      ["scripts/run.sh", 0o755],
      ["skills/research/SKILL.md", 0o644],
    ]);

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
        authed: {
          url: "https://${API_HOST}/mcp",
          headers: {
            Authorization: "Bearer ${API_TOKEN}",
            "X-Workspace": "${WORKSPACE_ID}",
          },
          variables: [
            {
              name: "API_HOST",
              title: "API_HOST",
              description: "Required configuration variable API_HOST",
            },
            {
              name: "API_TOKEN",
              title: "API_TOKEN",
              description: "Required configuration variable API_TOKEN",
            },
            {
              name: "WORKSPACE_ID",
              title: "WORKSPACE_ID",
              description: "Required configuration variable API_TOKEN".replace(
                "API_TOKEN",
                "WORKSPACE_ID"
              ),
            },
          ],
        },
        linear: { url: "https://mcp.linear.app/mcp" },
      },
    });

    const agentText = decoder.decode(
      projected.entries.find((entry) => entry.path === "agents/critic.md")!.bytes
    );
    expect(agentText).toBe(
      "---\nname: critic\ndescription: |\n  Multi-line description\nmodel: pro\ntools:\n  - run_command\n  - manage_task\n  - read_file\n  - write_file\ncolor: red\nsubagent: true\nmainAgent: false\n---\n\n# Critic\n"
    );

    expect(
      translateAgentMarkdown("--- \nname: steward\nmodel: opus # tier comment\n--- \n# Steward\n")
    ).toBe(
      "---\nname: steward\nmodel: pro\ntools:\n  - read_file\n  - edit_file\n  - write_file\n  - run_command\n  - manage_task\n  - search_web\n  - invoke_subagent\nsubagent: true\nmainAgent: false\n---\n# Steward\n"
    );

    expect(
      translateAgentMarkdown(
        "---\nname: inline-comment\ntools: Read, Bash, TodoWrite, Task, AskUserQuestion # core tools\n---\nBody\n"
      )
    ).toBe(
      "---\nname: inline-comment\ntools:\n  - read_file\n  - run_command\n  - manage_task\n  - invoke_subagent\n  - ask_question\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(
      translateAgentMarkdown(
        '---\nname: multiline-flow\ntools: [\n  Read, # read grant\n  "MultiEdit",\n  WebFetch,\n  BashOutput\n]\n---\nBody\n'
      )
    ).toBe(
      "---\nname: multiline-flow\ntools:\n  - read_file\n  - edit_file\n  - search_web\n  - manage_task\nsubagent: true\nmainAgent: false\n---\nBody\n"
    );

    expect(translateAgentMarkdown("---\nname: only-unmapped\ntools: TodoWrite\n---\nBody\n")).toBe(
      "---\nname: only-unmapped\ntools:\n  - read_file\nsubagent: true\nmainAgent: false\n---\nBody\n"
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
});
