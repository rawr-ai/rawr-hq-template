import { afterEach, describe, expect, it } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { ByteSize, Cause, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";

import {
  makeCodexEffectPlatformNodeProvider,
  makeNodeCodexNativeAgentProviderResource,
} from "../index";

const smolTomlEntryPath = Bun.fileURLToPath(import.meta.resolve("smol-toml"));
const roots: string[] = [];

afterEach(async () => {
  const canonicalTemp = await realpath(tmpdir());
  for (const root of roots.splice(0)) {
    const status = await lstat(root);
    if (
      path.dirname(root) !== canonicalTemp ||
      !path.basename(root).startsWith("rawr-native-provider-test-") ||
      !status.isDirectory() ||
      status.isSymbolicLink() ||
      (await realpath(root)) !== root
    ) {
      throw new Error(`Refusing to remove unexpected test root: ${root}`);
    }
    await rm(root, { recursive: true, force: true });
  }
});

describe("codex-effect-platform-node", () => {
  it("resolves the ordinary codex command from PATH for an explicit home", async () => {
    const fixture = await makeFixture("codex");
    await withPathPrefix(fixture.root, async () => {
      const session = await Effect.runPromise(
        makeNodeCodexNativeAgentProviderResource().acquire({ home: fixture.home })
      );

      expect(await Effect.runPromise(session.probe())).toMatchObject({
        provider: "codex",
        home: fixture.home,
        version: "codex-cli 0.144.6",
      });
    });

    expect(await commandLines(fixture.home)).toEqual(["--version"]);
  });

  it("maps exact native inventory from offline config.toml and mutation commands in the explicit home without invoking codex mcp list", async () => {
    const fixture = await makeFixture();
    const localMarketplace = path.join(fixture.root, "local-marketplace");
    await mkdir(localMarketplace);
    await writeProviderJson(fixture.home, "codex-marketplaces.json", {
      marketplaces: [
        {
          name: "local-hq",
          root: path.join(fixture.home, "plugins", "marketplaces", "local-hq"),
          marketplaceSource: {
            sourceType: "local",
            source: localMarketplace,
          },
        },
        {
          name: "rawr-hq",
          root: path.join(fixture.home, "plugins", "marketplaces", "rawr-hq"),
          marketplaceSource: {
            sourceType: "git",
            source: "https://github.com/rawr-ai/rawr-hq.git",
          },
        },
        {
          name: "unknown-hq",
          root: path.join(fixture.home, "plugins", "marketplaces", "unknown-hq"),
        },
      ],
    });
    await writeProviderJson(fixture.home, "codex-plugins.json", {
      installed: [
        {
          pluginId: "cognition@rawr-hq",
          name: "cognition",
          marketplaceName: "rawr-hq",
          version: "1.2.3",
          installed: true,
          enabled: true,
        },
      ],
      available: [],
    });
    await writeFile(
      path.join(fixture.home, "config.toml"),
      [
        "[mcp_servers.stdio-foreign]",
        'command = "echo"',
        'args = ["hi"]',
        "",
        "[mcp_servers.agent-bus]",
        'url = "http://127.0.0.1:8096/mcp"',
        "",
      ].join("\n")
    );
    const callerHome = path.join(fixture.root, "caller-home");
    const claudeHome = path.join(fixture.root, "claude-home");
    await mkdir(callerHome);
    await mkdir(claudeHome);
    await withEnvironment({ HOME: callerHome, CLAUDE_CONFIG_DIR: claudeHome }, async () => {
      const session = await acquire(fixture);

      const probe = await Effect.runPromise(session.probe());
      const inventory = await Effect.runPromise(session.inventory());
      await Effect.runPromise(session.addMarketplace({ kind: "local", root: localMarketplace }));
      await Effect.runPromise(
        session.addMarketplace({
          kind: "git",
          repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
          revision: "agent-content-v2",
          sparsePaths: [".codex-plugin", "plugins/agents"],
        })
      );
      await Effect.runPromise(session.removeMarketplace({ identity: "rawr-hq" }));
      await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.removePlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(
        session.addMcpServer({
          name: "new-bus",
          url: "http://127.0.0.1:8097/mcp",
          ownerPluginId: "cognition",
        })
      );
      expect(
        JSON.parse(await readFile(path.join(fixture.home, ".habitat-host-mcp-ledger.json"), "utf8"))
      ).toEqual({
        schemaVersion: 1,
        servers: [
          {
            name: "new-bus",
            url: "http://127.0.0.1:8097/mcp",
            ownerPluginId: "cognition",
          },
        ],
      });
      const afterAddInventory = await Effect.runPromise(session.inventory());
      expect(afterAddInventory.mcpServers.map((entry) => entry.name)).toEqual([
        "agent-bus",
        "new-bus",
        "stdio-foreign",
      ]);

      await Effect.runPromise(session.removeMcpServer({ name: "new-bus" }));
      expect(
        JSON.parse(await readFile(path.join(fixture.home, ".habitat-host-mcp-ledger.json"), "utf8"))
      ).toEqual({
        schemaVersion: 1,
        servers: [],
      });

      expect(probe).toEqual({
        provider: "codex",
        home: fixture.home,
        version: "codex-cli 0.144.6",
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
      });
      expect(inventory).toEqual({
        provider: "codex",
        marketplaces: [
          {
            identity: "local-hq",
            source: {
              kind: "local",
              root: localMarketplace,
            },
            installedRoot: path.join(fixture.home, "plugins", "marketplaces", "local-hq"),
          },
          {
            identity: "rawr-hq",
            source: {
              kind: "git",
              repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
              revision: null,
            },
            installedRoot: path.join(fixture.home, "plugins", "marketplaces", "rawr-hq"),
          },
          {
            identity: "unknown-hq",
            source: null,
            installedRoot: path.join(fixture.home, "plugins", "marketplaces", "unknown-hq"),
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
            root: null,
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
            enabled: true,
          },
        ],
        managedMcpServers: [],
      });
      const executed = await commandLines(fixture.home);
      expect(executed.some((line) => line.startsWith("mcp list"))).toBe(false);
      expect(executed).toEqual([
        "--version",
        "plugin marketplace list --json",
        "plugin list --json",
        `plugin marketplace add ${localMarketplace} --json`,
        "plugin marketplace add https://github.com/rawr-ai/rawr-hq.git --ref agent-content-v2 --sparse .codex-plugin --sparse plugins/agents --json",
        "plugin marketplace remove rawr-hq --json",
        "plugin add cognition@rawr-hq --json",
        "plugin remove cognition@rawr-hq --json",
        "mcp add new-bus --url http://127.0.0.1:8097/mcp",
        "plugin marketplace list --json",
        "plugin list --json",
        "mcp remove new-bus",
      ]);
      const environments = await lines(path.join(fixture.home, "env.log"));
      expect(new Set(environments)).toEqual(
        new Set([`${callerHome}|${fixture.home}|${claudeHome}|set`])
      );
      expect(await readdir(callerHome)).toEqual([]);
      expect(await readdir(claudeHome)).toEqual([]);
    });
  });

  it("reports scoped user-config selectors independently from the Codex catalog without reading MCP inventory", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const configPath = path.join(fixture.home, "config.toml");
    const foreignConfig = [
      'mcp_servers = "not a table"',
      '[plugins."docs@foreign"]',
      "enabled = true",
      "",
    ].join("\n");
    await writeFile(
      configPath,
      foreignConfig +
        [
          '[plugins."_default"]',
          "enabled = true",
          '[plugins."docs@rawr-hq"]',
          "enabled = true",
          '[plugins."archived@rawr-hq"]',
          "enabled = false",
          "",
        ].join("\n")
    );

    const managed = { observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" };
    const inventory = await Effect.runPromise(session.inventory(managed));
    expect(inventory.plugins).toEqual([]);
    expect(inventory.pluginConfig).toEqual({
      marketplaceIdentity: "rawr-hq",
      selectors: ["archived@rawr-hq", "docs@rawr-hq"],
    });
    expect(inventory.mcpServers).toEqual([]);

    await writeFile(configPath, foreignConfig);
    const after = await Effect.runPromise(session.inventory(managed));
    expect(after.pluginConfig).toEqual({ marketplaceIdentity: "rawr-hq", selectors: [] });
    const foreign = await Effect.runPromise(
      session.inventory({ ...managed, observePluginConfigForMarketplace: "foreign" })
    );
    expect(foreign.pluginConfig?.selectors).toEqual(["docs@foreign"]);
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
      "plugin marketplace list --json",
      "plugin list --json",
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
  });

  it("preserves an extra-delimiter lookalike outside the exact Codex plugin scope", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const configPath = path.join(fixture.home, "config.toml");
    const lookalike = "docs@other@rawr-hq";
    const config = [
      `[plugins."${lookalike}"]`,
      "enabled = true",
      '[plugins."A.b@rawr-hq"]',
      "enabled = true",
      "",
    ].join("\n");
    await writeFile(configPath, config);

    const inventory = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" })
    );
    expect(inventory.pluginConfig?.selectors).toEqual(["A.b@rawr-hq"]);
    for (const selector of [lookalike, "A.b@rawr-hq"]) {
      expect(
        failure(await Effect.runPromiseExit(session.removePlugin({ selector })))
      ).toMatchObject({
        reason: "InvalidInput",
        commandPhase: "not-started",
      });
    }
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
    expect(await readFile(configPath, "utf8")).toBe(config);
  });

  it("refuses a scoped configured name that Codex cannot parse as a plugin", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const configPath = path.join(fixture.home, "config.toml");
    const selector = "docs..old@rawr-hq";
    const config = `[plugins."${selector}"]\nenabled = true\n`;
    await writeFile(configPath, config);

    const options = { observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" };
    expect(failure(await Effect.runPromiseExit(session.inventory(options)))).toMatchObject({
      reason: "ProtocolFailed",
      detail: expect.stringContaining("unsupported plugin name"),
    });
    expect(failure(await Effect.runPromiseExit(session.removePlugin({ selector })))).toMatchObject({
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
    expect(await readFile(configPath, "utf8")).toBe(config);
  });

  it("fails a scoped plugin observation when the relevant Codex configuration is invalid or aliased", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const configPath = path.join(fixture.home, "config.toml");
    const options = { observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" };
    await writeFile(configPath, 'plugins."docs@rawr-hq" = "invalid"\n');
    expect(failure(await Effect.runPromiseExit(session.inventory(options)))).toMatchObject({
      reason: "ProtocolFailed",
    });

    const foreignConfig = path.join(fixture.root, "foreign.toml");
    await writeFile(foreignConfig, '[plugins."docs@rawr-hq"]\nenabled = true\n');
    await rm(configPath);
    await symlink(foreignConfig, configPath);
    expect(failure(await Effect.runPromiseExit(session.inventory(options)))).toMatchObject({
      reason: "Aliased",
    });
  });

  it("normalizes offline config.toml MCP entries, skips irrelevant ledger owners, rolls back failed mcp-add, and guards unmanaged removals", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);

    const oversizedUrl = `http://127.0.0.1:8096/${"u".repeat(5_000)}`;
    await writeFile(
      path.join(fixture.home, "config.toml"),
      [
        "[mcp_servers.disabled-http]",
        'url = "http://127.0.0.1:8096/mcp"',
        "enabled = false",
        "",
        "[mcp_servers.bad-enabled]",
        'url = "http://127.0.0.1:8097/mcp"',
        'enabled = "yes"',
        "",
        "[mcp_servers.oversized-url]",
        `url = "${oversizedUrl}"`,
        "",
      ].join("\n")
    );
    const normalized = await Effect.runPromise(session.inventory({ observeMcpServers: true }));
    expect(normalized.mcpServers).toEqual([
      {
        name: "bad-enabled",
        transport: "other",
        url: null,
        enabled: true,
      },
      {
        name: "disabled-http",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: false,
      },
      {
        name: "oversized-url",
        transport: "other",
        url: null,
        enabled: true,
      },
    ]);

    // R2: failed `mcp add` rolls back write-ahead ledger entry.
    await writeFile(path.join(fixture.home, "config.toml"), "");
    const failedAdd = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "fail-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(failedAdd)).toMatchObject({
      operation: "mcp-add",
      reason: "CommandFailed",
      commandPhase: "command-returned",
    });
    expect((await Effect.runPromise(session.inventory())).managedMcpServers).toEqual([]);

    // R1.3: unmanaged live entry refuses removeMcpServer before spawning `codex mcp remove`.
    await writeFile(
      path.join(fixture.home, "config.toml"),
      ["[mcp_servers.agent-bus]", 'url = "http://127.0.0.1:9000/mcp"', ""].join("\n")
    );
    await writeProviderJson(fixture.home, ".habitat-host-mcp-ledger.json", {
      schemaVersion: 1,
      servers: [
        {
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    });
    const commandsBeforeGuard = await commandLines(fixture.home);
    const refusedRemove = await Effect.runPromiseExit(
      session.removeMcpServer({ name: "agent-bus" })
    );
    expect(failure(refusedRemove)).toMatchObject({
      operation: "mcp-remove",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(await commandLines(fixture.home)).toEqual(commandsBeforeGuard);

    // Minor #2: broken config.toml is skipped when observeMcpServers is false and relevantOwnerPluginIds excludes "agent-bus".
    await writeFile(path.join(fixture.home, "config.toml"), "[broken\n");
    const skippedBroken = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, relevantOwnerPluginIds: ["docs"] })
    );
    expect(skippedBroken.mcpServers).toEqual([]);
    expect(skippedBroken.managedMcpServers).toHaveLength(1);

    // Symlinked config.toml fails closed as Aliased when observed; > 16 MiB fails LimitExceeded.
    const configPath = path.join(fixture.home, "config.toml");
    await rm(configPath, { force: true });
    const outsideConfig = path.join(fixture.root, "outside.config.toml");
    await writeFile(outsideConfig, "");
    await symlink(outsideConfig, configPath);
    const aliased = await Effect.runPromiseExit(session.inventory({ observeMcpServers: true }));
    expect(failure(aliased)).toMatchObject({
      operation: "inventory",
      reason: "Aliased",
      commandPhase: "not-started",
    });
    await rm(configPath, { force: true });
    await writeFile(configPath, "");
    await truncate(configPath, 16 * 1_024 * 1_024 + 1);
    const oversized = await Effect.runPromiseExit(session.inventory({ observeMcpServers: true }));
    expect(failure(oversized)).toMatchObject({
      operation: "inventory",
      reason: "LimitExceeded",
      commandPhase: "not-started",
    });
    await rm(configPath, { force: true });
  });

  it("covers full real-provider R2 failure matrix, B3 port upgrade, rollback write-error surfacing, and 0-byte config.toml mid-write guard", {
    timeout: 15_000,
  }, async () => {
    // 1. not-started failure rolls back write-ahead ledger.
    const notStartedFixture = await makeFixture();
    const notStartedSession = await acquire(notStartedFixture);
    await rm(notStartedFixture.command);
    const notStartedExit = await Effect.runPromiseExit(
      notStartedSession.addMcpServer({
        name: "missing-cmd-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(notStartedExit)).toMatchObject({
      operation: "mcp-add",
      reason: "Missing",
      commandPhase: "not-started",
    });
    expect(
      JSON.parse(
        await readFile(path.join(notStartedFixture.home, ".habitat-host-mcp-ledger.json"), "utf8")
      )
    ).toEqual({ schemaVersion: 1, servers: [] });

    // 2. started / timeout failure where config.toml was NOT written rolls back write-ahead ledger.
    const timeoutFixture = await makeFixture();
    const timedOutExit = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* makeCodexEffectPlatformNodeProvider({
          command: timeoutFixture.command,
        }).acquire({ home: timeoutFixture.home });
        const fiber = yield* session
          .addMcpServer({
            name: "hang-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* waitForCommandStart(
          timeoutFixture.home,
          "mcp add hang-bus --url http://127.0.0.1:8096/mcp"
        );
        yield* TestClock.adjust("3 minutes");
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(NodeServices.layer), Effect.provide(TestClock.layer()))
    );
    expect(failure(timedOutExit)).toMatchObject({
      operation: "mcp-add",
      reason: "CommandTimedOut",
      commandPhase: "started",
    });
    expect(
      JSON.parse(
        await readFile(path.join(timeoutFixture.home, ".habitat-host-mcp-ledger.json"), "utf8")
      )
    ).toEqual({ schemaVersion: 1, servers: [] });
    expect(
      (await readdir(notStartedFixture.home)).filter((entry) => entry.includes(".tmp-"))
    ).toEqual([]);
    expect((await readdir(timeoutFixture.home)).filter((entry) => entry.includes(".tmp-"))).toEqual(
      []
    );

    // 3. Command writes desired config and THEN exits non-zero -> ledger MUST keep ownership!
    const matrixFixture = await makeFixture();
    const matrixSession = await acquire(matrixFixture);
    const wroteThenFailed = await Effect.runPromiseExit(
      matrixSession.addMcpServer({
        name: "wrote-then-failed-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(wroteThenFailed)).toMatchObject({
      operation: "mcp-add",
      reason: "CommandFailed",
      commandPhase: "command-returned",
    });
    expect((await Effect.runPromise(matrixSession.inventory())).managedMcpServers).toEqual([
      {
        name: "wrote-then-failed-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      },
    ]);
    await Effect.runPromise(matrixSession.removeMcpServer({ name: "wrote-then-failed-bus" }));
    expect((await readdir(matrixFixture.home)).filter((entry) => entry.includes(".tmp-"))).toEqual(
      []
    );

    // 4. Live config.toml re-read fails after `mcp-add` fails -> ledger MUST keep write-ahead entry!
    const corruptOnFail = await Effect.runPromiseExit(
      matrixSession.addMcpServer({
        name: "corrupt-on-fail-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(corruptOnFail)).toMatchObject({
      operation: "mcp-add",
      reason: "CommandFailed",
      commandPhase: "command-returned",
    });
    expect(
      JSON.parse(
        await readFile(path.join(matrixFixture.home, ".habitat-host-mcp-ledger.json"), "utf8")
      )
    ).toEqual({
      schemaVersion: 1,
      servers: [
        {
          name: "corrupt-on-fail-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    });
    await writeFile(path.join(matrixFixture.home, "config.toml"), "");
    await Effect.runPromise(matrixSession.removeMcpServer({ name: "corrupt-on-fail-bus" }));

    // 5. Restoring non-empty previous ledger + B3 port upgrade (:8095 -> :8096) + foreign :9000 refusal!
    await Effect.runPromise(
      matrixSession.addMcpServer({
        name: "other-bus",
        url: "http://127.0.0.1:8099/mcp",
        ownerPluginId: "cognition",
      })
    );
    await Effect.runPromise(
      matrixSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8095/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    const failedOverwriteAttempt = await Effect.runPromiseExit(
      matrixSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8094/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(failedOverwriteAttempt)).toMatchObject({
      operation: "mcp-add",
      reason: "CommandFailed",
      commandPhase: "command-returned",
    });
    expect((await Effect.runPromise(matrixSession.inventory())).managedMcpServers).toEqual([
      {
        name: "agent-bus",
        url: "http://127.0.0.1:8095/mcp",
        ownerPluginId: "agent-bus",
      },
      {
        name: "other-bus",
        url: "http://127.0.0.1:8099/mcp",
        ownerPluginId: "cognition",
      },
    ]);

    // B3 port upgrade (:8095 -> :8096):
    await Effect.runPromise(matrixSession.removeMcpServer({ name: "agent-bus" }));
    await Effect.runPromise(
      matrixSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    const upgradedInventory = await Effect.runPromise(matrixSession.inventory());
    expect(upgradedInventory.mcpServers).toContainEqual({
      name: "agent-bus",
      transport: "http",
      url: "http://127.0.0.1:8096/mcp",
      enabled: true,
    });
    expect(upgradedInventory.managedMcpServers).toContainEqual({
      name: "agent-bus",
      url: "http://127.0.0.1:8096/mcp",
      ownerPluginId: "agent-bus",
    });

    // Foreign :9000 live entry refuses direct `addMcpServer(:8096)` without overwriting!
    await writeFile(
      path.join(matrixFixture.home, "config.toml"),
      [
        "[mcp_servers.agent-bus]",
        'url = "http://127.0.0.1:9000/mcp"',
        "",
        "[mcp_servers.other-bus]",
        'url = "http://127.0.0.1:8099/mcp"',
        "",
      ].join("\n")
    );
    const refusedDirectAdd = await Effect.runPromiseExit(
      matrixSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(refusedDirectAdd)).toMatchObject({
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });

    // 6. Small 3: Deterministic `FileSystem` wrapper proves a 0-byte `config.toml` caught mid-truncation
    //    executes the retry branch and observes the restored TOML bytes before treating servers as absent!
    const configTomlPath = path.join(matrixFixture.home, "config.toml");
    await writeFile(
      configTomlPath,
      ["[mcp_servers.agent-bus]", 'url = "http://127.0.0.1:9000/mcp"', ""].join("\n")
    );
    let configTomlReadCalls = 0;
    const transientZeroByteFsLayer = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const baseFs = yield* FileSystem.FileSystem;
        return {
          ...baseFs,
          stat: (filePath: string) =>
            Effect.suspend(() =>
              filePath === configTomlPath && configTomlReadCalls === 0
                ? baseFs
                    .stat(filePath)
                    .pipe(Effect.map((info) => ({ ...info, size: ByteSize.bytes(0) })))
                : baseFs.stat(filePath)
            ),
          readFile: (filePath: string) =>
            Effect.suspend(() => {
              if (filePath !== configTomlPath) return baseFs.readFile(filePath);
              configTomlReadCalls += 1;
              return configTomlReadCalls === 1
                ? Effect.succeed(new Uint8Array(0))
                : baseFs.readFile(filePath);
            }),
        };
      })
    ).pipe(Layer.provide(NodeServices.layer));
    const transientZeroBytePlatformLayer = Layer.merge(
      NodeServices.layer,
      transientZeroByteFsLayer
    );
    const deterministicZeroByteSession = await Effect.runPromise(
      makeCodexEffectPlatformNodeProvider({ command: matrixFixture.command })
        .acquire({ home: matrixFixture.home })
        .pipe(Effect.provide(transientZeroBytePlatformLayer))
    );
    const guardedDuringMidWrite = await Effect.runPromiseExit(
      deterministicZeroByteSession.removeMcpServer({ name: "agent-bus" })
    );
    expect(configTomlReadCalls).toBe(2);
    expect(failure(guardedDuringMidWrite)).toMatchObject({
      operation: "mcp-remove",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });

    // 7. Minor Fix #1: Rollback write failure surfaces combined detail on the returned failure!
    try {
      const rollbackWriteFailed = await Effect.runPromiseExit(
        matrixSession.addMcpServer({
          name: "readonly-fail-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(failure(rollbackWriteFailed)).toMatchObject({
        operation: "mcp-add",
        reason: "CommandFailed",
        commandPhase: "command-returned",
      });
      expect(String(failure(rollbackWriteFailed)?.detail)).toContain(
        "ledger rollback also failed:"
      );
    } finally {
      await chmod(matrixFixture.home, 0o755);
    }
  });

  it("sweeps leaked 6-char mkdtemp and dead-PID .tmp-* MCP ledger artifacts non-blockingly on mutations while preserving live-PID, non-empty, regular-file, lookalike, and symlink entries", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const deadPid = (() => {
      for (let candidate = 999_999_999; candidate > 1_000_000; candidate -= 1) {
        try {
          process.kill(candidate, 0);
        } catch (cause) {
          if (
            typeof cause === "object" &&
            cause !== null &&
            Reflect.get(cause, "code") === "ESRCH"
          ) {
            return candidate;
          }
        }
      }
      throw new Error("Could not find an unused PID");
    })();

    const emptyLegacyDir = path.join(fixture.home, ".habitat-host-mcp-ledger-Ab12Cd");
    const nonEmptyLegacyDir = path.join(fixture.home, ".habitat-host-mcp-ledger-Ef34Gh");
    const regularFileMatching6Char = path.join(fixture.home, ".habitat-host-mcp-ledger-Mn78Op");
    const lookalikeShortDir = path.join(fixture.home, ".habitat-host-mcp-ledger-abcde");
    const lookalikeLongDir = path.join(fixture.home, ".habitat-host-mcp-ledger-backups");
    const lookalikeDotDir = path.join(fixture.home, ".habitat-host-mcp-ledger.bak");
    const emptySiblingTempDir = path.join(fixture.home, ".habitat-host-mcp-ledger.json.tmp-empty");
    const nonEmptySiblingTempDir = path.join(
      fixture.home,
      ".habitat-host-mcp-ledger.json.tmp-nonempty"
    );
    const deadPidTempFileName = `.habitat-host-mcp-ledger.json.tmp-${deadPid}-1000-crash`;
    const livePidTempFileName = `.habitat-host-mcp-ledger.json.tmp-${process.pid}-${Date.now()}-inflight`;
    const pid1TempFileName =
      typeof process.getuid === "function" && process.getuid() !== 0
        ? `.habitat-host-mcp-ledger.json.tmp-1-${Date.now()}-pid1`
        : null;
    const staleNonPidTempFileName = ".habitat-host-mcp-ledger.json.tmp-stale";
    const freshNonPidTempFileName = ".habitat-host-mcp-ledger.json.tmp-fresh";

    await mkdir(emptyLegacyDir);
    await mkdir(nonEmptyLegacyDir);
    await writeFile(path.join(nonEmptyLegacyDir, "keep.txt"), "keep\n");
    await writeFile(regularFileMatching6Char, "user-note\n");
    await mkdir(lookalikeShortDir);
    await mkdir(lookalikeLongDir);
    await mkdir(lookalikeDotDir);
    await mkdir(emptySiblingTempDir);
    await mkdir(nonEmptySiblingTempDir);
    await writeFile(path.join(nonEmptySiblingTempDir, "keep.txt"), "keep\n");
    await writeFile(path.join(fixture.home, deadPidTempFileName), '{"partial":true');
    await writeFile(path.join(fixture.home, livePidTempFileName), '{"inflight":true');
    if (pid1TempFileName !== null) {
      let pid1KillCode: unknown = null;
      try {
        process.kill(1, 0);
      } catch (cause) {
        pid1KillCode =
          typeof cause === "object" && cause !== null ? Reflect.get(cause, "code") : null;
      }
      expect(pid1KillCode).toBe("EPERM");
      await writeFile(path.join(fixture.home, pid1TempFileName), '{"pid1":true');
    }
    const stalePath = path.join(fixture.home, staleNonPidTempFileName);
    await writeFile(stalePath, '{"stale":true');
    const oldTime = new Date(Date.now() - 15 * 60_000);
    await utimes(stalePath, oldTime, oldTime);
    await writeFile(path.join(fixture.home, freshNonPidTempFileName), '{"fresh":true');

    // Symlinks matching swept patterns MUST be skipped non-blockingly without following or deleting target!
    const outsideProtected = path.join(fixture.root, "outside-codex-protected");
    await mkdir(outsideProtected);
    await writeFile(path.join(outsideProtected, "keep.txt"), "safe\n");
    const aliased6Char = path.join(fixture.home, ".habitat-host-mcp-ledger-Ij56Kl");
    const aliasedTmp = path.join(fixture.home, ".habitat-host-mcp-ledger.json.tmp-aliased");
    await symlink(outsideProtected, aliased6Char);
    await symlink(path.join(outsideProtected, "keep.txt"), aliasedTmp);

    // Read-only `inventory()` MUST NOT sweep any entries!
    await Effect.runPromise(session.inventory({ observeMcpServers: true }));
    expect(await readdir(fixture.home)).toEqual(
      expect.arrayContaining([
        ".habitat-host-mcp-ledger-Ab12Cd",
        ".habitat-host-mcp-ledger.json.tmp-empty",
        deadPidTempFileName,
      ])
    );

    // Serialized `addMcpServer` and `removeMcpServer` succeed while sweeping ONLY dead-PID/stale files and empty matched dirs!
    await Effect.runPromise(
      session.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    const remaining = await readdir(fixture.home);
    expect(remaining).not.toContain(".habitat-host-mcp-ledger-Ab12Cd");
    expect(remaining).not.toContain(".habitat-host-mcp-ledger.json.tmp-empty");
    expect(remaining).not.toContain(deadPidTempFileName);
    expect(remaining).not.toContain(staleNonPidTempFileName);
    expect(remaining).toEqual(
      expect.arrayContaining([
        livePidTempFileName,
        ...(pid1TempFileName !== null ? [pid1TempFileName] : []),
        freshNonPidTempFileName,
        ".habitat-host-mcp-ledger-Ef34Gh",
        ".habitat-host-mcp-ledger-Mn78Op",
        ".habitat-host-mcp-ledger-abcde",
        ".habitat-host-mcp-ledger-backups",
        ".habitat-host-mcp-ledger.bak",
        ".habitat-host-mcp-ledger.json.tmp-nonempty",
        ".habitat-host-mcp-ledger-Ij56Kl",
        ".habitat-host-mcp-ledger.json.tmp-aliased",
      ])
    );
    expect(await readFile(path.join(fixture.home, livePidTempFileName), "utf8")).toBe(
      '{"inflight":true'
    );
    if (pid1TempFileName !== null) {
      expect(await readFile(path.join(fixture.home, pid1TempFileName), "utf8")).toBe(
        '{"pid1":true'
      );
    }
    expect(await readFile(path.join(nonEmptyLegacyDir, "keep.txt"), "utf8")).toBe("keep\n");
    expect(await readFile(path.join(nonEmptySiblingTempDir, "keep.txt"), "utf8")).toBe("keep\n");
    expect(await readFile(regularFileMatching6Char, "utf8")).toBe("user-note\n");

    const deadPidBeforeRemoveName = `.habitat-host-mcp-ledger.json.tmp-${deadPid}-2000-before-remove`;
    await writeFile(path.join(fixture.home, deadPidBeforeRemoveName), '{"deadBeforeRemove":true');
    await Effect.runPromise(session.removeMcpServer({ name: "agent-bus" }));
    const afterRemove = await readdir(fixture.home);
    expect(afterRemove).not.toContain(deadPidBeforeRemoveName);
    if (pid1TempFileName !== null) {
      expect(afterRemove).toContain(pid1TempFileName);
    }
    expect((await lstat(aliased6Char)).isSymbolicLink()).toBe(true);
    expect((await lstat(aliasedTmp)).isSymbolicLink()).toBe(true);
    expect(await readFile(path.join(outsideProtected, "keep.txt"), "utf8")).toBe("safe\n");
  });

  it("rejects malformed native JSON or invalid config.toml instead of exposing a generic value", async () => {
    const fixture = await makeFixture();
    await writeFile(path.join(fixture.home, "codex-marketplaces.json"), "{broken\n");
    const session = await acquire(fixture);

    const invalidJson = await Effect.runPromiseExit(session.inventory());
    expect(failure(invalidJson)).toMatchObject({
      reason: "InvalidJson",
      commandPhase: "command-returned",
    });

    await writeProviderJson(fixture.home, "codex-marketplaces.json", { marketplaces: [{}] });
    const invalidShape = await Effect.runPromiseExit(session.inventory());
    expect(failure(invalidShape)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    await writeProviderJson(fixture.home, "codex-marketplaces.json", { marketplaces: [] });
    await writeFile(path.join(fixture.home, "config.toml"), 'mcp_servers = "not-a-table"\n');
    const invalidMcpShape = await Effect.runPromiseExit(session.inventory());
    expect(failure(invalidMcpShape)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "not-started",
    });

    await writeFile(path.join(fixture.home, "config.toml"), "[mcp_servers\nbroken\n");
    const brokenToml = await Effect.runPromiseExit(session.inventory());
    expect(failure(brokenToml)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "not-started",
    });
  });

  it("reports command phase for spawn, exit, and timeout failures", {
    timeout: 15_000,
  }, async () => {
    const spawnFixture = await makeFixture();
    const spawnSession = await acquire(spawnFixture);
    await rm(spawnFixture.command);
    const spawn = await Effect.runPromiseExit(
      spawnSession.installPlugin({ selector: "cognition@rawr-hq" })
    );
    expect(failure(spawn)).toMatchObject({ reason: "Missing", commandPhase: "not-started" });

    const exitFixture = await makeFixture();
    const exitSession = await acquire(exitFixture);
    const returned = await Effect.runPromiseExit(
      exitSession.installPlugin({ selector: "fail@rawr-hq" })
    );
    expect(failure(returned)).toMatchObject({
      reason: "CommandFailed",
      commandPhase: "command-returned",
    });

    const timeoutFixture = await makeFixture();
    const timedOut = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* makeCodexEffectPlatformNodeProvider({
          command: timeoutFixture.command,
        }).acquire({ home: timeoutFixture.home });
        const fiber = yield* session
          .installPlugin({ selector: "hang@rawr-hq" })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* waitForCommandStart(timeoutFixture.home, "plugin add hang@rawr-hq --json");
        yield* TestClock.adjust("3 minutes");
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(NodeServices.layer), Effect.provide(TestClock.layer()))
    );
    expect(failure(timedOut)).toMatchObject({
      reason: "CommandTimedOut",
      commandPhase: "started",
    });

    const forceKillFixture = await makeFixture();
    const forceKilled = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* makeCodexEffectPlatformNodeProvider({
          command: forceKillFixture.command,
        }).acquire({ home: forceKillFixture.home });
        const fiber = yield* session
          .installPlugin({ selector: "ignore-term@rawr-hq" })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* waitForCommandStart(forceKillFixture.home, "plugin add ignore-term@rawr-hq --json");
        yield* waitForEvent(forceKillFixture.home, "ready:ignore-term\n");
        yield* TestClock.adjust("186 seconds");
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(NodeServices.layer), Effect.provide(TestClock.layer()))
    );
    expect(failure(forceKilled)).toMatchObject({
      reason: "CommandTimedOut",
      commandPhase: "started",
    });
    const forceKillEvents = await lines(path.join(forceKillFixture.home, "events.log"));
    expect(forceKillEvents).toContain("ready:ignore-term");
    expect(forceKillEvents).not.toContain("end:plugin add ignore-term@rawr-hq --json");
  });

  it("returns from interruption only after the native child and process group are gone", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const controller = new AbortController();
    const operation = Effect.runPromiseExit(session.installPlugin({ selector: "cancel@rawr-hq" }), {
      signal: controller.signal,
    });

    await Effect.runPromise(
      waitForEvent(fixture.home, "ready:cancel\n").pipe(Effect.provide(NodeServices.layer))
    );
    controller.abort();
    const exit = await operation;

    expect(Exit.isFailure(exit)).toBe(true);
    if (!Exit.isFailure(exit)) throw new Error("Expected native command interruption");
    expect(exit.cause.reasons.some(Cause.isInterruptReason)).toBe(true);
    const events = await lines(path.join(fixture.home, "events.log"));
    expect(events).toContain("received:cancel");
    const pidEntry = events.find((event) => event.startsWith("pid:cancel:"));
    const pid = Number(pidEntry?.slice("pid:cancel:".length));
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Expected recorded child PID");
    expect(processIsReachable(pid)).toBe(false);
    expect(processGroupIsReachable(pid)).toBe(false);
  });

  it("refuses the filesystem root as a provider home before native execution", async () => {
    const fixture = await makeFixture();
    const rootHome = path.parse(fixture.home).root;
    const refused = await Effect.runPromiseExit(
      makeCodexEffectPlatformNodeProvider({ command: fixture.command })
        .acquire({ home: rootHome })
        .pipe(Effect.provide(NodeServices.layer))
    );
    expect(failure(refused)).toMatchObject({
      operation: "acquire",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(await Bun.file(path.join(fixture.home, "commands.log")).exists()).toBe(false);
  });

  it("serializes complete session operations within the process", async () => {
    const fixture = await makeFixture();
    const first = await acquire(fixture);
    const second = await acquire(fixture);
    await Effect.runPromise(
      Effect.all([first.inventory(), second.inventory()], { concurrency: "unbounded" })
    );

    const events = await lines(path.join(fixture.home, "events.log"));
    let active = false;
    for (const event of events) {
      if (event.startsWith("start:")) {
        expect(active).toBe(false);
        active = true;
      } else if (event.startsWith("end:")) {
        expect(active).toBe(true);
        active = false;
      }
    }
    expect(active).toBe(false);
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
  });

  it("reads one bounded point-addressed file batch without touching MCP config, ledger, or mcp list", async () => {
    const fixture = await makeFixture();
    const pluginRoot = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition", "1.2.3");
    await mkdir(path.join(pluginRoot, ".codex-plugin"), { recursive: true });
    await mkdir(path.join(pluginRoot, "skills", "state-machine-design"), { recursive: true });
    await writeFile(
      path.join(pluginRoot, ".codex-plugin", "plugin.json"),
      '{"name":"cognition"}\n'
    );
    await writeFile(
      path.join(pluginRoot, "skills", "state-machine-design", "SKILL.md"),
      "state machine\n"
    );
    await writeProviderJson(fixture.home, "codex-plugins.json", {
      installed: [
        {
          pluginId: "cognition@rawr-hq",
          name: "cognition",
          marketplaceName: "rawr-hq",
          version: "1.2.3",
          installed: true,
          enabled: true,
        },
      ],
    });
    // Even with broken config.toml and broken ledger, readPluginFiles never reads MCP state!
    await writeFile(path.join(fixture.home, "config.toml"), "[broken\n");
    await writeFile(path.join(fixture.home, ".habitat-host-mcp-ledger.json"), "{broken\n");

    const session = await acquire(fixture);
    const batch = await Effect.runPromise(
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: ".codex-plugin/plugin.json", maxBytes: 128 },
          { relativePath: "missing.md", maxBytes: 128 },
          { relativePath: "skills/state-machine-design/SKILL.md", maxBytes: 128 },
        ],
      })
    );
    expect(batch.files[1]).toEqual({ kind: "Missing", relativePath: "missing.md" });
    const skill = batch.files[2];
    expect(skill?.kind).toBe("Read");
    if (skill?.kind !== "Read") throw new Error("Expected the skill file observation");
    expect(Buffer.from(skill.contentBase64, "base64").toString("utf8")).toBe("state machine\n");
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);

    const escaped = await Effect.runPromiseExit(
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: [{ relativePath: "../settings.json", maxBytes: 128 }],
      })
    );
    expect(failure(escaped)).toMatchObject({ reason: "InvalidInput", commandPhase: "not-started" });
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);

    const aliasTarget = path.join(fixture.root, "aliased-skill.md");
    await writeFile(aliasTarget, "alias\n");
    await symlink(aliasTarget, path.join(pluginRoot, "alias.md"));
    const aliased = await Effect.runPromiseExit(
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: [{ relativePath: "alias.md", maxBytes: 128 }],
      })
    );
    expect(failure(aliased)).toMatchObject({ reason: "Aliased", commandPhase: "not-started" });
  });

  it("exposes no config or app-server mechanics", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const badMcp = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "agent-bus",
        url: "https://example.com:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(badMcp)).toMatchObject({
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(await Bun.file(path.join(fixture.home, "commands.log")).exists()).toBe(false);
    const skippedMcp = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(skippedMcp.mcpServers).toEqual([]);
    expect(skippedMcp.managedMcpServers).toEqual([]);
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
    expect(Object.keys(session).sort()).toEqual([
      "addMarketplace",
      "addMcpServer",
      "home",
      "installPlugin",
      "inventory",
      "probe",
      "provider",
      "readPluginFiles",
      "removeMarketplace",
      "removeMcpServer",
      "removePlugin",
    ]);
  });
});

