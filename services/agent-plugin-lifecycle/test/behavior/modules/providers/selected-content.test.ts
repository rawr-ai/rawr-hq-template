import { Value } from "typebox/value";
import { describe, expect, it } from "vitest";
import { parseOwnershipIdentity } from "../../../../src/service/model/policy/release-identity";
import {
  type SelectedContent,
  SelectedContentSchema,
} from "../../../../src/service/modules/providers/model/dto/selected-content";
import {
  marketplaceSourceMatches,
  verificationFiles,
} from "../../../../src/service/modules/providers/model/policy/native-state";
import {
  extractPluginHostMcpServers,
  sameSelectedContent,
  validateSelectedContent,
} from "../../../../src/service/modules/providers/model/policy/selected-content";
import {
  member,
  selectedContent,
  selectedContentWithHostMcp,
  selectedContentWithMcp,
} from "../../../support/modules/providers/fixture";

describe("selected provider content", () => {
  it("derives one bounded full-payload verification set for each provider", () => {
    const selected = selectedContent();
    expect(validateSelectedContent(selected)).toEqual([]);
    expect(verificationFiles(selected.members[0]!, "codex")?.map((file) => file.path)).toEqual([
      ".claude-plugin/plugin.json",
      ".codex-plugin/plugin.json",
      "skills/cognition/SKILL.md",
      "skills/cognition/references/guide.md",
    ]);
    expect(verificationFiles(selected.members[0]!, "claude")?.map((file) => file.path)).toEqual([
      ".claude-plugin/plugin.json",
      ".codex-plugin/plugin.json",
      "skills/cognition/SKILL.md",
      "skills/cognition/references/guide.md",
    ]);
    expect(
      verificationFiles(selected.members[0]!, "antigravity")?.map((file) => file.path)
    ).toEqual(["plugin.json", "skills/cognition/SKILL.md", "skills/cognition/references/guide.md"]);

    const localSelected = selectedContent(["cognition"], {
      kind: "local",
      root: "/private/tmp/rawr-provider-test/.rawr-agent-plugin-marketplace",
    });
    const gitPluginJson = verificationFiles(selected.members[0]!, "antigravity")?.find(
      (entry) => entry.path === "plugin.json"
    );
    const localPluginJson = verificationFiles(localSelected.members[0]!, "antigravity")?.find(
      (entry) => entry.path === "plugin.json"
    );
    expect(gitPluginJson).toBeDefined();
    expect(localPluginJson).toBeDefined();
    expect(gitPluginJson?.contentDigest).not.toBe(localPluginJson?.contentDigest);

    const withMcp = selectedContentWithMcp(["cognition"], {
      cognition: {
        loopback: { url: "http://127.0.0.1:8096/mcp" },
        sseLegacy: { type: "sse", url: "https://sse.example.com/events" },
        tokenGated: {
          url: "https://api.example.com/mcp",
          headers: { Authorization: "Bearer ${API_TOKEN}" },
        },
        linear: { type: "http", url: "https://mcp.linear.app/mcp" },
      },
    });
    expect(withMcp.members[0]?.antigravityOmittedMcpServers).toEqual([
      { name: "loopback", reason: "non-remote-https-url" },
      { name: "sseLegacy", reason: "unsupported-transport" },
      { name: "tokenGated", reason: "requires-variables" },
    ]);
    expect(validateSelectedContent(withMcp)).toEqual([]);

    const oversizedAndEmptyMcp = selectedContentWithMcp(["cognition"], {
      cognition: {
        "": { url: "https://mcp.linear.app/mcp" },
        [`${"k".repeat(300)}`]: { url: "https://mcp.linear.app/mcp" },
        [`${"k".repeat(256)}other`]: { url: "https://mcp.linear.app/mcp" },
        badHeader: { url: "https://mcp.linear.app/mcp", headers: { Authorization: 123 } },
      },
    });
    expect(oversizedAndEmptyMcp.members[0]?.antigravityOmittedMcpServers).toEqual([
      { name: "", reason: "invalid-config" },
      { name: "badHeader", reason: "invalid-config" },
      { name: "k".repeat(256), reason: "invalid-config" },
    ]);
    expect(validateSelectedContent(oversizedAndEmptyMcp)).toEqual([]);
    expect(
      validateSelectedContent({
        ...withMcp,
        members: [
          {
            ...withMcp.members[0]!,
            antigravityOmittedMcpServers: [
              ...withMcp.members[0]!.antigravityOmittedMcpServers,
            ].reverse(),
          },
        ],
      })
    ).toContainEqual(expect.objectContaining({ code: "DesiredContentInvalid" }));
  });

  it("rejects duplicate ownership names before native inspection", () => {
    const cognition = member("cognition");
    const docs = member("docs");
    const invalid = Object.freeze({
      ...selectedContent(["cognition", "docs"]),
      members: Object.freeze([
        Object.freeze({ ...cognition, aliases: Object.freeze([ownershipIdentity("shared")]) }),
        Object.freeze({ ...docs, aliases: Object.freeze([ownershipIdentity("shared")]) }),
      ]),
    });
    expect(validateSelectedContent(invalid)).toContainEqual(
      expect.objectContaining({ code: "DesiredContentInvalid", pluginId: "docs" })
    );
  });

  it("accepts Codex Git observations without a ref only when the repository URL matches", () => {
    const desired = selectedContent().marketplace.source;
    if (desired.kind !== "git") throw new Error("Expected the Git marketplace fixture");
    expect(
      marketplaceSourceMatches(
        "codex",
        {
          identity: "rawr-hq",
          source: { kind: "git", repositoryUrl: desired.repositoryUrl, revision: null },
          installedRoot: "/tmp/codex-home/marketplaces/rawr-hq",
        },
        desired
      )
    ).toBe(true);
    expect(
      marketplaceSourceMatches(
        "codex",
        {
          identity: "rawr-hq",
          source: {
            kind: "git",
            repositoryUrl: "https://example.com/unrelated.git",
            revision: null,
          },
          installedRoot: "/tmp/codex-home/marketplaces/rawr-hq",
        },
        desired
      )
    ).toBe(false);
  });

  it("derives selection kind and release-set presence from one TypeBox union", () => {
    const complete = selectedContent();
    const targeted = selectedContent(["cognition"], complete.marketplace.source, "targeted");
    expect(Value.Check(SelectedContentSchema, complete)).toBe(true);
    expect(Value.Check(SelectedContentSchema, targeted)).toBe(true);
    expect(Value.Check(SelectedContentSchema, { ...complete, releaseSetDigest: null })).toBe(false);
    expect(
      Value.Check(SelectedContentSchema, {
        ...targeted,
        releaseSetDigest: complete.releaseSetDigest,
      })
    ).toBe(false);
  });

  it("keeps the native Git tag distinct from the exact selected commit", () => {
    const selected = selectedContent();
    if (selected.marketplace.source.kind !== "git") {
      throw new Error("Expected the Git marketplace fixture");
    }

    expect(selected.marketplace.source.revision).toBe("agent-plugins-v1");
    expect(selected.marketplace.source.revision).not.toBe(selected.sourceCommit);
    expect(Value.Check(SelectedContentSchema, selected)).toBe(true);
    expect(validateSelectedContent(selected)).toEqual([]);
  });

  it("keeps canonical member, alias, and manifest order in Provider policy", () => {
    const cognition = member("cognition");
    const docs = member("docs");
    const selected = selectedContent(["cognition", "docs"]);
    const candidates = [
      {
        ...selected,
        members: [docs, cognition],
      },
      {
        ...selectedContent(),
        members: [
          { ...cognition, aliases: [ownershipIdentity("zulu"), ownershipIdentity("alpha")] },
        ],
      },
      {
        ...selectedContent(),
        members: [{ ...cognition, manifest: [...cognition.manifest].reverse() }],
      },
      {
        ...selectedContent(),
        members: [
          {
            ...cognition,
            antigravityManifest:
              cognition.antigravityManifest === null
                ? null
                : [...cognition.antigravityManifest].reverse(),
          },
        ],
      },
    ];

    for (const candidate of candidates) {
      expect(Value.Check(SelectedContentSchema, candidate)).toBe(true);
      expect(validateSelectedContent(candidate)).toContainEqual(
        expect.objectContaining({ code: "DesiredContentInvalid" })
      );
    }
  });

  it("rejects duplicate member identities and manifest paths in Provider policy", () => {
    const cognition = member("cognition");
    const docs = member("docs");
    const firstManifestEntry = cognition.manifest[0];
    if (firstManifestEntry === undefined) throw new Error("Expected a selected manifest entry");

    const duplicateMember = {
      ...selectedContent(["cognition", "docs"]),
      members: [cognition, { ...docs, pluginId: cognition.pluginId }],
    };
    const duplicateManifestPath = {
      ...selectedContent(),
      members: [
        {
          ...cognition,
          manifest: [
            firstManifestEntry,
            {
              ...firstManifestEntry,
              byteLength: firstManifestEntry.byteLength + 1,
              contentDigest: `sha256_${"f".repeat(64)}`,
            },
            ...cognition.manifest.slice(1),
          ],
        },
      ],
    };

    for (const candidate of [duplicateMember, duplicateManifestPath]) {
      expect(Value.Check(SelectedContentSchema, candidate)).toBe(true);
      expect(validateSelectedContent(candidate)).toContainEqual(
        expect.objectContaining({ code: "DesiredContentInvalid" })
      );
    }
  });

  it("admits manifest path structure before Provider path policy", () => {
    const cognition = member("cognition");
    const firstManifestEntry = cognition.manifest[0];
    if (firstManifestEntry === undefined) throw new Error("Expected a selected manifest entry");
    const candidate = {
      ...selectedContent(),
      members: [
        {
          ...cognition,
          manifest: [{ ...firstManifestEntry, path: "cafe\u0301/skill.md" }],
        },
      ],
    };

    expect(Value.Check(SelectedContentSchema, candidate)).toBe(true);
    expect(validateSelectedContent(candidate)).toContainEqual(
      expect.objectContaining({
        code: "DesiredContentInvalid",
        detail: "Selected manifest paths must be canonical release-relative paths.",
      })
    );
  });

  it("compares canonical semantic fields independently of object key order", () => {
    const selected = selectedContent();
    if (selected.selectionKind !== "complete-set") {
      throw new Error("Expected the complete-set fixture");
    }
    const reordered: SelectedContent = Object.freeze({
      hostMcpServers: selected.hostMcpServers,
      members: selected.members,
      marketplace: Object.freeze({
        source: selected.marketplace.source,
        identity: selected.marketplace.identity,
      }),
      releaseSetDigest: selected.releaseSetDigest,
      selectionKind: selected.selectionKind,
      releaseInputDigest: selected.releaseInputDigest,
      sourceTree: selected.sourceTree,
      sourceCommit: selected.sourceCommit,
      repositoryIdentity: selected.repositoryIdentity,
      contentAuthority: selected.contentAuthority,
    });
    expect(sameSelectedContent(selected, reordered)).toBe(true);
  });

  it("extracts canonical loopback HTTP hostMcpServers solely from package.json rawr.pluginContent.hostMcpServers", () => {
    const selected = selectedContentWithHostMcp(["agent-bus", "cognition", "docs"], {
      "agent-bus": {
        hostMcpServers: {
          "z-ipv6": { type: "http", url: "http://[::1]:8098/mcp" },
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
          "local-host": { type: "http", url: "http://localhost:8097" },
        },
      },
      cognition: {
        packageJson: {
          name: "@rawr-hq/plugin-cognition",
          version: "0.0.0",
          rawr: { kind: "agent", pluginContent: { version: 1 } },
        },
        claudePluginJson: { name: "cognition", provider: "claude", mcpServers: "./.mcp.json" },
        mcpJson: {
          mcpServers: {
            "bundled-mcp": { type: "http", url: "http://127.0.0.1:8099/mcp" },
          },
        },
      },
    });
    expect(validateSelectedContent(selected)).toEqual([]);
    expect(selected.hostMcpServers).toEqual([
      {
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      },
      {
        name: "local-host",
        url: "http://localhost:8097/",
        ownerPluginId: "agent-bus",
      },
      {
        name: "z-ipv6",
        url: "http://[::1]:8098/mcp",
        ownerPluginId: "agent-bus",
      },
    ]);
  });

  it("rejects invalid package.json hostMcpServers shapes, port 80, non-loopback URLs, and manifest collisions", () => {
    const encoder = new TextEncoder();
    const validClaude = encoder.encode('{"name":"agent-bus","provider":"claude"}\n');
    const validCodex = encoder.encode('{"name":"agent-bus","provider":"codex"}\n');

    for (const badPackageJson of [
      { rawr: { pluginContent: { hostMcpServers: [] } } },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: { AgentBus: { type: "http", url: "http://127.0.0.1:8096/mcp" } },
          },
        },
      },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: { "agent.bus": { type: "http", url: "http://127.0.0.1:8096/mcp" } },
          },
        },
      },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: { "agent-bus": { type: "sse", url: "http://127.0.0.1:8096/mcp" } },
          },
        },
      },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: {
              "agent-bus": {
                type: "http",
                url: "http://127.0.0.1:8096/mcp",
                headers: {},
              },
            },
          },
        },
      },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: { "agent-bus": { type: "http", url: "http://localhost:80/mcp" } },
          },
        },
      },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: { "agent-bus": { type: "http", url: "http://127.0.0.1/mcp" } },
          },
        },
      },
      {
        rawr: {
          pluginContent: {
            hostMcpServers: { "agent-bus": { type: "http", url: "https://mcp.example.com/mcp" } },
          },
        },
      },
    ]) {
      expect(
        extractPluginHostMcpServers({
          pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
          packageJsonBytes: encoder.encode(JSON.stringify(badPackageJson)),
          claudeManifestBytes: validClaude,
          codexManifestBytes: validCodex,
        }).ok
      ).toBe(false);
    }

    const validPackage = encoder.encode(
      JSON.stringify({
        rawr: {
          pluginContent: {
            hostMcpServers: { "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" } },
          },
        },
      })
    );
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: validClaude,
        codexManifestBytes: validCodex,
        mcpConfigBytes: encoder.encode(
          JSON.stringify({
            mcpServers: { "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" } },
          })
        ),
      }).ok
    ).toBe(false);
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: encoder.encode(
          JSON.stringify({
            name: "agent-bus",
            mcpServers: { "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" } },
          })
        ),
        codexManifestBytes: validCodex,
      }).ok
    ).toBe(false);
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: validClaude,
        codexManifestBytes: encoder.encode(
          JSON.stringify({
            name: "agent-bus",
            mcpServers: { "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" } },
          })
        ),
      }).ok
    ).toBe(false);
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: validClaude,
        codexManifestBytes: validCodex,
        mcpConfigBytes: encoder.encode(
          JSON.stringify({
            mcpServers: { "agent-bus": { command: "node", args: ["server.js"] } },
          })
        ),
      }).ok
    ).toBe(false);
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: validClaude,
        codexManifestBytes: validCodex,
        mcpConfigBytes: encoder.encode(
          JSON.stringify({
            mcpServers: { "agent-bus": { type: "http", url: "https://mcp.example.com/mcp" } },
          })
        ),
      }).ok
    ).toBe(false);
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: encoder.encode(
          JSON.stringify({
            name: "agent-bus",
            mcpServers: "./other.json",
          })
        ),
        codexManifestBytes: validCodex,
      }).ok
    ).toBe(false);
    expect(
      extractPluginHostMcpServers({
        pluginId: "agent-bus" as SelectedContent["members"][number]["pluginId"],
        packageJsonBytes: validPackage,
        claudeManifestBytes: validClaude,
        codexManifestBytes: encoder.encode(
          JSON.stringify({
            name: "agent-bus",
            mcpServers: null,
          })
        ),
      }).ok
    ).toBe(false);
  });

  it("rejects duplicate host MCP server names across selected plugins with DesiredContentInvalid", () => {
    const duplicated = selectedContentWithHostMcp(["agent-bus", "docs"], {
      "agent-bus": {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
        },
      },
      docs: {
        hostMcpServers: {
          "agent-bus": { type: "http", url: "http://127.0.0.1:8097/mcp" },
        },
      },
    });
    expect(validateSelectedContent(duplicated)).toContainEqual(
      expect.objectContaining({
        code: "DesiredContentInvalid",
        pluginId: "docs",
      })
    );
  });
});

function ownershipIdentity(value: string) {
  const parsed = parseOwnershipIdentity(value);
  if (!parsed.ok) throw new Error(`Invalid ownership identity fixture: ${value}`);
  return parsed.value;
}
