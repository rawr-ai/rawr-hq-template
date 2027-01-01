import { afterEach, describe, expect, it } from "bun:test";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { projectAntigravityPluginBundle } from "@habitat-ai/resource-native-agent-provider";
import { Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { makeNodeAntigravityNativeAgentProviderResource } from "../index";
import {
  AgyHostFailure,
  createSampleMarketplace,
  failure,
  hostDeadline,
  makeRoot,
  readSampleSourceEntries,
  removeRoots,
} from "./fixtures";

function requireAgy(): string {
  const command = process.env.HABITAT_ACCEPTANCE_AGY_BIN;
  if (!command || !path.isAbsolute(command)) {
    throw new Error("Set HABITAT_ACCEPTANCE_AGY_BIN to an absolute agy executable path");
  }
  try {
    if (!statSync(command).isFile()) throw new Error("Expected a regular file");
    accessSync(command, constants.X_OK);
  } catch (cause) {
    throw new Error("HABITAT_ACCEPTANCE_AGY_BIN must name an executable file", { cause });
  }
  return command;
}

const command = requireAgy();
afterEach(removeRoots);

// The provider can spend five seconds escalating termination and another second
// observing its group. Leave time for both and fixture removal before Bun intervenes.
const workMs = 17_000;
const testMs = 25_000;

function hostSteps() {
  const within = hostDeadline(workMs);
  return <A, E>(step: string, operation: Effect.Effect<A, E>) =>
    Effect.runPromise(within(step, operation));
}

// Keep an independent CLI observation, with the same scoped child lifetime as the provider.
function native(args: readonly string[], cwd: string, home: string) {
  return Effect.gen(function* () {
    const child = yield* ChildProcess.make(command, args, {
      cwd,
      env: { HOME: home },
      extendEnv: true,
      stdin: "ignore",
      forceKillAfter: "5 seconds",
    });
    const readOutput = (channel: "stdout" | "stderr") => {
      let bytes = 0;
      return child[channel].pipe(
        Stream.tap((chunk) => {
          bytes += chunk.byteLength;
          return bytes > 1_048_576
            ? Effect.fail(
                new AgyHostFailure({
                  message: `agy ${args.join(" ")} exceeded 1 MiB of output on ${channel}`,
                })
              )
            : Effect.void;
        }),
        Stream.decodeText(),
        Stream.mkString
      );
    };
    const [stdout, stderr, code] = yield* Effect.all(
      [readOutput("stdout"), readOutput("stderr"), child.exitCode],
      { concurrency: "unbounded" }
    );
    if (Number(code) !== 0) {
      return yield* new AgyHostFailure({
        message: `agy ${args.join(" ")} exited ${code}: ${stderr.trim()}`,
      });
    }
    return stdout;
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));
}

describe("antigravity-effect-platform-node", () => {
  it("converges end-to-end against real host agy in a disposable temp home with zero sidecars", {
    timeout: testMs,
  }, async () => {
    const run = hostSteps();
    const root = await makeRoot();
    const disposableHome = path.join(root, "antigravity");
    await mkdir(path.join(disposableHome, ".gemini"), { recursive: true });

    const marketplaceDir = await createSampleMarketplace(path.join(root, "marketplace"), "rawr-hq");

    const session = await run(
      "acquire plugin session",
      makeNodeAntigravityNativeAgentProviderResource({
        command,
      }).acquire({ home: disposableHome, disposableRoot: root })
    );

    const probed = await run("probe", session.probe());
    expect(probed.provider).toBe("antigravity");
    expect(probed.version.length).toBeGreaterThan(0);

    const guardPath = path.join(
      marketplaceDir,
      "plugins",
      "agents",
      "cognition",
      "hooks",
      "guard.ts"
    );
    const guardBytes = await readFile(guardPath);
    await rm(guardPath);
    const rejected = await run(
      "reject missing guard",
      Effect.exit(session.addMarketplace({ kind: "local", root: marketplaceDir }))
    );
    expect(failure(rejected)).toMatchObject({
      operation: "marketplace-add",
      reason: "ProtocolFailed",
      commandPhase: "not-started",
      detail: expect.stringContaining("supporting file is missing: hooks/guard.ts"),
    });
    expect(await run("inventory after missing guard", session.inventory())).toMatchObject({
      marketplaces: [],
      plugins: [],
    });
    await writeFile(guardPath, guardBytes);

    const sourcePlugin = path.join(marketplaceDir, "plugins", "agents", "cognition");
    const skillPath = "skills/framing-design/SKILL.md";
    const guidePath = "CONNECTORS.md";
    const sourceSkill = path.join(sourcePlugin, skillPath);
    const skill = `${await readFile(sourceSkill, "utf8")}\n[Connector guide](../../${guidePath}).\n`;
    const guide = "# Connector guide\r\n";
    await writeFile(sourceSkill, skill);
    // The adapter may allocate temporary staging. Inventory below checks committed native state.
    const missingGuide = await run(
      "reject missing guide",
      Effect.exit(session.addMarketplace({ kind: "local", root: marketplaceDir }))
    );
    expect(failure(missingGuide)).toMatchObject({
      operation: "marketplace-add",
      reason: "ProtocolFailed",
      commandPhase: "not-started",
      detail: expect.stringContaining(`${skillPath}: ${guidePath} is absent`),
    });
    expect(await run("inventory after missing guide", session.inventory())).toMatchObject({
      marketplaces: [],
      plugins: [],
    });

    await writeFile(path.join(sourcePlugin, guidePath), guide);
    await run("marketplace add", session.addMarketplace({ kind: "local", root: marketplaceDir }));
    await run("plugin install", session.installPlugin({ selector: "cognition@rawr-hq" }));
    await run("plugin enable", session.enablePlugin({ selector: "cognition@rawr-hq" }));

    const live = await run("installed inventory", session.inventory());
    expect(live).toEqual({
      provider: "antigravity",
      marketplaces: [
        {
          identity: "rawr-hq",
          source: { kind: "local", root: marketplaceDir },
          installedRoot: path.join(disposableHome, ".gemini", "config", "marketplaces", "rawr-hq"),
        },
      ],
      plugins: [
        {
          selector: "cognition@rawr-hq",
          marketplaceIdentity: "rawr-hq",
          name: "cognition",
          installed: true,
          enabled: true,
          version: "1.2.3",
          root: path.join(disposableHome, ".gemini", "config", "plugins", "cognition"),
        },
      ],
      mcpServers: [],
      managedMcpServers: [],
    });

    const installedDir = path.join(disposableHome, ".gemini", "config", "plugins", "cognition");
    const nativePlugins = JSON.parse(
      await run(
        "independent plugin list",
        native(["plugin", "list", "--json"], root, disposableHome)
      )
    );
    expect(nativePlugins).toEqual([
      expect.objectContaining({
        name: "cognition",
        skills: ["framing-design"],
        mcpServers: ["linear"],
        hooks: ["cognition"],
      }),
    ]);
    const installedTopEntries = (await readdir(installedDir)).sort();
    expect(installedTopEntries).toEqual([
      guidePath,
      "LICENSE.txt",
      "agents",
      "hooks",
      "hooks.json",
      "mcp_config.json",
      "package.json",
      "plugin.json",
      "scripts",
      "skills",
      "workflow-sources",
    ]);
    const installedSkill = path.join(installedDir, skillPath);
    expect(await readFile(installedSkill, "utf8")).toBe(skill);
    expect(
      await readFile(path.resolve(path.dirname(installedSkill), "../..", guidePath), "utf8")
    ).toBe(guide);
    const workflow = path.join(installedDir, "workflow-sources", "legacy.md");
    expect(await readFile(workflow, "utf8")).toBe(
      "# Legacy\n\nSee ./references/guide.md and ../skills/framing-design/SKILL.md.\n"
    );
    expect(
      await readFile(path.resolve(path.dirname(workflow), "references/guide.md"), "utf8")
    ).toBe("# Guide\n");
    expect(
      await readFile(
        path.resolve(path.dirname(workflow), "../skills/framing-design/SKILL.md"),
        "utf8"
      )
    ).toContain("name: framing-design");
    expect(await readFile(path.join(installedDir, "LICENSE.txt"), "utf8")).toBe(
      "License notice\r\n"
    );
    const installedHook = await readFile(path.join(installedDir, "hooks.json"), "utf8");
    expect(JSON.parse(installedHook)).toEqual({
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
    expect((await readdir(path.join(installedDir, "hooks"))).sort()).toEqual([
      "README.md",
      "guard.ts",
      "logic.test.ts",
      "logic.ts",
    ]);

    const sourceFiles = await readSampleSourceEntries(sourcePlugin);
    const expectedProjection = projectAntigravityPluginBundle({
      entries: sourceFiles,
      repositoryUrl: null,
    });
    expect(expectedProjection.ok).toBe(true);
    if (!expectedProjection.ok) throw new Error(expectedProjection.detail);

    const readBatch = await run(
      "read plugin files",
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: expectedProjection.entries.map((entry) => ({
          relativePath: entry.path,
          maxBytes: entry.bytes.byteLength,
        })),
      })
    );
    expect(readBatch.files.map((item) => item.kind)).toEqual(
      expectedProjection.entries.map(() => "Read")
    );
    for (const [index, expected] of expectedProjection.entries.entries()) {
      const actual = readBatch.files[index];
      if (actual?.kind !== "Read") throw new Error("Expected Read observation");
      expect(Buffer.from(actual.contentBase64, "base64")).toEqual(Buffer.from(expected.bytes));
    }

    await run("plugin remove", session.removePlugin({ selector: "cognition@rawr-hq" }));
    await run("marketplace remove", session.removeMarketplace({ identity: "rawr-hq" }));
    expect(await run("final plugin inventory", session.inventory())).toEqual({
      provider: "antigravity",
      marketplaces: [],
      plugins: [],
      mcpServers: [],
      managedMcpServers: [],
    });
  });

  it("converges host-scoped HTTP MCP servers end-to-end against real host agy across both disposable and .gemini home layouts", {
    timeout: testMs,
  }, async () => {
    const run = hostSteps();
    const root = await makeRoot();

    const namedHome = path.join(root, "antigravity");
    const liveParent = path.join(root, "live-user");
    const dotGeminiHome = path.join(liveParent, ".gemini");
    await mkdir(namedHome, { recursive: true });
    await mkdir(dotGeminiHome, { recursive: true });

    const layouts = [
      {
        targetHome: namedHome,
        processHome: namedHome,
        geminiRoot: path.join(namedHome, ".gemini"),
      },
      {
        targetHome: dotGeminiHome,
        processHome: liveParent,
        geminiRoot: dotGeminiHome,
      },
    ] as const;

    for (const layout of layouts) {
      const session = await run(
        "acquire MCP session",
        makeNodeAntigravityNativeAgentProviderResource({
          command,
        }).acquire({ home: layout.targetHome, disposableRoot: root })
      );

      // 1. Add `agent-bus` (`:8095`) -> writes `<geminiRoot>/config/mcp_config.json` & `.habitat-host-mcp-ledger.json` with zero files outside `.gemini`!
      await run(
        "mcp add",
        session.addMcpServer({
          name: "agent-bus",
          url: "http://127.0.0.1:8095/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(await readdir(layout.processHome)).toEqual([".gemini"]);
      expect(
        existsSync(path.join(layout.geminiRoot, "config", ".habitat-host-mcp-ledger.json"))
      ).toBe(true);
      expect(existsSync(path.join(layout.geminiRoot, "config", "mcp_config.json"))).toBe(true);

      const addedInv = await run("inventory after add", session.inventory());
      expect(addedInv.mcpServers).toEqual([
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8095/mcp",
          enabled: true,
        },
      ]);
      expect(addedInv.managedMcpServers).toEqual([
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8095/mcp",
          ownerPluginId: "agent-bus",
        },
      ]);

      // 2. Disable via real `agy mcp disable agent-bus` -> `enabled: false` -> recover via `removeMcpServer` + `addMcpServer`!
      await run(
        "independent mcp disable",
        native(["mcp", "disable", "agent-bus"], layout.geminiRoot, layout.processHome)
      );
      const disabledInv = await run("inventory after disable", session.inventory());
      expect(disabledInv.mcpServers).toEqual([
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8095/mcp",
          enabled: false,
        },
      ]);
      await run("remove disabled server", session.removeMcpServer({ name: "agent-bus" }));
      await run(
        "restore server",
        session.addMcpServer({
          name: "agent-bus",
          url: "http://127.0.0.1:8095/mcp",
          ownerPluginId: "agent-bus",
        })
      );

      // 3. B3 port-change replacement (`:8095 -> :8096`)
      await run("remove before port change", session.removeMcpServer({ name: "agent-bus" }));
      await run(
        "replace server port",
        session.addMcpServer({
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect((await run("inventory after port change", session.inventory())).mcpServers).toEqual([
        {
          name: "agent-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: true,
        },
      ]);

      // 4. Unmanaged `agy mcp add` upsert-hazard refusal: operator adds `foreign-bus` directly via `agy mcp add`
      await run(
        "independent mcp add",
        native(
          ["mcp", "add", "--type", "http", "foreign-bus", "http://127.0.0.1:9000/mcp"],
          layout.geminiRoot,
          layout.processHome
        )
      );
      const refusedUpsert = await run(
        "refuse unmanaged upsert",
        Effect.exit(
          session.addMcpServer({
            name: "foreign-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
        )
      );
      expect(failure(refusedUpsert)).toMatchObject({
        provider: "antigravity",
        operation: "mcp-add",
        reason: "InvalidInput",
        commandPhase: "not-started",
        detail: "Refusing to overwrite unmanaged MCP server foreign-bus",
      });
      const preservedForeign = (
        await run("inventory after refusal", session.inventory())
      ).mcpServers.find((entry) => entry.name === "foreign-bus");
      expect(preservedForeign).toEqual({
        name: "foreign-bus",
        transport: "http",
        url: "http://127.0.0.1:9000/mcp",
        enabled: true,
      });

      // 5. Operator removes `agent-bus` via real `agy mcp remove`; `removeMcpServer` prunes orphan ledger cleanly!
      await run(
        "independent mcp remove",
        native(["mcp", "remove", "agent-bus"], layout.geminiRoot, layout.processHome)
      );
      await run("prune orphan ledger", session.removeMcpServer({ name: "agent-bus" }));
      const finalInv = await run(
        "inventory after prune",
        session.inventory({ observeMcpServers: true })
      );
      expect(finalInv.managedMcpServers).toEqual([]);
      expect(finalInv.mcpServers).toEqual([
        {
          name: "foreign-bus",
          transport: "http",
          url: "http://127.0.0.1:9000/mcp",
          enabled: true,
        },
      ]);

      // 6. Real `agy` + adapter both treat 0-byte `""` and whitespace-only `"  \n\t "` `mcp_config.json`
      //    as absent, observe newly added HTTP servers cleanly, and leave zero `*.tmp-*` files/dirs!
      for (const blankText of ["", "  \n\t "] as const) {
        await writeFile(path.join(layout.geminiRoot, "config", "mcp_config.json"), blankText);
        expect(
          (await run("inspect blank config", session.inventory({ observeMcpServers: true })))
            .mcpServers
        ).toEqual([]);
        await run(
          "add to blank config",
          session.addMcpServer({
            name: "agent-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
        );
        const afterBlankAdd = await run(
          "inventory after blank config",
          session.inventory({ observeMcpServers: true })
        );
        expect(afterBlankAdd.mcpServers).toEqual([
          {
            name: "agent-bus",
            transport: "http",
            url: "http://127.0.0.1:8096/mcp",
            enabled: true,
          },
        ]);
        expect(afterBlankAdd.managedMcpServers).toEqual([
          {
            name: "agent-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          },
        ]);
        await run("remove from blank config", session.removeMcpServer({ name: "agent-bus" }));
        expect(
          (await readdir(path.join(layout.geminiRoot, "config"))).filter((entry) =>
            entry.includes(".tmp-")
          )
        ).toEqual([]);
      }
      expect(await readdir(layout.processHome)).toEqual([".gemini"]);
    }
  });
});