async function makeFixture(
  commandName = "fake-codex"
): Promise<Readonly<{ root: string; command: string; home: string }>> {
  const canonicalTmp = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(path.join(canonicalTmp, "rawr-native-provider-test-")));
  roots.push(root);
  const home = path.join(root, "home");
  const command = path.join(root, commandName);
  await mkdir(home);
  await writeFile(command, fakeCodexScript(), { mode: 0o755 });
  await chmod(command, 0o755);
  return Object.freeze({ root, command, home });
}

async function withPathPrefix<A>(root: string, effect: () => Promise<A>): Promise<A> {
  const previous = process.env.PATH;
  process.env.PATH = previous === undefined ? root : `${root}${path.delimiter}${previous}`;
  try {
    return await effect();
  } finally {
    if (previous === undefined) delete process.env.PATH;
    else process.env.PATH = previous;
  }
}

async function withEnvironment<A>(
  values: Readonly<Record<string, string>>,
  effect: () => Promise<A>
): Promise<A> {
  const previous = new Map(Object.keys(values).map((name) => [name, process.env[name]]));
  for (const [name, value] of Object.entries(values)) process.env[name] = value;
  try {
    return await effect();
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

async function acquire(fixture: Readonly<{ command: string; home: string }>) {
  return Effect.runPromise(
    makeNodeCodexNativeAgentProviderResource({
      command: fixture.command,
    }).acquire({ home: fixture.home })
  );
}

async function writeProviderJson(home: string, name: string, value: unknown): Promise<void> {
  await writeFile(path.join(home, name), `${JSON.stringify(value)}\n`);
}

async function lines(file: string): Promise<readonly string[]> {
  const text = await readFile(file, "utf8");
  return text.trim() === "" ? [] : text.trim().split("\n");
}

async function commandLines(home: string): Promise<readonly string[]> {
  return lines(path.join(home, "commands.log"));
}

function failure<A>(exit: Exit.Exit<A, unknown>): Readonly<Record<string, unknown>> | undefined {
  if (!Exit.isFailure(exit)) return undefined;
  const failed = exit.cause.reasons.find(Cause.isFailReason);
  const value = failed?.error;
  return typeof value === "object" && value !== null ? value : undefined;
}

function waitForCommandStart(home: string, command: string): Effect.Effect<void> {
  return waitForEvent(home, `start:${command}\n`);
}

function waitForEvent(home: string, expected: string): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const eventsPath = path.join(home, "events.log");

    const poll = () => {
      void readFile(eventsPath, "utf8").then(
        (events) => {
          if (!active) return;
          if (events.includes(expected)) {
            active = false;
            resume(Effect.void);
            return;
          }
          timer = setTimeout(poll, 5);
        },
        () => {
          if (active) timer = setTimeout(poll, 5);
        }
      );
    };

    poll();
    return Effect.sync(() => {
      active = false;
      if (timer !== undefined) clearTimeout(timer);
    });
  });
}

