import { describe, expect, it } from "bun:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  observePluginRuntime,
  pluginRuntimeDeclaredHookPaths,
  pluginRuntimeFileNeedsBytes,
} from "@habitat-ai/resource-native-agent-provider/plugin-runtime";

const encoder = new TextEncoder();
const codexManifest = ".codex-plugin/plugin.json";
const claudeManifest = ".claude-plugin/plugin.json";
const hooks = (event: string) =>
  JSON.stringify({
    hooks: { [event]: [{ hooks: [{ type: "command", command: "printf ready" }] }] },
  });

function files(input: Record<string, string>): ReadonlyMap<string, Uint8Array> {
  return new Map(Object.entries(input).map(([path, content]) => [path, encoder.encode(content)]));
}

function markdown(name: string): string {
  return `---\nname: ${name}\ndescription: Example registration.\n---\nFollow the example.\n`;
}

describe("observing native plugin registrations", () => {
  it("uses Codex frontmatter for skills and global MCP keys for servers", () => {
    const manifest = '{"name": "example", "skills": "./skills/", "mcpServers": "./.mcp.json"}\n';
    const observation = observePluginRuntime(
      "codex",
      "example",
      files({
        [codexManifest]: manifest,
        ".mcp.json": '{"mcpServers":{"server":{"command":"echo","args":["ready"]}}}',
        "skills/folder/SKILL.md": markdown("effective-name"),
        "skills/fallback/SKILL.md": "---\ndescription: A skill without an explicit name.\n---\n",
        "skills/folder/references/supplement.md": "Supplementary material",
      })
    );

    expect(observation).toEqual({
      capabilities: [
        { surface: "mcp", name: "server" },
        { surface: "skill", name: "example:effective-name" },
        { surface: "skill", name: "example:fallback" },
      ],
      unobserved: [],
    });
  });

  it("uses Claude's namespaced skill, command, agent, style, MCP and hook-loader keys", () => {
    const observation = observePluginRuntime(
      "claude",
      "example",
      files({
        [claudeManifest]:
          '{"name":"example","mcpServers":{"second":{"url":"https://mcp.example.com","type":"http"}}}',
        ".mcp.json": '{"mcpServers":{"server":{"command":"echo"}}}',
        "skills/skill-folder/SKILL.md": markdown("skill-name"),
        "commands/command-file.md": "---\ndescription: Example command.\n---\nShow the example.\n",
        "agents/agent-file.md": markdown("'agent-name'"),
        "output-styles/style-file.md": markdown('"Read Aloud"'),
        "hooks/hooks.json": hooks("SessionStart"),
      })
    );

    expect(observation.capabilities).toEqual([
      { surface: "agent", name: "example:agent-name" },
      { surface: "hook-loader", name: "example" },
      { surface: "mcp", name: "plugin:example:second" },
      { surface: "mcp", name: "plugin:example:server" },
      { surface: "output-style", name: "example:Read Aloud" },
      { surface: "skill", name: "example:command-file" },
      { surface: "skill", name: "example:skill-name" },
    ]);
    expect(observation.unobserved).toEqual([]);
    expect(
      observePluginRuntime(
        "claude",
        "example",
        files({
          [claudeManifest]: '{"name":"example"}',
          "hooks/hooks.json": hooks("UserPromptSubmit"),
        })
      ).capabilities
    ).toEqual([{ surface: "hook-loader", name: "example" }]);
  });

  it("keeps Claude marketplace aliases visible while using the actual manifest namespace", () => {
    const observation = observePluginRuntime(
      "claude",
      "alias",
      files({
        [claudeManifest]: '{"name":"example"}',
        "skills/folder/SKILL.md": markdown("named"),
      })
    );
    expect(observation.capabilities).toEqual([{ surface: "skill", name: "example:named" }]);
    expect(observation.unobserved).toContain(
      "Plugin manifest and marketplace selector names differ in .claude-plugin/plugin.json"
    );
  });

  it("reports unsupported path declarations and avoids guessing replaced defaults", () => {
    const codex = observePluginRuntime(
      "codex",
      "example",
      files({
        [codexManifest]: '{"name":"example","skills":"./extra/","mcpServers":"./elsewhere.json"}',
        "skills/folder/SKILL.md": markdown("named"),
        ".mcp.json": '{"existing":{"command":"echo"}}',
      })
    );
    expect(codex.capabilities).toEqual([]);
    expect(codex.unobserved).toEqual([
      "Unsupported MCP declaration in plugin.json#mcpServers",
      "Unsupported skill path declaration in plugin.json#skills",
    ]);

    const claude = observePluginRuntime(
      "claude",
      "example",
      files({
        [claudeManifest]:
          '{"name":"example","skills":"./extra/","agents":"./extra/","commands":{"alias":{"content":"Example"}}}',
        "agents/agent.md": markdown("agent"),
        "commands/command.md": markdown("command"),
        "skills/folder/SKILL.md": markdown("named"),
      })
    );
    expect(claude.capabilities).toEqual([{ surface: "skill", name: "example:named" }]);
    expect(claude.unobserved).toEqual([
      "Unsupported component path declaration in plugin.json#agents",
      "Unsupported component path declaration in plugin.json#commands",
      "Unsupported skill path declaration in plugin.json#skills",
    ]);
  });

  it("reports connector declarations and aliases as unobserved and respects explicit empty Codex hooks", () => {
    const observation = observePluginRuntime(
      "codex",
      "example",
      files({
        [codexManifest]: '{"name":"example","hooks":{"hooks":{}},"pluginAliases":["old"]}',
        ".app.json": '{"apps":{"connector":{"id":"app_example"}}}',
        "hooks/hooks.json": hooks("SessionStart"),
        "skills/skill/agents/openai.yaml": "policy:\n  allow_implicit_invocation: false\n",
        "skills/skill/SKILL.md": markdown("name"),
      })
    );
    expect(observation.capabilities).toEqual([{ surface: "skill", name: "example:name" }]);
    expect(observation.unobserved).toEqual([
      "Unobserved manifest field in .codex-plugin/plugin.json#pluginAliases",
      "Unobserved plugin effects in .app.json",
      "Unobserved plugin effects in skills/skill/agents/openai.yaml",
    ]);
    expect(observation.hooks).toBeUndefined();
  });

  it("matches exact Codex command declarations across sources and distinguishes a guarded wrapper", () => {
    const bare =
      'PATH="$HOME/.local/bin:$PATH" exec "$HOME/.local/bin/agent-bus" compact-context --runtime codex';
    const guarded = '[ -x "$HOME/.local/bin/agent-bus" ] || exit 0; ' + bare;
    const declaration = (command: string) => ({
      hooks: { SessionStart: [{ matcher: "^compact$", hooks: [{ type: "command", command }] }] },
    });
    const defaultPath = "hooks/hooks.json";
    const standalone = observePluginRuntime(
      "codex",
      "standalone",
      files({
        [codexManifest]: '{"name":"standalone"}',
        [defaultPath]: JSON.stringify(declaration(bare)),
      })
    );
    const withInline = (command: string) =>
      observePluginRuntime(
        "codex",
        "candidate",
        files({
          [codexManifest]: JSON.stringify({ name: "candidate", hooks: declaration(command) }),
          [defaultPath]: hooks("UserPromptSubmit"),
        })
      );
    expect(pluginRuntimeFileNeedsBytes("codex", defaultPath)).toBe(true);
    expect(standalone.hooks).toEqual([
      {
        event: "SessionStart",
        matcher: "^compact$",
        actionDigest: createHash("sha256").update(bare).digest("hex"),
      },
    ]);
    expect(withInline(bare).hooks).toEqual(standalone.hooks);
    expect(withInline(guarded).hooks).toEqual([
      {
        event: "SessionStart",
        matcher: "^compact$",
        actionDigest: createHash("sha256").update(guarded).digest("hex"),
      },
    ]);
    expect(withInline(guarded).capabilities).toEqual([]);
    expect(withInline(guarded).hookExecutionTrust).toBe("unobserved");
    expect(withInline(guarded).unobserved).toEqual([]);
  });

  it("binds only the declared hook JSON paths and merges Claude hook sources", () => {
    const defaultPath = "hooks/hooks.json";
    const extraPath = "config/extra.json";
    const additional = {
      UserPromptSubmit: [{ hooks: [{ type: "command", command: "printf ready" }] }],
    };
    const manifest = JSON.stringify({
      name: "example",
      hooks: ["./config/extra.json", additional, "../outside.json", "./config/missing.json"],
    });
    expect(pluginRuntimeDeclaredHookPaths("claude", encoder.encode(manifest))).toEqual([
      extraPath,
      "config/missing.json",
    ]);
    expect(pluginRuntimeDeclaredHookPaths("codex", encoder.encode(manifest))).toEqual([]);
    const payload = {
      [claudeManifest]: manifest,
      [defaultPath]: hooks("SessionStart"),
      [extraPath]: hooks("PostToolUse"),
    };
    const claude = observePluginRuntime("claude", "example", files(payload));
    expect(claude.hooks?.map(({ event }) => event)).toEqual([
      "SessionStart",
      "PostToolUse",
      "UserPromptSubmit",
    ]);
    expect(claude.capabilities).toEqual([{ surface: "hook-loader", name: "example" }]);
    expect(claude.unobserved).toEqual([
      "Unsupported hook path declaration in plugin.json#hooks",
      "Unsupported or unread hook declaration in config/missing.json",
    ]);

    const codex = observePluginRuntime(
      "codex",
      "example",
      files({
        ...payload,
        [codexManifest]: JSON.stringify({ name: "example", hooks: ["./config/extra.json"] }),
      })
    );
    expect(codex.hooks?.map(({ event }) => event)).toEqual(["PostToolUse"]);
  });

  it.each(["codex", "claude"] as const)(
    "qualifies plain absolute hook invocations for %s",
    (provider) => {
      const declared = (plugin: string, command: string, matcher: unknown = "^compact$") => {
        const events = { SessionStart: [{ matcher, hooks: [{ type: "command", command }] }] };
        return observePluginRuntime(
          provider,
          plugin,
          files({
            [provider === "codex" ? codexManifest : claudeManifest]: JSON.stringify({
              name: plugin,
              hooks: provider === "codex" ? { hooks: events } : events,
            }),
          })
        );
      };
      const plain = "/opt/tools/bin/guard --check";
      for (const command of [
        plain,
        "/opt/tools/bin/guard --config=/etc/guard/conf",
        "/opt/tools/bin/guard --threshold=85%",
        "/opt/tools/bin/guard -c guard",
        "/bin/sh -C /opt/tools/check",
        "/bin/sh -- /opt/tools/check -c",
      ]) {
        const first = declared("first", command);
        expect(declared("second", command)).toMatchObject({ hooks: first.hooks });
        expect(first.hooks?.[0]).toEqual({
          event: "SessionStart",
          matcher: "^compact$",
          actionDigest: createHash("sha256").update(command).digest("hex"),
          comparableAcrossPackages: true,
        });
        expect(first.hookExecutionTrust).toBe("unobserved");
        expect(first.unobserved).toEqual([]);
      }
      expect(declared("first", "/opt/tools/bin/guard  --check").hooks?.[0]?.actionDigest).not.toBe(
        declared("first", plain).hooks?.[0]?.actionDigest
      );
      for (const command of [
        "guard --check",
        "./hooks/guard --check",
        "/opt/tools/bin/guard ./hooks/config",
        "/opt/tools/bin/guard hooks/config",
        "/opt/tools/bin/guard --config=hooks/config",
        "/opt/tools/../bin/guard --check",
        "/opt/tools/bin/guard --config=guard.json",
        '"/opt/tools/bin/guard" --check',
        '/opt/tools/bin/guard "--check"',
        '/opt/tools/bin/guard "${PLUGIN_ROOT}"',
        "PATH=custom /opt/tools/bin/guard --check",
        "/opt/tools/bin/guard --check >/tmp/log",
        "/opt/tools/bin/guard --check | /bin/cat",
        "[ -x /opt/tools/bin/guard ] && /opt/tools/bin/guard --check",
      ]) {
        const first = declared("first", command).hooks?.[0];
        expect(declared("second", command).hooks?.[0]).toEqual(first);
        expect(first?.actionDigest).toBe(createHash("sha256").update(command).digest("hex"));
        expect(first?.comparableAcrossPackages).toBeUndefined();
      }
      for (const [command, invocationUnobserved] of [
        ["/bin/sh -c guard", "shell-command"],
        ["/bin/bash -lc guard", "shell-command"],
        ["/usr/bin/env guard", "environment-launcher"],
        ["/usr/bin/env -S guard", "environment-launcher"],
        ["/opt/tools/bin/guard %PATH%", "argument-substitution"],
        ["/opt/tools/bin/guard --config=cache-%DATA_ROOT%", "argument-substitution"],
        ["/opt/tools/bin/guard $PATH", "argument-substitution"],
        ["/opt/tools/bin/guard ${CACHE_FILE}", "argument-substitution"],
        ["/opt/tools/bin/guard $(some-command)", "argument-substitution"],
      ] as const) {
        const first = declared("first", command);
        expect(declared("second", command).hooks).toEqual(first.hooks);
        expect(first.hooks?.[0]).toEqual({
          event: "SessionStart",
          matcher: "^compact$",
          actionDigest: createHash("sha256").update(command).digest("hex"),
          invocationUnobserved,
        });
        expect(first.unobserved).toEqual([]);
      }
      const malformed = declared("first", plain, 1);
      expect(malformed.hooks?.[0]).toEqual({
        event: "SessionStart",
        matcher: null,
        actionDigest: null,
      });
      const unsupported = declared("first", plain, "[");
      expect(unsupported.hooks?.[0]).toEqual({
        event: "SessionStart",
        matcher: "[",
        actionDigest: createHash("sha256").update(plain).digest("hex"),
      });
      for (const observation of [malformed, unsupported, declared("first", plain, null)]) {
        expect(observation.unobserved).toContain(
          "Unobserved hook matcher in plugin.json#hooks#SessionStart"
        );
      }
    }
  );

  it.each(["codex", "claude"] as const)(
    "compares validated handler settings for %s",
    (provider) => {
      const command = "/usr/bin/echo ready";
      const declared = (
        name: string,
        settings: Record<string, unknown> = {},
        group: Record<string, unknown> = {}
      ) => {
        const events = {
          SessionStart: [{ ...group, hooks: [{ type: "command", command, ...settings }] }],
        };
        return observePluginRuntime(
          provider,
          name,
          files({
            [provider === "codex" ? codexManifest : claudeManifest]: JSON.stringify({
              name,
              hooks: provider === "codex" ? { hooks: events } : events,
            }),
          })
        ).hooks?.[0];
      };

      const settings = { timeout: 5, async: false, statusMessage: "Checking" };
      const left = declared("first", settings);
      assert(left?.comparableAcrossPackages === true);
      expect(declared("second", { statusMessage: "Checking", async: false, timeout: 5 })).toEqual(
        left
      );
      expect(declared("first")?.actionDigest).toBe(
        createHash("sha256").update(command).digest("hex")
      );
      for (const matcher of ["*", ""]) {
        const first = declared("first", settings, { matcher });
        expect(first).toEqual({ ...left, matcher });
        expect(declared("second", settings, { matcher })).toEqual(first);
      }
      for (const different of [
        {},
        { ...settings, timeout: 99 },
        { ...settings, async: true },
        { ...settings, statusMessage: "Waiting" },
      ]) {
        const right = declared("second", different);
        expect(right?.comparableAcrossPackages).toBe(true);
        expect(right?.actionDigest).not.toBe(left.actionDigest);
      }

      for (const unsupported of [
        { timeout: 0 },
        { timeout: 0.5 },
        { timeout: "5" },
        { async: "false" },
        { statusMessage: 42 },
        { statusMessage: "\uD800" },
        { asyncRewake: true },
        { shell: "bash" },
      ]) {
        expect(declared("first", unsupported)?.comparableAcrossPackages).toBeUndefined();
      }
      expect(
        declared("first", settings, { env: { CHECK: "1" } })?.comparableAcrossPackages
      ).toBeUndefined();
    }
  );

  it("retains a known hook event and matcher when the action is unsupported", () => {
    const observation = observePluginRuntime(
      "codex",
      "example",
      files({
        [codexManifest]: JSON.stringify({
          name: "example",
          hooks: {
            hooks: {
              SessionStart: [
                {
                  matcher: "^compact$",
                  hooks: [
                    { type: "prompt", prompt: "Private prompt" },
                    {
                      type: "command",
                      command: "printf ready",
                      commandWindows: "Write-Output ready",
                    },
                  ],
                },
                { matcher: "^resume$" },
              ],
            },
          },
        }),
      })
    );
    expect(observation.hooks).toEqual([
      { event: "SessionStart", matcher: "^compact$", actionDigest: null },
      { event: "SessionStart", matcher: "^compact$", actionDigest: null },
      { event: "SessionStart", matcher: "^resume$", actionDigest: null },
    ]);
    expect(observation.unobserved).toContain(
      "Unobserved hook action in plugin.json#hooks#SessionStart"
    );
    expect(JSON.stringify(observation)).not.toContain("printf ready");
    expect(JSON.stringify(observation)).not.toContain("Private prompt");
  });

  it("reports unknown manifest precedence and unsupported YAML without guessing a name", () => {
    const payload = files({
      [codexManifest]: '{"name":"example"}',
      "plugin.json": '{"name":"preferred","version":"1.0.0"}',
      "skills/fallback/SKILL.md": markdown("declared"),
    });
    expect(observePluginRuntime("codex", "example", payload)).toEqual({
      capabilities: [],
      unobserved: ["Unsupported Codex root manifest in plugin.json"],
    });
    const observation = observePluginRuntime(
      "claude",
      "example",
      files({
        [claudeManifest]: '{"name":"example"}',
        "skills/fallback/SKILL.md": "---\nname: *alias\ndescription: Some description.\n---\n",
        "skills/other/SKILL.md": "---\nname: one\nname: two\n---\n",
      })
    );
    expect(observation.capabilities).toEqual([]);
    expect(observation.unobserved).toHaveLength(2);
  });
});