function processIsReachable(pid: number): boolean {
  return signalTargetIsReachable(pid);
}

function processGroupIsReachable(pid: number): boolean {
  return signalTargetIsReachable(-pid);
}

function signalTargetIsReachable(target: number): boolean {
  try {
    process.kill(target, 0);
    return true;
  } catch (cause) {
    if (isErrnoException(cause) && cause.code === "ESRCH") return false;
    throw cause;
  }
}

function isErrnoException(cause: unknown): cause is NodeJS.ErrnoException {
  return typeof cause === "object" && cause !== null && "code" in cause;
}

function fakeCodexScript(): string {
  return `#!/bin/sh
set -eu
provider_home="$CODEX_HOME"
test "$provider_home" = "$PWD" || exit 65
printf '%s\\n' "$*" >> "$provider_home/commands.log"
printf '%s|%s|%s|%s\\n' "$HOME" "$CODEX_HOME" "\${CLAUDE_CONFIG_DIR:-}" "\${PATH:+set}" >> "$provider_home/env.log"
printf 'start:%s\\n' "$*" >> "$provider_home/events.log"
sleep 0.02
case "$*" in
  "--version") printf '%s\\n' 'codex-cli 0.144.6' ;;
  "plugin marketplace list --json")
    if [ -f "$provider_home/codex-marketplaces.json" ]; then cat "$provider_home/codex-marketplaces.json"; else printf '%s\\n' '{"marketplaces":[]}'; fi ;;
  "plugin list --json")
    if [ -f "$provider_home/codex-plugins.json" ]; then cat "$provider_home/codex-plugins.json"; else printf '%s\\n' '{"installed":[],"available":[]}'; fi ;;
  "mcp list"*)
    printf 'forbidden network-probing mcp list command: %s\\n' "$*" >&2; exit 64 ;;
  "plugin add fail@rawr-hq --json") printf '%s\\n' 'failed' >&2; exit 9 ;;
  "mcp add fail-bus "*|"mcp add agent-bus --url http://127.0.0.1:8094/mcp")
    printf '%s\\n' 'failed' >&2; exit 9 ;;
  "mcp add hang-bus "*)
    sleep 999 ;;
  "mcp add wrote-then-failed-bus "*)
    mcp_name="$3"
    mcp_url="$5"
    CONFIG_FILE="$provider_home/config.toml" MCP_NAME="$mcp_name" MCP_URL="$mcp_url" "${process.execPath}" -e '
      const fs = require("node:fs");
      const toml = require(${JSON.stringify(smolTomlEntryPath)});
      const file = process.env.CONFIG_FILE;
      const doc = fs.existsSync(file) ? toml.parse(fs.readFileSync(file, "utf8")) : {};
      const servers = doc.mcp_servers && typeof doc.mcp_servers === "object" ? doc.mcp_servers : {};
      servers[process.env.MCP_NAME] = { url: process.env.MCP_URL };
      doc.mcp_servers = servers;
      fs.writeFileSync(file, toml.stringify(doc) + "\\n");
    '
    printf '%s\\n' 'failed after write' >&2
    exit 9 ;;
  "mcp add corrupt-on-fail-bus "*)
    printf '[corrupt\\n' > "$provider_home/config.toml"
    printf '%s\\n' 'crashed' >&2
    exit 9 ;;
  "mcp add readonly-fail-bus "*)
    chmod 0555 "$provider_home"
    printf '%s\\n' 'failed' >&2
    exit 9 ;;
  "mcp add "*)
    mcp_name="$3"
    mcp_url="$5"
    CONFIG_FILE="$provider_home/config.toml" MCP_NAME="$mcp_name" MCP_URL="$mcp_url" "${process.execPath}" -e '
      const fs = require("node:fs");
      const toml = require(${JSON.stringify(smolTomlEntryPath)});
      const file = process.env.CONFIG_FILE;
      const name = process.env.MCP_NAME;
      const url = process.env.MCP_URL;
      const doc = fs.existsSync(file) ? toml.parse(fs.readFileSync(file, "utf8")) : {};
      const servers = doc.mcp_servers && typeof doc.mcp_servers === "object" ? doc.mcp_servers : {};
      servers[name] = { url };
      doc.mcp_servers = servers;
      fs.writeFileSync(file, toml.stringify(doc) + "\\n");
    '
    printf '%s\\n' '{}' ;;
  "mcp remove "*)
    mcp_name="$3"
    CONFIG_FILE="$provider_home/config.toml" MCP_NAME="$mcp_name" "${process.execPath}" -e '
      const fs = require("node:fs");
      const toml = require(${JSON.stringify(smolTomlEntryPath)});
      const file = process.env.CONFIG_FILE;
      const name = process.env.MCP_NAME;
      const doc = fs.existsSync(file) ? toml.parse(fs.readFileSync(file, "utf8")) : {};
      const servers = doc.mcp_servers && typeof doc.mcp_servers === "object" ? doc.mcp_servers : {};
      if (!Object.prototype.hasOwnProperty.call(servers, name)) {
        process.stderr.write("No MCP server found with name: " + name + "\\n");
        process.exit(1);
      }
      delete servers[name];
      doc.mcp_servers = servers;
      fs.writeFileSync(file, toml.stringify(doc) + "\\n");
    '
    printf '%s\\n' '{}' ;;
  "plugin add hang@rawr-hq --json") sleep 999 ;;
  "plugin add cancel@rawr-hq --json")
    trap 'printf "%s\\n" "received:cancel" >> "$provider_home/events.log"; exit 0' TERM
    printf "pid:cancel:%s\\n" "$$" >> "$provider_home/events.log"
    printf "%s\\n" "ready:cancel" >> "$provider_home/events.log"
    while :; do sleep 1; done ;;
  "plugin add ignore-term@rawr-hq --json")
    trap 'printf "%s\\n" "received:SIGTERM" >> "$provider_home/events.log"' TERM
    printf "%s\\n" "ready:ignore-term" >> "$provider_home/events.log"
    while :; do sleep 1; done ;;
  "plugin marketplace add "*|"plugin marketplace remove "*|"plugin add "*|"plugin remove "*) printf '%s\\n' '{}' ;;
  *) printf 'unexpected command: %s\\n' "$*" >&2; exit 64 ;;
esac
printf 'end:%s\\n' "$*" >> "$provider_home/events.log"
`;
}
