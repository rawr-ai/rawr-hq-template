import { afterEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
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
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { NodeServices } from "@effect/platform-node";
import {
  type NativeAgentProviderFailure,
  projectAntigravityPluginBundle,
} from "@habitat-ai/resource-native-agent-provider";
import { Cause, Effect, Exit, Fiber, FileSystem, Layer, PlatformError } from "effect";
import { TestClock } from "effect/testing";

import {
  makeAntigravityEffectPlatformNodeProvider,
  makeNodeAntigravityNativeAgentProviderResource,
} from "../index";

function resolveHostAgyBinary(): string | null {
  const pathEntries = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const candidates = [
    ...pathEntries.map((dir) => path.join(dir, "agy")),
    path.join(homedir(), ".local", "bin", "agy"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const HOST_AGY_BINARY = resolveHostAgyBinary();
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

describe("antigravity-effect-platform-node", () => {
  it("lists local origins without initializing a home or assigning ledger ownership", async () => {
    const { command, home } = await makeFixture();
    const read = makeNodeAntigravityNativeAgentProviderResource({ command }).listLocalPlugins({
      home,
    });
    expect(await Effect.runPromise(read)).toMatchObject({
      coverage: "unavailable",
      issues: [{ code: "Uninitialized", marketplace: null, name: null }],
    });
    expect(await readdir(home)).toEqual([]);
    const root = path.join(home, ".gemini");
    await mkdir(root);
    const rows = [
      { name: "Native", source: "antigravity", enabled: false, path: "/private/secret" },
      { name: "Claude", source: "claude-code", version: "1.0.0" },
      { name: "Gemini", source: "gemini-cli" },
      { name: "Manual", source: "" },
      { name: "Other" },
    ];
    const file = path.join(root, "agy-plugins.json");
    await writeFile(file, JSON.stringify(rows));
    const result = await Effect.runPromise(read);
    expect(result.registrations.every((row) => !("codex" in row))).toBe(true);
    expect(result.coverage).toBe("complete");
    expect(result.marketplaces).toEqual([]);
    expect(
      result.registrations.map(({ name, origin, marketplace, enabled }) => [
        name,
        origin,
        marketplace,
        enabled,
      ])
    ).toEqual([
      ["Claude", "imported-claude-code", null, null],
      ["Gemini", "imported-gemini-cli", null, null],
      ["Manual", "unmanaged-local", null, null],
      ["Native", "marketplace", null, false],
      ["Other", "unknown", null, null],
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(await readFile(file, "utf8")).toBe(JSON.stringify(rows));
    expect(await commandLines(root)).toEqual(["plugin list --json"]);
  });

  it("resolves the ordinary agy command from PATH and isolates both disposable and .gemini home shapes", async () => {
    const fixture = await makeFixture("agy");
    await mkdir(path.join(fixture.home, ".gemini"));
    const liveShapedUserRoot = path.join(fixture.root, "live-user");
    const liveShapedGeminiHome = path.join(liveShapedUserRoot, ".gemini");
    await mkdir(liveShapedGeminiHome, { recursive: true });

    const callerHome = path.join(fixture.root, "caller-home");
    const claudeHome = path.join(fixture.root, "claude-home");
    const codexHome = path.join(fixture.root, "codex-home");
    await mkdir(callerHome);
    await mkdir(claudeHome);
    await mkdir(codexHome);

    await withPathPrefix(fixture.root, async () => {
      await withEnvironment(
        { HOME: callerHome, CLAUDE_CONFIG_DIR: claudeHome, CODEX_HOME: codexHome },
        async () => {
          const disposableSession = await Effect.runPromise(
            makeNodeAntigravityNativeAgentProviderResource().acquire({ home: fixture.home })
          );
          expect(await Effect.runPromise(disposableSession.probe())).toEqual({
            provider: "antigravity",
            home: fixture.home,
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
          });

          const liveShapedSession = await Effect.runPromise(
            makeNodeAntigravityNativeAgentProviderResource().acquire({
              home: liveShapedGeminiHome,
            })
          );
          expect(await Effect.runPromise(liveShapedSession.probe())).toMatchObject({
            provider: "antigravity",
            home: liveShapedGeminiHome,
            version: "1.5.20",
          });
        }
      );
    });

    expect(await commandLines(path.join(fixture.home, ".gemini"))).toEqual(["--version"]);
    expect(await lines(path.join(fixture.home, ".gemini", "env.log"))).toEqual([
      `${fixture.home}|${path.join(fixture.home, ".gemini")}|${claudeHome}|${codexHome}|set`,
    ]);

    expect(await commandLines(liveShapedGeminiHome)).toEqual(["--version"]);
    expect(await lines(path.join(liveShapedGeminiHome, "env.log"))).toEqual([
      `${liveShapedUserRoot}|${liveShapedGeminiHome}|${claudeHome}|${codexHome}|set`,
    ]);

    expect(await readdir(callerHome)).toEqual([]);
    expect(await readdir(claudeHome)).toEqual([]);
    expect(await readdir(codexHome)).toEqual([]);

    // Verify `home` and `home/.gemini` share the exact same geminiRoot-keyed Semaphore!
    const sharedDotGeminiSession = await Effect.runPromise(
      makeNodeAntigravityNativeAgentProviderResource({ command: fixture.command }).acquire({
        home: path.join(fixture.home, ".gemini"),
      })
    );
    const sharedDisposableSession = await acquire(fixture);
    await withEnvironment({ FAKE_AGY_SLEEP_MS: "40" }, async () => {
      await Promise.all([
        Effect.runPromise(sharedDisposableSession.probe()),
        Effect.runPromise(sharedDotGeminiSession.probe()),
      ]);
    });
    const spanEntries = await lines(path.join(fixture.home, ".gemini", "spans.log"));
    expect(spanEntries).toEqual(["enter", "exit", "enter", "exit"]);
  });

  it("probes an uninitialized named home in private scratch and initializes only on explicit apply", async () => {
    const fixture = await makeFixture();
    const geminiRoot = path.join(fixture.home, ".gemini");
    const capture = path.join(fixture.root, "version-probe.json");
    await writeFile(fixture.command, fakeAgyScript(capture));
    expect(await readdir(fixture.home)).toEqual([]);
    const session = await acquire(fixture);
    await withEnvironment(
      {
        CODEX_HOME: fixture.home,
        CLAUDE_CONFIG_DIR: fixture.home,
        AGY_FIXTURE_TRUST: "fixture",
        ...(process.platform === "win32" ? {} : { TMPDIR: fixture.home }),
      },
      async () => {
        expect(await Effect.runPromise(session.probe())).toMatchObject({
          provider: "antigravity",
          home: fixture.home,
          version: "1.5.20",
        });
      }
    );
    const witness = JSON.parse(await readFile(capture, "utf8"));
    expect(witness).toEqual({
      home: expect.stringContaining("habitat-agy-version-probe-"),
      cwd: path.join(witness.home, ".gemini"),
      args: ["--version"],
      claudeConfig: null,
      codexConfig: null,
      trust: null,
      temp: witness.home,
    });
    expect(witness.home).not.toBe(fixture.home);
    expect(witness.home.startsWith(`${fixture.home}${path.sep}`)).toBe(false);
    expect(existsSync(witness.home)).toBe(false);
    expect(await Effect.runPromise(session.inventory())).toEqual({
      provider: "antigravity",
      antigravityHomeState: "Uninitialized",
      marketplaces: [],
      plugins: [],
      mcpServers: [],
      managedMcpServers: [],
    });
    expect(
      failure(
        await Effect.runPromiseExit(
          session.readPluginFiles({
            selector: "missing@fixture-hq",
            files: [{ relativePath: "plugin.json", maxBytes: 128 }],
          })
        )
      )
    ).toMatchObject({ reason: "Missing", commandPhase: "not-started" });
    const resource = makeNodeAntigravityNativeAgentProviderResource({ command: fixture.command });
    expect(
      failure(await Effect.runPromiseExit(resource.acquire({ home: geminiRoot })))
    ).toMatchObject({
      operation: "acquire",
      reason: "Missing",
      commandPhase: "not-started",
    });
    expect(await readdir(fixture.home)).toEqual([]);

    await symlink(path.join(fixture.root, "absent"), geminiRoot);
    expect(failure(await Effect.runPromiseExit(session.probe()))).toMatchObject({
      operation: "probe",
      reason: "Aliased",
      commandPhase: "not-started",
      path: geminiRoot,
    });
    expect(failure(await Effect.runPromiseExit(session.inventory()))).toMatchObject({
      operation: "inventory",
      reason: "Aliased",
      commandPhase: "not-started",
      path: geminiRoot,
    });
    await rm(geminiRoot);
    expect(await readdir(fixture.home)).toEqual([]);

    const market = await createSampleMarketplace(
      path.join(fixture.root, "first-use-marketplace"),
      "fixture-hq"
    );
    await Effect.runPromise(session.addMarketplace({ kind: "local", root: market }));
    await Effect.runPromise(session.installPlugin({ selector: "cognition@fixture-hq" }));
    const initialized = await Effect.runPromise(session.inventory());
    expect(initialized.antigravityHomeState).toBeUndefined();
    expect(initialized.plugins).toContainEqual(
      expect.objectContaining({
        selector: "cognition@fixture-hq",
        installed: true,
        enabled: true,
      })
    );
    expect((await Effect.runPromise(session.probe())).provider).toBe("antigravity");
  });

  it("stages local and Git marketplaces, classifies plugin provenance, and reads bounded plugin files", async () => {
    const fixture = await makeFixture();
    const localMarketplace = await createSampleMarketplace(
      path.join(fixture.root, "local-marketplace"),
      "local-hq"
    );
    const gitRepoDir = await createSampleMarketplace(
      path.join(fixture.root, "git-marketplace"),
      "rawr-hq"
    );
    const gitConfig = path.join(fixture.root, "gitconfig");
    const repoUrl = "https://example.invalid/rawr-hq.git";
    await writeFile(gitConfig, "", { mode: 0o600 });

    const gitEnv = {
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
    };
    execFileSync("git", ["config", "--global", "user.name", "Test"], {
      env: { ...process.env, ...gitEnv },
    });
    execFileSync("git", ["config", "--global", "user.email", "test@example.invalid"], {
      env: { ...process.env, ...gitEnv },
    });
    execFileSync(
      "git",
      ["config", "--global", `url.${pathToFileURL(gitRepoDir).href}.insteadOf`, repoUrl],
      { env: { ...process.env, ...gitEnv } }
    );
    execFileSync("git", ["init", "--initial-branch=main", "--quiet"], {
      cwd: gitRepoDir,
      env: { ...process.env, ...gitEnv },
    });
    execFileSync("git", ["add", "--all"], { cwd: gitRepoDir, env: { ...process.env, ...gitEnv } });
    execFileSync("git", ["commit", "-m", "initial", "--quiet"], {
      cwd: gitRepoDir,
      env: { ...process.env, ...gitEnv },
    });
    execFileSync("git", ["tag", "v2026.2.8"], {
      cwd: gitRepoDir,
      env: { ...process.env, ...gitEnv },
    });

    await withEnvironment(gitEnv, async () => {
      const session = await acquire(fixture);
      await Effect.runPromise(session.addMarketplace({ kind: "local", root: localMarketplace }));
      await Effect.runPromise(
        session.addMarketplace({
          kind: "git",
          repositoryUrl: repoUrl,
          revision: "v2026.2.8",
          sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
        })
      );
      await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.enablePlugin({ selector: "cognition@rawr-hq" }));

      const geminiRoot = path.join(fixture.home, ".gemini");
      const foreignPluginRoot = path.join(geminiRoot, "config", "plugins", "foreign-agy");
      const messyForeignRoot = path.join(geminiRoot, "config", "plugins", "messy-version-plugin");
      await mkdir(foreignPluginRoot, { recursive: true });
      await mkdir(messyForeignRoot, { recursive: true });
      await writeFile(
        path.join(foreignPluginRoot, "plugin.json"),
        JSON.stringify({
          name: "foreign-agy",
          version: "1.0.0",
          repository: "https://example.invalid/other.git",
        })
      );
      await writeFile(
        path.join(messyForeignRoot, "plugin.json"),
        JSON.stringify({
          name: "messy-version-plugin",
          version: "1.0 beta",
        })
      );

      const currentPlugins = JSON.parse(
        await readFile(path.join(geminiRoot, "agy-plugins.json"), "utf8")
      ) as Record<string, unknown>[];
      currentPlugins.push(
        {
          name: "MyPlugin",
          enabled: true,
          version: "2.0.0",
          source: "antigravity",
          path: path.join(geminiRoot, "config", "plugins", "MyPlugin"),
        },
        {
          name: "claude-imported",
          enabled: true,
          version: "1.0.0",
          source: "claude-code",
          path: path.join(geminiRoot, "config", "plugins", "claude-imported"),
        },
        {
          name: "gemini-imported",
          enabled: false,
          version: "1.0.0",
          source: "gemini-cli",
          path: path.join(geminiRoot, "config", "plugins", "gemini-imported"),
        },
        {
          name: "foreign-agy",
          enabled: true,
          version: "1.0.0",
          source: "antigravity",
          path: foreignPluginRoot,
        },
        {
          name: "messy-version-plugin",
          enabled: true,
          version: "1.0 beta",
          source: "antigravity",
          path: messyForeignRoot,
        },
        {
          name: "manual-local",
          enabled: true,
          path: path.join(geminiRoot, "config", "plugins", "manual-local"),
        }
      );
      await writeFile(
        path.join(geminiRoot, "agy-plugins.json"),
        `${JSON.stringify(currentPlugins, null, 2)}\n`
      );

      // A6.1: Make unledgered `messy-version-plugin` unreadable (0o000) to prove unledgered plugins
      // skip whole-tree hashing completely and map non-canonical `"1.0 beta"` to `version: null`!
      await chmod(messyForeignRoot, 0o000);
      try {
        const live = await Effect.runPromise(session.inventory());
        expect(live).toEqual({
          provider: "antigravity",
          marketplaces: [
            {
              identity: "local-hq",
              source: { kind: "local", root: localMarketplace },
              installedRoot: path.join(geminiRoot, "config", "marketplaces", "local-hq"),
            },
            {
              identity: "rawr-hq",
              source: { kind: "git", repositoryUrl: repoUrl, revision: "v2026.2.8" },
              installedRoot: path.join(geminiRoot, "config", "marketplaces", "rawr-hq"),
            },
          ],
          plugins: [
            {
              selector: "MyPlugin@antigravity-marketplace",
              marketplaceIdentity: "antigravity-marketplace",
              name: "MyPlugin",
              installed: true,
              enabled: true,
              version: "2.0.0",
              root: path.join(geminiRoot, "config", "plugins", "MyPlugin"),
            },
            {
              selector: "claude-imported@imported-claude-code",
              marketplaceIdentity: "imported-claude-code",
              name: "claude-imported",
              installed: true,
              enabled: true,
              version: "1.0.0",
              root: path.join(geminiRoot, "config", "plugins", "claude-imported"),
            },
            {
              selector: "cognition@rawr-hq",
              marketplaceIdentity: "rawr-hq",
              name: "cognition",
              installed: true,
              enabled: true,
              version: "1.2.3",
              root: path.join(geminiRoot, "config", "plugins", "cognition"),
            },
            {
              selector: "foreign-agy@antigravity-marketplace",
              marketplaceIdentity: "antigravity-marketplace",
              name: "foreign-agy",
              installed: true,
              enabled: true,
              version: "1.0.0",
              root: foreignPluginRoot,
            },
            {
              selector: "gemini-imported@imported-gemini-cli",
              marketplaceIdentity: "imported-gemini-cli",
              name: "gemini-imported",
              installed: true,
              enabled: false,
              version: "1.0.0",
              root: path.join(geminiRoot, "config", "plugins", "gemini-imported"),
            },
            {
              selector: "manual-local@unmanaged-local",
              marketplaceIdentity: "unmanaged-local",
              name: "manual-local",
              installed: true,
              enabled: true,
              version: null,
              root: path.join(geminiRoot, "config", "plugins", "manual-local"),
            },
            {
              selector: "messy-version-plugin@antigravity-marketplace",
              marketplaceIdentity: "antigravity-marketplace",
              name: "messy-version-plugin",
              installed: true,
              enabled: true,
              version: null,
              root: messyForeignRoot,
            },
          ],
          mcpServers: [],
          managedMcpServers: [],
        });
      } finally {
        await chmod(messyForeignRoot, 0o755);
      }

      // A6.2: For a ledger-known plugin (`cognition@rawr-hq`), `chmod 0o000` on an inner subdirectory
      // MUST propagate `FilesystemFailed` instead of silently misclassifying as foreign!
      const cognitionSkillDir = path.join(
        geminiRoot,
        "config",
        "plugins",
        "cognition",
        "skills",
        "framing-design"
      );
      await chmod(cognitionSkillDir, 0o000);
      try {
        const unreadableLedgerKnown = await Effect.runPromiseExit(session.inventory());
        expect(failure(unreadableLedgerKnown)).toMatchObject({
          reason: "FilesystemFailed",
          commandPhase: "command-returned",
        });
      } finally {
        await chmod(cognitionSkillDir, 0o755);
      }

      const batch = await Effect.runPromise(
        session.readPluginFiles({
          selector: "cognition@rawr-hq",
          files: [
            { relativePath: "agents/reviewer.md", maxBytes: 512 },
            { relativePath: "missing.txt", maxBytes: 128 },
            { relativePath: "plugin.json", maxBytes: 2 },
          ],
        })
      );
      expect(batch.files[0]?.kind).toBe("Read");
      expect(batch.files[1]).toEqual({ kind: "Missing", relativePath: "missing.txt" });
      expect(batch.files[2]).toEqual({ kind: "TooLarge", relativePath: "plugin.json" });

      // One native listing serves every plugin of a multi-plugin read.
      const listingsBefore = (await commandLines(geminiRoot)).length;
      const batches = await Effect.runPromise(
        session.readPluginFileBatches({
          plugins: [
            {
              selector: "cognition@rawr-hq",
              files: [{ relativePath: "agents/reviewer.md", maxBytes: 512 }],
            },
            {
              selector: "absent@rawr-hq",
              files: [{ relativePath: "plugin.json", maxBytes: 128 }],
            },
            {
              selector: "missing@fixture-hq",
              files: [{ relativePath: "plugin.json", maxBytes: 128 }],
            },
          ],
        })
      );
      expect((await commandLines(geminiRoot)).slice(listingsBefore)).toEqual([
        "plugin list --json",
      ]);
      expect(batches.plugins[0]).toEqual({
        kind: "Observed",
        observation: { selector: "cognition@rawr-hq", files: [batch.files[0]] },
      });
      expect(batches.plugins.slice(1)).toMatchObject([
        { kind: "Unavailable", selector: "absent@rawr-hq", reason: "Missing" },
        { kind: "Unavailable", selector: "missing@fixture-hq", reason: "Missing" },
      ]);

      await Effect.runPromise(session.removePlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.removeMarketplace({ identity: "local-hq" }));
    });
  });

  it("maps native Antigravity command and protocol failures accurately", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const geminiRoot = path.join(fixture.home, ".gemini");
    await mkdir(geminiRoot, { recursive: true });

    await writeFile(path.join(geminiRoot, "agy-plugins.json"), "{}\n");
    const invalidShape = await Effect.runPromiseExit(session.inventory());
    expect(failure(invalidShape)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    await writeFile(
      path.join(geminiRoot, "agy-plugins.json"),
      JSON.stringify([{ name: "cognition", source: "unknown-vendor" }])
    );
    const unsupportedSource = await Effect.runPromiseExit(session.inventory());
    expect(failure(unsupportedSource)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    const returned = await Effect.runPromiseExit(
      session.enablePlugin({ selector: "fail@rawr-hq" })
    );
    expect(failure(returned)).toMatchObject({
      reason: "CommandFailed",
      commandPhase: "command-returned",
    });

    await rm(fixture.command);
    const notStarted = await Effect.runPromiseExit(
      session.removePlugin({ selector: "cognition@rawr-hq" })
    );
    expect(failure(notStarted)).toMatchObject({ reason: "Missing", commandPhase: "not-started" });
  });

  it("exposes enablement and matches the closed session surface", async () => {
    const fixture = await makeFixture();
    await mkdir(path.join(fixture.home, ".gemini"));
    const session = await acquire(fixture);
    expect(Object.keys(session).sort()).toEqual([
      "addMarketplace",
      "addMcpServer",
      "enablePlugin",
      "home",
      "installPlugin",
      "inventory",
      "probe",
      "provider",
      "readPluginFileBatches",
      "readPluginFiles",
      "removeMarketplace",
      "removeMcpServer",
      "removePlugin",
    ]);

    const capabilities = await Effect.runPromise(session.probe());
    expect(capabilities.capabilities).toContain("mcp-add");
    expect(capabilities.capabilities).toContain("mcp-remove");

    const invalidInventoryOptions = await Effect.runPromiseExit(
      session.inventory({ extra: true } as never)
    );
    expect(failure(invalidInventoryOptions)).toMatchObject({
      _tag: "NativeAgentProviderFailure",
      provider: "antigravity",
      operation: "inventory",
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: "Provider inventory options are invalid",
    });

    const scopedInventory = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, relevantOwnerPluginIds: ["cognition"] })
    );
    expect(scopedInventory.mcpServers).toEqual([]);
    expect(scopedInventory.managedMcpServers).toEqual([]);

    const invalidMcpAdd = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "bad.name",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(invalidMcpAdd)).toMatchObject({
      provider: "antigravity",
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: "MCP server add input is not canonical",
    });

    const nonLoopbackMcpAdd = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "agent-bus",
        url: "https://example.com:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(nonLoopbackMcpAdd)).toMatchObject({
      _tag: "NativeAgentProviderFailure",
      provider: "antigravity",
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: "MCP server add input is not canonical",
    });

    const invalidMcpRemove = await Effect.runPromiseExit(
      session.removeMcpServer({ name: "bad.name" })
    );
    expect(failure(invalidMcpRemove)).toMatchObject({
      provider: "antigravity",
      operation: "mcp-remove",
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: "MCP server name is not canonical",
    });

    const disposableRoot = path.join(fixture.root, "disposable-run");
    const dotGeminiHome = path.join(disposableRoot, ".gemini");
    const namedHome = path.join(disposableRoot, "antigravity");
    const outsideHome = path.join(fixture.root, "outside-antigravity");
    await mkdir(dotGeminiHome, { recursive: true });
    await mkdir(namedHome, { recursive: true });
    await mkdir(outsideHome, { recursive: true });

    const resource = makeNodeAntigravityNativeAgentProviderResource({ command: fixture.command });
    const admittedDotGemini = await Effect.runPromise(
      resource.acquire({ home: dotGeminiHome, disposableRoot })
    );
    expect(admittedDotGemini.home).toBe(dotGeminiHome);

    const admittedNamedHome = await Effect.runPromise(
      resource.acquire({ home: namedHome, disposableRoot })
    );
    expect(admittedNamedHome.home).toBe(namedHome);

    const rejectedOutside = await Effect.runPromiseExit(
      resource.acquire({ home: outsideHome, disposableRoot })
    );
    expect(failure(rejectedOutside)).toMatchObject({
      provider: "antigravity",
      operation: "acquire",
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: expect.stringContaining("OutsideDisposableRoot"),
    });

    const rejectedEqualRoot = await Effect.runPromiseExit(
      resource.acquire({ home: disposableRoot, disposableRoot })
    );
    expect(failure(rejectedEqualRoot)).toMatchObject({
      provider: "antigravity",
      operation: "acquire",
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: expect.stringContaining("OutsideDisposableRoot"),
    });
  });

  it("refuses disposable Antigravity homes nested beneath an ancestor .agents directory", async () => {
    const fixture = await makeFixture();
    const workspaceRoot = path.join(fixture.root, "workspace-with-agents");
    const nestedAgents = path.join(workspaceRoot, ".agents", "skills");
    const nestedDisposableHome = path.join(workspaceRoot, "disposable", "antigravity");
    const nestedDotGeminiHome = path.join(workspaceRoot, "disposable-dot", ".gemini");
    await mkdir(nestedAgents, { recursive: true });
    await mkdir(nestedDisposableHome, { recursive: true });
    await mkdir(nestedDotGeminiHome, { recursive: true });

    const resource = makeNodeAntigravityNativeAgentProviderResource({ command: fixture.command });

    const disposableExit = await Effect.runPromiseExit(
      resource.acquire({ home: nestedDisposableHome })
    );
    expect(failure(disposableExit)).toMatchObject({
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: "Antigravity target home cannot reside beneath an ancestor .agents directory",
    });

    const dotGeminiExit = await Effect.runPromiseExit(
      resource.acquire({ home: nestedDotGeminiHome })
    );
    expect(failure(dotGeminiExit)).toMatchObject({
      reason: "InvalidInput",
      commandPhase: "not-started",
      detail: "Antigravity target home cannot reside beneath an ancestor .agents directory",
    });
  });

  it("enforces Git-source projection byte parity and whole-tree ledger ownership across collisions, dropped members, and failed marketplace refreshes", async () => {
    const fixture = await makeFixture();
    const gitRepoDir = await createSampleMarketplace(
      path.join(fixture.root, "git-catalog"),
      "rawr-hq",
      ["cognition", "docs"]
    );
    const gitConfig = path.join(fixture.root, "gitconfig");
    const repoUrl = "https://github.com/example/catalog.git";
    await writeFile(gitConfig, "", { mode: 0o600 });

    const gitEnv = {
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
    };
    execFileSync("git", ["config", "--global", "user.name", "Test"], {
      env: { ...process.env, ...gitEnv },
    });
    execFileSync("git", ["config", "--global", "user.email", "test@example.invalid"], {
      env: { ...process.env, ...gitEnv },
    });
    execFileSync(
      "git",
      ["config", "--global", `url.${pathToFileURL(gitRepoDir).href}.insteadOf`, repoUrl],
      { env: { ...process.env, ...gitEnv } }
    );
    execFileSync("git", ["init", "--initial-branch=main", "--quiet"], {
      cwd: gitRepoDir,
      env: { ...process.env, ...gitEnv },
    });
    execFileSync("git", ["add", "--all"], { cwd: gitRepoDir, env: { ...process.env, ...gitEnv } });
    execFileSync("git", ["commit", "-m", "v1", "--quiet"], {
      cwd: gitRepoDir,
      env: { ...process.env, ...gitEnv },
    });
    execFileSync("git", ["tag", "v1.0.0"], {
      cwd: gitRepoDir,
      env: { ...process.env, ...gitEnv },
    });

    await withEnvironment(gitEnv, async () => {
      const session = await acquire(fixture);
      const geminiRoot = path.join(fixture.home, ".gemini");

      // 1. Pre-install a same-name foreign plugin (`cognition`) without `repository`
      //    plus a foreign plugin (`search`) whose `repository` matches `repoUrl` with no ledger entry.
      const installedCognitionDir = path.join(geminiRoot, "config", "plugins", "cognition");
      const foreignSearchDir = path.join(geminiRoot, "config", "plugins", "search");
      await mkdir(installedCognitionDir, { recursive: true });
      await mkdir(foreignSearchDir, { recursive: true });
      await writeFile(
        path.join(installedCognitionDir, "plugin.json"),
        `${JSON.stringify({ name: "cognition", version: "9.9.9" }, null, 2)}\n`
      );
      await writeFile(
        path.join(foreignSearchDir, "plugin.json"),
        `${JSON.stringify({ name: "search", version: "0.5.0", repository: repoUrl }, null, 2)}\n`
      );
      await writeFile(
        path.join(geminiRoot, "agy-plugins.json"),
        `${JSON.stringify(
          [
            {
              name: "cognition",
              enabled: true,
              version: "9.9.9",
              source: "antigravity",
              path: installedCognitionDir,
            },
            {
              name: "search",
              enabled: true,
              version: "0.5.0",
              source: "antigravity",
              path: foreignSearchDir,
            },
          ],
          null,
          2
        )}\n`
      );

      // Stage Git marketplace v1 (`cognition`, `docs`). Foreign `cognition` and `search` MUST stay `antigravity-marketplace`.
      await Effect.runPromise(
        session.addMarketplace({
          kind: "git",
          repositoryUrl: repoUrl,
          revision: "v1.0.0",
          sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
        })
      );
      const withPreexistingForeign = await Effect.runPromise(session.inventory());
      expect(withPreexistingForeign.plugins).toEqual([
        expect.objectContaining({
          selector: "cognition@antigravity-marketplace",
          marketplaceIdentity: "antigravity-marketplace",
          name: "cognition",
        }),
        expect.objectContaining({
          selector: "search@antigravity-marketplace",
          marketplaceIdentity: "antigravity-marketplace",
          name: "search",
        }),
      ]);

      // Under-lock guards MUST refuse to overwrite or uninstall unmanaged `cognition`!
      const refusedInstall = await Effect.runPromiseExit(
        session.installPlugin({ selector: "cognition@rawr-hq" })
      );
      expect(failure(refusedInstall)).toMatchObject({
        reason: "InvalidInput",
        commandPhase: "not-started",
        detail: "Refusing to overwrite unmanaged Antigravity plugin",
      });
      const refusedUninstall = await Effect.runPromiseExit(
        session.removePlugin({ selector: "cognition@rawr-hq" })
      );
      expect(failure(refusedUninstall)).toMatchObject({
        reason: "InvalidInput",
        commandPhase: "not-started",
        detail: "Refusing to uninstall unmanaged Antigravity plugin",
      });

      // Operator uninstalls foreign `cognition` directly via `agy`, freeing the slot.
      execFileSync(fixture.command, ["plugin", "uninstall", "cognition"], {
        cwd: geminiRoot,
        env: { ...process.env, HOME: fixture.home },
      });

      // 2. Install Habitat-managed `cognition@rawr-hq` and `docs@rawr-hq`; verify exact Git byte parity!
      await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.installPlugin({ selector: "docs@rawr-hq" }));

      // Verify Antigravity desktop `.in_use` runtime markers do NOT invalidate whole-tree digest ownership!
      await mkdir(path.join(installedCognitionDir, ".in_use"), { recursive: true });
      await writeFile(path.join(installedCognitionDir, ".in_use", "session.lock"), "active\n");

      const sourceEntries = await readSampleSourceEntries(
        path.join(gitRepoDir, "plugins", "agents", "cognition")
      );
      const expectedGitProjection = projectAntigravityPluginBundle({
        entries: sourceEntries,
        repositoryUrl: repoUrl,
      });
      expect(expectedGitProjection.ok).toBe(true);
      if (!expectedGitProjection.ok) throw new Error(expectedGitProjection.detail);

      const stagedCognitionDir = path.join(
        geminiRoot,
        "config",
        "marketplaces",
        "rawr-hq",
        "plugins",
        "cognition"
      );
      for (const entry of expectedGitProjection.entries) {
        const stagedBytes = await readFile(path.join(stagedCognitionDir, entry.path));
        expect(Buffer.from(stagedBytes)).toEqual(Buffer.from(entry.bytes));
      }

      const readBatch = await Effect.runPromise(
        session.readPluginFiles({
          selector: "cognition@rawr-hq",
          files: expectedGitProjection.entries.map((entry) => ({
            relativePath: entry.path,
            maxBytes: entry.bytes.byteLength,
          })),
        })
      );
      for (const [index, expected] of expectedGitProjection.entries.entries()) {
        const actual = readBatch.files[index];
        if (actual?.kind !== "Read") throw new Error("Expected Read observation");
        expect(Buffer.from(actual.contentBase64, "base64")).toEqual(Buffer.from(expected.bytes));
      }

      // 3. Remove marketplace (`marketplace-remove`) and simulate failed `marketplace-add`:
      //    installed plugins MUST retain `@rawr-hq` provenance via `.habitat-plugin-ledger.json`!
      await Effect.runPromise(session.removeMarketplace({ identity: "rawr-hq" }));
      const failedAdd = await Effect.runPromiseExit(
        session.addMarketplace({
          kind: "git",
          repositoryUrl: repoUrl,
          revision: "nonexistent-tag",
          sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
        })
      );
      expect(Exit.isFailure(failedAdd)).toBe(true);

      const afterFailedAdd = await Effect.runPromise(session.inventory());
      expect(afterFailedAdd.marketplaces).toEqual([]);
      expect(afterFailedAdd.plugins.map((plugin) => plugin.selector)).toEqual([
        "cognition@rawr-hq",
        "docs@rawr-hq",
        "search@antigravity-marketplace",
      ]);

      // 4. Publish tag v2.0.0 dropping `docs` from the catalog; re-stage v2.0.0:
      //    `docs` MUST still be attributed to `docs@rawr-hq` so omitted retirement can uninstall it!
      await rm(gitRepoDir, { recursive: true, force: true });
      await createSampleMarketplace(gitRepoDir, "rawr-hq", ["cognition"]);
      execFileSync("git", ["init", "--initial-branch=main", "--quiet"], {
        cwd: gitRepoDir,
        env: { ...process.env, ...gitEnv },
      });
      execFileSync("git", ["add", "--all"], {
        cwd: gitRepoDir,
        env: { ...process.env, ...gitEnv },
      });
      execFileSync("git", ["commit", "-m", "v2", "--quiet"], {
        cwd: gitRepoDir,
        env: { ...process.env, ...gitEnv },
      });
      execFileSync("git", ["tag", "v2.0.0"], {
        cwd: gitRepoDir,
        env: { ...process.env, ...gitEnv },
      });

      await Effect.runPromise(
        session.addMarketplace({
          kind: "git",
          repositoryUrl: repoUrl,
          revision: "v2.0.0",
          sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"],
        })
      );
      const afterRestageV2 = await Effect.runPromise(session.inventory());
      expect(afterRestageV2.plugins.map((plugin) => plugin.selector)).toEqual([
        "cognition@rawr-hq",
        "docs@rawr-hq",
        "search@antigravity-marketplace",
      ]);

      await Effect.runPromise(session.removePlugin({ selector: "docs@rawr-hq" }));
      const ledgerAfterDocsRemoval = JSON.parse(
        await readFile(path.join(geminiRoot, "config", ".habitat-plugin-ledger.json"), "utf8")
      ) as {
        schemaVersion: number;
        plugins: { name: string; installedTreeSha256: string; acceptedTreeSha256s: string[] }[];
      };
      expect(ledgerAfterDocsRemoval.schemaVersion).toBe(1);
      expect(ledgerAfterDocsRemoval.plugins.map((entry) => entry.name)).toEqual(["cognition"]);
      expect(ledgerAfterDocsRemoval.plugins[0]?.acceptedTreeSha256s).toEqual([
        ledgerAfterDocsRemoval.plugins[0]?.installedTreeSha256,
      ]);

      // 5. Modify an inner skill file (`skills/framing-design/SKILL.md`) while keeping `plugin.json` untouched:
      //    whole-tree SHA-256 mismatch MUST flip `cognition` to `cognition@antigravity-marketplace`!
      await writeFile(
        path.join(installedCognitionDir, "skills", "framing-design", "SKILL.md"),
        "---\nname: framing-design\ndescription: Locally modified skill.\n---\n# Custom\n"
      );
      const afterSkillEdit = await Effect.runPromise(session.inventory());
      expect(afterSkillEdit.plugins.map((plugin) => plugin.selector)).toEqual([
        "cognition@antigravity-marketplace",
        "search@antigravity-marketplace",
      ]);
    });
  });

  it("preserves ledger ownership across post-copy and pre-copy agy plugin install failures", async () => {
    const fixture = await makeFixture();
    const marketplaceV1 = await createSampleMarketplace(
      path.join(fixture.root, "marketplace-v1"),
      "rawr-hq",
      ["cognition"]
    );
    const session = await acquire(fixture);
    const geminiRoot = path.join(fixture.home, ".gemini");

    await Effect.runPromise(session.addMarketplace({ kind: "local", root: marketplaceV1 }));

    // Case 1 (`N1`): `agy plugin install` copies files into `config/plugins/cognition` then exits non-zero.
    await withEnvironment({ FAKE_AGY_FAIL_AFTER_COPY: "cognition" }, async () => {
      const exitAfterCopy = await Effect.runPromiseExit(
        session.installPlugin({ selector: "cognition@rawr-hq" })
      );
      expect(failure(exitAfterCopy)).toMatchObject({
        reason: "CommandFailed",
        commandPhase: "command-returned",
      });
    });

    // Because `recordPendingPluginInstall` wrote `stagedTreeSha256` BEFORE `agy plugin install`,
    // `inventory()` attributes `cognition@rawr-hq` instead of stranding in `PluginCollision`!
    const afterPostCopyCrash = await Effect.runPromise(session.inventory());
    expect(afterPostCopyCrash.plugins.map((plugin) => plugin.selector)).toEqual([
      "cognition@rawr-hq",
    ]);

    // Case 2 (Upgrade v1 -> v2 pre-copy failure): stage updated v2, then fail `agy plugin install` BEFORE copying!
    const marketplaceV2 = await createSampleMarketplace(
      path.join(fixture.root, "marketplace-v2"),
      "rawr-hq",
      ["cognition"]
    );
    await writeFile(
      path.join(marketplaceV2, "plugins", "agents", "cognition", ".claude-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: "cognition",
          version: "2.0.0",
          description: "Upgraded v2 cognition skills.",
          author: { name: "RAWR HQ" },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(marketplaceV2, "plugins", "agents", "cognition", ".codex-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: "cognition",
          version: "2.0.0",
          description: "Upgraded v2 cognition skills.",
          interface: { displayName: "COGNITION", category: "agent" },
        },
        null,
        2
      )}\n`
    );
    await Effect.runPromise(session.addMarketplace({ kind: "local", root: marketplaceV2 }));

    await withEnvironment({ FAKE_AGY_FAIL_BEFORE_COPY: "cognition" }, async () => {
      const exitBeforeCopy = await Effect.runPromiseExit(
        session.installPlugin({ selector: "cognition@rawr-hq" })
      );
      expect(failure(exitBeforeCopy)).toMatchObject({
        reason: "CommandFailed",
        commandPhase: "command-returned",
      });
    });

    // Live disk still holds v1 bytes, and `acceptedTreeSha256s` holds `[v1, v2]`, so ownership is preserved!
    const afterPreCopyFailure = await Effect.runPromise(session.inventory());
    expect(afterPreCopyFailure.plugins).toEqual([
      expect.objectContaining({
        selector: "cognition@rawr-hq",
        version: "1.2.3",
      }),
    ]);

    // Subsequent retry succeeds and settles `acceptedTreeSha256s` to `[v2]`.
    await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
    const afterV2Success = await Effect.runPromise(session.inventory());
    expect(afterV2Success.plugins).toEqual([
      expect.objectContaining({
        selector: "cognition@rawr-hq",
        version: "2.0.0",
      }),
    ]);
    const settledLedger = JSON.parse(
      await readFile(path.join(geminiRoot, "config", ".habitat-plugin-ledger.json"), "utf8")
    ) as { plugins: { acceptedTreeSha256s: string[] }[] };
    expect(settledLedger.plugins[0]?.acceptedTreeSha256s).toHaveLength(1);
  });

  it.if(HOST_AGY_BINARY !== null)(
    "converges end-to-end against real host agy in a disposable temp home with zero sidecars",
    async () => {
      const root = await realpath(await mkdtemp(path.join(tmpdir(), "rawr-native-provider-test-")));
      roots.push(root);
      const disposableHome = path.join(root, "antigravity");
      await mkdir(path.join(disposableHome, ".gemini"), { recursive: true });

      const marketplaceDir = await createSampleMarketplace(
        path.join(root, "marketplace"),
        "rawr-hq"
      );

      const session = await Effect.runPromise(
        makeNodeAntigravityNativeAgentProviderResource({
          command: HOST_AGY_BINARY!,
        }).acquire({ home: disposableHome })
      );

      const probed = await Effect.runPromise(session.probe());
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
      const rejected = await Effect.runPromiseExit(
        session.addMarketplace({ kind: "local", root: marketplaceDir })
      );
      expect(failure(rejected)).toMatchObject({
        operation: "marketplace-add",
        reason: "ProtocolFailed",
        commandPhase: "not-started",
        detail: expect.stringContaining("supporting file is missing: hooks/guard.ts"),
      });
      expect(await Effect.runPromise(session.inventory())).toMatchObject({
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
      const missingGuide = await Effect.runPromiseExit(
        session.addMarketplace({ kind: "local", root: marketplaceDir })
      );
      expect(failure(missingGuide)).toMatchObject({
        operation: "marketplace-add",
        reason: "ProtocolFailed",
        commandPhase: "not-started",
        detail: expect.stringContaining(`${skillPath}: ${guidePath} is absent`),
      });
      expect(await Effect.runPromise(session.inventory())).toMatchObject({
        marketplaces: [],
        plugins: [],
      });

      await writeFile(path.join(sourcePlugin, guidePath), guide);
      await Effect.runPromise(session.addMarketplace({ kind: "local", root: marketplaceDir }));
      await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.enablePlugin({ selector: "cognition@rawr-hq" }));

      const live = await Effect.runPromise(session.inventory());
      expect(live).toEqual({
        provider: "antigravity",
        marketplaces: [
          {
            identity: "rawr-hq",
            source: { kind: "local", root: marketplaceDir },
            installedRoot: path.join(
              disposableHome,
              ".gemini",
              "config",
              "marketplaces",
              "rawr-hq"
            ),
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
        execFileSync(HOST_AGY_BINARY!, ["plugin", "list", "--json"], {
          cwd: root,
          env: { ...process.env, HOME: disposableHome },
          encoding: "utf8",
        })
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

      const readBatch = await Effect.runPromise(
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

      await Effect.runPromise(session.removePlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.removeMarketplace({ identity: "rawr-hq" }));
      expect(await Effect.runPromise(session.inventory())).toEqual({
        provider: "antigravity",
        marketplaces: [],
        plugins: [],
        mcpServers: [],
        managedMcpServers: [],
      });
    }
  );

  it("ignores crash-leftover transient files in inventory and sweeps dead-PID/empty entries non-blockingly while preserving live-PID temp files, non-empty dirs, and symlinks", async () => {
    const fixture = await makeFixture();
    const marketplaceDir = await createSampleMarketplace(
      path.join(fixture.root, "src-sweep"),
      "rawr-hq",
      ["cognition"]
    );
    const deadPid = findUnusedDeadPid();
    const geminiRoot = path.join(fixture.home, ".gemini");
    const configDir = path.join(geminiRoot, "config");

    const staleStagingDir = path.join(configDir, "marketplaces", ".staging-crash123");
    const livePidStagingDir = path.join(
      configDir,
      "marketplaces",
      `.staging-rawr-hq-${process.pid}-${Date.now()}-abcdef12`
    );
    const deadPidPluginTemp = path.join(
      configDir,
      `.habitat-plugin-ledger.json.tmp-${deadPid}-1000-crash`
    );
    const livePidPluginTemp = path.join(
      configDir,
      `.habitat-plugin-ledger.json.tmp-${process.pid}-${Date.now()}-inflight`
    );
    const emptyPluginTempDir = path.join(configDir, ".habitat-plugin-ledger.json.tmp-emptydir");
    const nonEmptyPluginTempDir = path.join(configDir, ".habitat-plugin-ledger.json.tmp-nonempty");
    const deadPidMcpTemp = path.join(
      configDir,
      `.habitat-host-mcp-ledger.json.tmp-${deadPid}-1000-crash`
    );
    const livePidMcpTemp = path.join(
      configDir,
      `.habitat-host-mcp-ledger.json.tmp-${process.pid}-${Date.now()}-inflight`
    );
    const staleNonPidMcpTemp = path.join(configDir, ".habitat-host-mcp-ledger.json.tmp-stale");
    const freshNonPidMcpTemp = path.join(configDir, ".habitat-host-mcp-ledger.json.tmp-fresh");
    const staleEmptyMcpTempDir = path.join(configDir, ".habitat-host-mcp-ledger.json.tmp-legacy");
    const nonEmptyUnexpectedTempDir = path.join(
      configDir,
      ".habitat-host-mcp-ledger.json.tmp-nonempty"
    );
    const antigravityUntouched6CharDir = path.join(configDir, ".habitat-host-mcp-ledger-Ab12Cd");

    await mkdir(path.join(staleStagingDir, "plugins", "cognition"), { recursive: true });
    await mkdir(livePidStagingDir, { recursive: true });
    await writeFile(path.join(livePidStagingDir, "inflight.txt"), "inflight\n");
    await mkdir(emptyPluginTempDir, { recursive: true });
    await mkdir(nonEmptyPluginTempDir, { recursive: true });
    await writeFile(path.join(nonEmptyPluginTempDir, "keep.txt"), "plugin-nonempty\n");
    await mkdir(staleEmptyMcpTempDir, { recursive: true });
    await mkdir(nonEmptyUnexpectedTempDir, { recursive: true });
    await writeFile(path.join(nonEmptyUnexpectedTempDir, "keep.txt"), "unexpected-content\n");
    await mkdir(antigravityUntouched6CharDir, { recursive: true });
    await writeFile(
      path.join(staleStagingDir, "plugins", "cognition", "plugin.json"),
      '{"name":"cognition"}\n'
    );
    await writeFile(deadPidPluginTemp, '{"partial":true');
    await writeFile(livePidPluginTemp, '{"inflightPlugin":true');
    await writeFile(deadPidMcpTemp, '{"partialMcp":true');
    await writeFile(livePidMcpTemp, '{"inflightMcp":true');
    await writeFile(staleNonPidMcpTemp, '{"stale":true');
    const oldTime = new Date(Date.now() - 15 * 60_000);
    await utimes(staleNonPidMcpTemp, oldTime, oldTime);
    await writeFile(freshNonPidMcpTemp, '{"fresh":true');

    // Symlinked transient entries (both direct and nested inside dead `.staging-*`) MUST be skipped non-blockingly without following or deleting targets!
    const outsideTarget = path.join(fixture.root, "outside-protected");
    await mkdir(outsideTarget, { recursive: true });
    const protectedFile = path.join(outsideTarget, "keep.txt");
    await writeFile(protectedFile, "do-not-delete\n");
    const symlinkedMcpTemp = path.join(configDir, ".habitat-host-mcp-ledger.json.tmp-aliased");
    const symlinkedPluginTemp = path.join(configDir, ".habitat-plugin-ledger.json.tmp-aliased");
    const symlinkedStaging = path.join(configDir, "marketplaces", ".staging-aliased");
    const nestedSymlinkStagingDir = path.join(configDir, "marketplaces", ".staging-nested-link");
    await mkdir(path.join(nestedSymlinkStagingDir, "plugins", "cognition"), { recursive: true });
    await writeFile(
      path.join(nestedSymlinkStagingDir, "plugins", "cognition", "plugin.json"),
      '{"name":"cognition"}\n'
    );
    await symlink(outsideTarget, path.join(nestedSymlinkStagingDir, "nested-link"));
    await symlink(protectedFile, symlinkedMcpTemp);
    await symlink(protectedFile, symlinkedPluginTemp);
    await symlink(outsideTarget, symlinkedStaging);

    const isNonRoot = typeof process.getuid === "function" && process.getuid() !== 0;
    const pid1McpTemp = isNonRoot
      ? path.join(configDir, `.habitat-host-mcp-ledger.json.tmp-1-${Date.now()}-pid1`)
      : null;
    const pid1PluginTemp = isNonRoot
      ? path.join(configDir, `.habitat-plugin-ledger.json.tmp-1-${Date.now()}-pid1`)
      : null;
    const pid1StagingDir = isNonRoot
      ? path.join(configDir, "marketplaces", `.staging-rawr-hq-1-${Date.now()}-pid1`)
      : null;
    if (pid1McpTemp !== null && pid1PluginTemp !== null && pid1StagingDir !== null) {
      let pid1KillCode: unknown = null;
      try {
        process.kill(1, 0);
      } catch (cause) {
        pid1KillCode =
          typeof cause === "object" && cause !== null ? Reflect.get(cause, "code") : null;
      }
      expect(pid1KillCode).toBe("EPERM");
      await writeFile(pid1McpTemp, '{"pid1Mcp":true');
      await writeFile(pid1PluginTemp, '{"pid1Plugin":true');
      await mkdir(pid1StagingDir, { recursive: true });
      await writeFile(path.join(pid1StagingDir, "inflight.txt"), "pid1-inflight\n");
    }

    const session = await acquire(fixture);
    const beforeInventory = await Effect.runPromise(session.inventory());
    expect(beforeInventory).toEqual({
      provider: "antigravity",
      marketplaces: [],
      plugins: [],
      mcpServers: [],
      managedMcpServers: [],
    });
    expect(existsSync(staleStagingDir)).toBe(true);
    expect(existsSync(deadPidPluginTemp)).toBe(true);
    expect(existsSync(deadPidMcpTemp)).toBe(true);
    expect(existsSync(emptyPluginTempDir)).toBe(true);
    expect(existsSync(staleEmptyMcpTempDir)).toBe(true);

    // Mutations succeed while sweeping dead-PID / stale / empty entries and preserving live-PID, non-empty, 6-char, and symlinks!
    await Effect.runPromise(session.addMarketplace({ kind: "local", root: marketplaceDir }));
    await Effect.runPromise(
      session.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));

    expect(existsSync(staleStagingDir)).toBe(false);
    expect(existsSync(deadPidPluginTemp)).toBe(false);
    expect(existsSync(deadPidMcpTemp)).toBe(false);
    expect(existsSync(staleNonPidMcpTemp)).toBe(false);
    expect(existsSync(emptyPluginTempDir)).toBe(false);
    expect(existsSync(staleEmptyMcpTempDir)).toBe(false);

    // Dead `.staging-nested-link` has its regular files/empty subdirs cleaned, skips `nested-link` (leaving it and external target intact), and succeeds!
    expect(existsSync(path.join(nestedSymlinkStagingDir, "plugins"))).toBe(false);
    expect((await lstat(path.join(nestedSymlinkStagingDir, "nested-link"))).isSymbolicLink()).toBe(
      true
    );

    // Live-PID in-flight files/dirs (including EPERM PID 1), fresh non-PID temp, non-empty `.tmp-*` dirs, 6-char dir on Antigravity, and symlinks + targets all survive!
    expect(existsSync(livePidPluginTemp)).toBe(true);
    expect(existsSync(livePidMcpTemp)).toBe(true);
    expect(existsSync(freshNonPidMcpTemp)).toBe(true);
    expect(existsSync(path.join(livePidStagingDir, "inflight.txt"))).toBe(true);
    if (pid1McpTemp !== null && pid1PluginTemp !== null && pid1StagingDir !== null) {
      expect(existsSync(pid1McpTemp)).toBe(true);
      expect(existsSync(pid1PluginTemp)).toBe(true);
      expect(existsSync(path.join(pid1StagingDir, "inflight.txt"))).toBe(true);
    }
    expect(existsSync(path.join(nonEmptyPluginTempDir, "keep.txt"))).toBe(true);
    expect(existsSync(path.join(nonEmptyUnexpectedTempDir, "keep.txt"))).toBe(true);
    expect(existsSync(antigravityUntouched6CharDir)).toBe(true);
    expect((await lstat(symlinkedMcpTemp)).isSymbolicLink()).toBe(true);
    expect((await lstat(symlinkedPluginTemp)).isSymbolicLink()).toBe(true);
    expect((await lstat(symlinkedStaging)).isSymbolicLink()).toBe(true);
    expect(await readFile(protectedFile, "utf8")).toBe("do-not-delete\n");
  });

  it("enforces R2 write-ahead ledger rollback, offline mcp_config.json normalization, 0-byte retry, and symlink guards", {
    timeout: 20_000,
  }, async () => {
    // 1. `not-started` failure (missing executable) rolls back write-ahead ledger inside `<geminiRoot>/config/`.
    const notStartedFixture = await makeFixture();
    const notStartedSession = await acquire(notStartedFixture);
    const notStartedGemini = path.join(notStartedFixture.home, ".gemini");
    await rm(notStartedFixture.command);
    const notStartedExit = await Effect.runPromiseExit(
      notStartedSession.addMcpServer({
        name: "agent-bus",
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
        await readFile(
          path.join(notStartedGemini, "config", ".habitat-host-mcp-ledger.json"),
          "utf8"
        )
      )
    ).toEqual({ schemaVersion: 1, servers: [] });
    expect(
      (await readdir(path.join(notStartedGemini, "config"))).filter((entry) =>
        entry.includes(".tmp-")
      )
    ).toEqual([]);
    expect(await readdir(notStartedFixture.home)).toEqual([".gemini"]);

    // 2. `started` / timeout failure where `mcp_config.json` was NOT written rolls back write-ahead ledger.
    const timeoutFixture = await makeFixture();
    const timeoutGemini = path.join(timeoutFixture.home, ".gemini");
    const timedOutExit = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* makeAntigravityEffectPlatformNodeProvider({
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
          timeoutGemini,
          "mcp add --type http hang-bus http://127.0.0.1:8096/mcp"
        );
        yield* TestClock.adjust("3 minutes");
        return yield* Fiber.await(fiber);
      }).pipe(Effect.provide(Layer.provideMerge(NodeServices.layer, TestClock.layer())))
    );
    expect(failure(timedOutExit)).toMatchObject({
      operation: "mcp-add",
      reason: "CommandTimedOut",
      commandPhase: "started",
    });
    expect(
      JSON.parse(
        await readFile(path.join(timeoutGemini, "config", ".habitat-host-mcp-ledger.json"), "utf8")
      )
    ).toEqual({ schemaVersion: 1, servers: [] });
    expect(
      (await readdir(path.join(timeoutGemini, "config"))).filter((entry) => entry.includes(".tmp-"))
    ).toEqual([]);

    // 3. Command writes desired config and THEN exits non-zero -> ledger MUST preserve ownership!
    const matrixFixture = await makeFixture();
    const matrixSession = await acquire(matrixFixture);
    const matrixGemini = path.join(matrixFixture.home, ".gemini");
    const mcpConfigPath = path.join(matrixGemini, "config", "mcp_config.json");
    const mcpLedgerPath = path.join(matrixGemini, "config", ".habitat-host-mcp-ledger.json");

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

    // Post-removal non-zero exit where live server WAS removed still prunes ledger and succeeds!
    await withEnvironment({ FAKE_AGY_REMOVE_THEN_FAIL: "wrote-then-failed-bus" }, async () => {
      const removedDespiteExit = await Effect.runPromise(
        matrixSession.removeMcpServer({ name: "wrote-then-failed-bus" })
      );
      expect(removedDespiteExit).toMatchObject({
        provider: "antigravity",
        operation: "mcp-remove",
        commandPhase: "command-returned",
      });
    });
    expect((await Effect.runPromise(matrixSession.inventory())).managedMcpServers).toEqual([]);

    // 4. Live `mcp_config.json` re-read fails after `mcp-add` fails -> ledger MUST keep write-ahead entry!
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
    expect(JSON.parse(await readFile(mcpLedgerPath, "utf8"))).toEqual({
      schemaVersion: 1,
      servers: [
        {
          name: "corrupt-on-fail-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    });
    await writeFile(mcpConfigPath, '{"mcpServers":{}}\n');
    await Effect.runPromise(matrixSession.removeMcpServer({ name: "corrupt-on-fail-bus" }));

    // 5. Restoring non-empty previous ledger + B3 port upgrade (:8095 -> :8096)!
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

    await Effect.runPromise(matrixSession.removeMcpServer({ name: "agent-bus" }));
    await Effect.runPromise(
      matrixSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(
      (await readdir(path.join(matrixGemini, "config"))).filter((entry) => entry.includes(".tmp-"))
    ).toEqual([]);

    // 6. T3 + T4: Closed key allowlist (`serverUrl`, `url`, `disabled`, `type`) and `disabled`-only enablement:
    await writeFile(
      mcpConfigPath,
      `${JSON.stringify(
        {
          mcpServers: {
            "other-bus": { disabled: false, serverUrl: "http://127.0.0.1:8099/mcp" },
            "stdio-bus": { command: "npx", args: ["-y", "srv"] },
            "header-bus": {
              serverUrl: "http://127.0.0.1:8096/mcp",
              headers: { Authorization: "Bearer secret" },
            },
            "empty-header-bus": {
              serverUrl: "http://127.0.0.1:8096/mcp",
              headers: {},
            },
            "sse-bus": { type: "sse", url: "http://127.0.0.1:8096/mcp" },
            "bad-disabled-bus": { disabled: "yes", serverUrl: "http://127.0.0.1:8096/mcp" },
            "mismatch-url-bus": {
              serverUrl: "http://127.0.0.1:8096/mcp",
              url: "http://127.0.0.1:8097/mcp",
            },
            "explicit-http-type-bus": {
              type: "http",
              serverUrl: "http://127.0.0.1:8096/mcp",
              disabled: false,
            },
            "equal-dual-url-bus": {
              serverUrl: "http://127.0.0.1:8096/mcp",
              url: "http://127.0.0.1:8096/mcp",
              disabled: false,
            },
            "url-only-bus": { disabled: true, url: "http://127.0.0.1:8098/mcp" },
          },
        },
        null,
        2
      )}\n`
    );
    const normalizedInv = await Effect.runPromise(matrixSession.inventory());
    expect(normalizedInv.mcpServers).toEqual([
      { name: "bad-disabled-bus", transport: "other", url: null, enabled: null },
      { name: "empty-header-bus", transport: "other", url: null, enabled: true },
      {
        name: "equal-dual-url-bus",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: true,
      },
      {
        name: "explicit-http-type-bus",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: true,
      },
      { name: "header-bus", transport: "other", url: null, enabled: true },
      { name: "mismatch-url-bus", transport: "other", url: null, enabled: true },
      { name: "other-bus", transport: "http", url: "http://127.0.0.1:8099/mcp", enabled: true },
      { name: "sse-bus", transport: "other", url: null, enabled: true },
      { name: "stdio-bus", transport: "other", url: null, enabled: true },
      { name: "url-only-bus", transport: "http", url: "http://127.0.0.1:8098/mcp", enabled: false },
    ]);

    for (const collidingName of [
      "header-bus",
      "empty-header-bus",
      "stdio-bus",
      "mismatch-url-bus",
    ] as const) {
      const refusedCustom = await Effect.runPromiseExit(
        matrixSession.addMcpServer({
          name: collidingName,
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(failure(refusedCustom)).toMatchObject({
        operation: "mcp-add",
        reason: "InvalidInput",
        commandPhase: "not-started",
        detail: `Refusing to overwrite unmanaged MCP server ${collidingName}`,
      });
    }

    // T4: User customizes a ledger-managed entry (`agent-bus`, recorded at `http://127.0.0.1:8096/mcp`)
    // with extra keys (`disabledTools`, `timeoutSeconds`, `oauth`, `authProviderType`, `enabled`):
    // each MUST normalize as `transport: "other"` and be refused by BOTH `addMcpServer` and `removeMcpServer`!
    for (const customization of [
      { disabledTools: ["foo"] },
      { timeoutSeconds: 30 },
      { oauth: {} },
      { authProviderType: "google" },
      { enabled: false },
    ] as const) {
      await writeFile(
        mcpConfigPath,
        `${JSON.stringify(
          {
            mcpServers: {
              "agent-bus": {
                disabled: false,
                serverUrl: "http://127.0.0.1:8096/mcp",
                ...customization,
              },
            },
          },
          null,
          2
        )}\n`
      );
      const customizedInv = await Effect.runPromise(matrixSession.inventory());
      expect(customizedInv.mcpServers).toEqual([
        { name: "agent-bus", transport: "other", url: null, enabled: true },
      ]);
      const refusedOverwrite = await Effect.runPromiseExit(
        matrixSession.addMcpServer({
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(failure(refusedOverwrite)).toMatchObject({
        operation: "mcp-add",
        reason: "InvalidInput",
        commandPhase: "not-started",
        detail: "Refusing to overwrite unmanaged MCP server agent-bus",
      });
      const refusedRemove = await Effect.runPromiseExit(
        matrixSession.removeMcpServer({ name: "agent-bus" })
      );
      expect(failure(refusedRemove)).toMatchObject({
        operation: "mcp-remove",
        reason: "InvalidInput",
        commandPhase: "not-started",
        detail: "Refusing to remove unmanaged MCP server agent-bus",
      });
    }

    // 7a. T2: Persistently 0-byte `""` and whitespace-only `"  \n\t "` `mcp_config.json` are treated as absent (`[]`),
    // allowing `inventory()` and `addMcpServer` to succeed without `InvalidJson`!
    for (const blankText of ["", "  \n\t "] as const) {
      await writeFile(mcpConfigPath, blankText);
      const blankObserved = await Effect.runPromise(
        matrixSession.inventory({ observeMcpServers: true })
      );
      expect(blankObserved.mcpServers).toEqual([]);
      await Effect.runPromise(
        matrixSession.addMcpServer({
          name: "agent-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(
        (await Effect.runPromise(matrixSession.inventory())).mcpServers.find(
          (entry) => entry.name === "agent-bus"
        )
      ).toEqual({
        name: "agent-bus",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: true,
      });
      expect(
        (await readdir(path.join(matrixGemini, "config"))).filter((entry) =>
          entry.includes(".tmp-")
        )
      ).toEqual([]);
    }

    // 7b. 0-byte `mcp_config.json` caught mid-truncation sleeps 25ms and re-reads before treating servers as absent!
    await writeFile(mcpConfigPath, "");
    const midWriteTimer = setTimeout(() => {
      void writeFile(
        mcpConfigPath,
        `${JSON.stringify({
          mcpServers: {
            "agent-bus": { disabled: false, serverUrl: "http://127.0.0.1:9000/mcp" },
          },
        })}\n`
      );
    }, 10);
    try {
      const guardedDuringMidWrite = await Effect.runPromiseExit(
        matrixSession.removeMcpServer({ name: "agent-bus" })
      );
      expect(failure(guardedDuringMidWrite)).toMatchObject({
        operation: "mcp-remove",
        reason: "InvalidInput",
        commandPhase: "not-started",
      });
    } finally {
      clearTimeout(midWriteTimer);
    }

    // 8. `observeMcpServers: false` with non-matching `relevantOwnerPluginIds` skips reading broken `mcp_config.json`!
    await writeFile(mcpConfigPath, "{broken-json\n");
    const skippedBrokenMcp = await Effect.runPromise(
      matrixSession.inventory({ observeMcpServers: false, relevantOwnerPluginIds: ["docs"] })
    );
    expect(skippedBrokenMcp.mcpServers).toEqual([]);
    expect(skippedBrokenMcp.managedMcpServers).toHaveLength(2);
    await writeFile(mcpConfigPath, '{"mcpServers":{}}\n');

    // 9. Symlinked `mcp_config.json` and symlinked `.habitat-host-mcp-ledger.json` fail closed with `Aliased`!
    const outsideJson = path.join(matrixFixture.root, "outside-mcp.json");
    await writeFile(outsideJson, '{"mcpServers":{}}\n');
    await rm(mcpConfigPath);
    await symlink(outsideJson, mcpConfigPath);
    const aliasedMcpConfig = await Effect.runPromiseExit(
      matrixSession.inventory({ observeMcpServers: true })
    );
    expect(failure(aliasedMcpConfig)).toMatchObject({
      operation: "inventory",
      reason: "Aliased",
      commandPhase: "not-started",
    });
    await rm(mcpConfigPath);
    await writeFile(mcpConfigPath, '{"mcpServers":{}}\n');

    const savedLedger = await readFile(mcpLedgerPath, "utf8");
    await rm(mcpLedgerPath);
    await symlink(outsideJson, mcpLedgerPath);
    const aliasedMcpLedger = await Effect.runPromiseExit(matrixSession.inventory());
    expect(failure(aliasedMcpLedger)).toMatchObject({
      operation: "inventory",
      reason: "Aliased",
      commandPhase: "not-started",
    });
    await rm(mcpLedgerPath);
    await writeFile(mcpLedgerPath, savedLedger);

    // 10. Rollback write failure (`readonly-fail-bus`) surfaces `"ledger rollback also failed:"`!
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
      await chmod(path.join(matrixGemini, "config"), 0o755);
    }
  });

  it.if(HOST_AGY_BINARY !== null)(
    "converges host-scoped HTTP MCP servers end-to-end against real host agy across both disposable and .gemini home layouts",
    { timeout: 25_000 },
    async () => {
      const root = await realpath(await mkdtemp(path.join(tmpdir(), "rawr-native-provider-test-")));
      roots.push(root);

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
        const session = await Effect.runPromise(
          makeNodeAntigravityNativeAgentProviderResource({
            command: HOST_AGY_BINARY!,
          }).acquire({ home: layout.targetHome, disposableRoot: root })
        );

        // 1. Add `agent-bus` (`:8095`) -> writes `<geminiRoot>/config/mcp_config.json` & `.habitat-host-mcp-ledger.json` with zero files outside `.gemini`!
        await Effect.runPromise(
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

        const addedInv = await Effect.runPromise(session.inventory());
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
        execFileSync(HOST_AGY_BINARY!, ["mcp", "disable", "agent-bus"], {
          cwd: layout.geminiRoot,
          env: { ...process.env, HOME: layout.processHome },
        });
        const disabledInv = await Effect.runPromise(session.inventory());
        expect(disabledInv.mcpServers).toEqual([
          {
            name: "agent-bus",
            transport: "http",
            url: "http://127.0.0.1:8095/mcp",
            enabled: false,
          },
        ]);
        await Effect.runPromise(session.removeMcpServer({ name: "agent-bus" }));
        await Effect.runPromise(
          session.addMcpServer({
            name: "agent-bus",
            url: "http://127.0.0.1:8095/mcp",
            ownerPluginId: "agent-bus",
          })
        );

        // 3. B3 port-change replacement (`:8095 -> :8096`)
        await Effect.runPromise(session.removeMcpServer({ name: "agent-bus" }));
        await Effect.runPromise(
          session.addMcpServer({
            name: "agent-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
        );
        expect((await Effect.runPromise(session.inventory())).mcpServers).toEqual([
          {
            name: "agent-bus",
            transport: "http",
            url: "http://127.0.0.1:8096/mcp",
            enabled: true,
          },
        ]);

        // 4. Unmanaged `agy mcp add` upsert-hazard refusal: operator adds `foreign-bus` directly via `agy mcp add`
        execFileSync(
          HOST_AGY_BINARY!,
          ["mcp", "add", "--type", "http", "foreign-bus", "http://127.0.0.1:9000/mcp"],
          {
            cwd: layout.geminiRoot,
            env: { ...process.env, HOME: layout.processHome },
          }
        );
        const refusedUpsert = await Effect.runPromiseExit(
          session.addMcpServer({
            name: "foreign-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
        );
        expect(failure(refusedUpsert)).toMatchObject({
          provider: "antigravity",
          operation: "mcp-add",
          reason: "InvalidInput",
          commandPhase: "not-started",
          detail: "Refusing to overwrite unmanaged MCP server foreign-bus",
        });
        const preservedForeign = (await Effect.runPromise(session.inventory())).mcpServers.find(
          (entry) => entry.name === "foreign-bus"
        );
        expect(preservedForeign).toEqual({
          name: "foreign-bus",
          transport: "http",
          url: "http://127.0.0.1:9000/mcp",
          enabled: true,
        });

        // 5. Operator removes `agent-bus` via real `agy mcp remove`; `removeMcpServer` prunes orphan ledger cleanly!
        execFileSync(HOST_AGY_BINARY!, ["mcp", "remove", "agent-bus"], {
          cwd: layout.geminiRoot,
          env: { ...process.env, HOME: layout.processHome },
        });
        await Effect.runPromise(session.removeMcpServer({ name: "agent-bus" }));
        const finalInv = await Effect.runPromise(session.inventory({ observeMcpServers: true }));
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
            (await Effect.runPromise(session.inventory({ observeMcpServers: true }))).mcpServers
          ).toEqual([]);
          await Effect.runPromise(
            session.addMcpServer({
              name: "agent-bus",
              url: "http://127.0.0.1:8096/mcp",
              ownerPluginId: "agent-bus",
            })
          );
          const afterBlankAdd = await Effect.runPromise(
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
          await Effect.runPromise(session.removeMcpServer({ name: "agent-bus" }));
          expect(
            (await readdir(path.join(layout.geminiRoot, "config"))).filter((entry) =>
              entry.includes(".tmp-")
            )
          ).toEqual([]);
        }
        expect(await readdir(layout.processHome)).toEqual([".gemini"]);
      }
    }
  );

  it("preserves pre-existing files when exclusive wx temp write fails with AlreadyExists across host MCP and plugin ledgers", async () => {
    const fixture = await makeFixture();
    const marketplaceDir = await createSampleMarketplace(
      path.join(fixture.root, "marketplace-wx"),
      "rawr-hq",
      ["cognition"]
    );
    const baselineSession = await acquire(fixture);
    await Effect.runPromise(
      baselineSession.addMarketplace({ kind: "local", root: marketplaceDir })
    );

    const removeCalls: string[] = [];
    let simulateMode: "already-exists" | "eexist-cause" | "partial-write" = "already-exists";

    const wrappedFsLayer = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const baseFs = yield* FileSystem.FileSystem;
        return {
          ...baseFs,
          writeFileString: (
            filePath: string,
            data: string,
            options?: { readonly flag?: FileSystem.OpenFlag; readonly mode?: number }
          ) =>
            Effect.suspend(() => {
              if (!filePath.includes(".habitat-host-mcp-ledger.json.tmp-")) {
                return baseFs.writeFileString(filePath, data, options);
              }
              if (simulateMode === "already-exists") {
                return Effect.fail(
                  PlatformError.systemError({
                    _tag: "AlreadyExists",
                    module: "FileSystem",
                    method: "writeFileString",
                    description: "File already exists",
                    pathOrDescriptor: filePath,
                  })
                );
              }
              if (simulateMode === "eexist-cause") {
                return Effect.fail(
                  PlatformError.systemError({
                    _tag: "Unknown",
                    module: "FileSystem",
                    method: "writeFileString",
                    description: "EEXIST",
                    pathOrDescriptor: filePath,
                    cause: Object.assign(new Error("EEXIST"), { code: "EEXIST" }),
                  })
                );
              }
              return baseFs.writeFileString(filePath, "partial", options).pipe(
                Effect.andThen(
                  Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "writeFileString",
                      description: "ENOSPC mid-write",
                      pathOrDescriptor: filePath,
                    })
                  )
                )
              );
            }),
          writeFile: (
            filePath: string,
            data: Uint8Array,
            options?: { readonly flag?: FileSystem.OpenFlag; readonly mode?: number }
          ) =>
            Effect.suspend(() => {
              if (!filePath.includes(".habitat-plugin-ledger.json.tmp-")) {
                return baseFs.writeFile(filePath, data, options);
              }
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "AlreadyExists",
                  module: "FileSystem",
                  method: "writeFile",
                  description: "File already exists",
                  pathOrDescriptor: filePath,
                })
              );
            }),
          remove: (
            filePath: string,
            options?: { readonly recursive?: boolean; readonly force?: boolean }
          ) =>
            Effect.suspend(() => {
              if (filePath.includes(".tmp-")) removeCalls.push(filePath);
              return baseFs.remove(filePath, options);
            }),
        };
      })
    ).pipe(Layer.provide(NodeServices.layer));

    const wrappedSession = await Effect.runPromise(
      makeAntigravityEffectPlatformNodeProvider({ command: fixture.command })
        .acquire({ home: fixture.home })
        .pipe(Effect.provide(Layer.merge(NodeServices.layer, wrappedFsLayer)))
    );

    // 1. `_tag: "AlreadyExists"` on `.habitat-host-mcp-ledger.json.tmp-*` NEVER calls `fs.remove`!
    const mcpAlreadyExists = await Effect.runPromiseExit(
      wrappedSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(Exit.isFailure(mcpAlreadyExists)).toBe(true);
    expect(removeCalls).toEqual([]);

    // 2. Underlying `cause.code === "EEXIST"` ALSO never calls `fs.remove`!
    simulateMode = "eexist-cause";
    const mcpEexist = await Effect.runPromiseExit(
      wrappedSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(Exit.isFailure(mcpEexist)).toBe(true);
    expect(removeCalls).toEqual([]);

    // 3. `_tag: "AlreadyExists"` on `.habitat-plugin-ledger.json.tmp-*` NEVER calls `fs.remove`!
    const pluginAlreadyExists = await Effect.runPromiseExit(
      wrappedSession.installPlugin({ selector: "cognition@rawr-hq" })
    );
    expect(Exit.isFailure(pluginAlreadyExists)).toBe(true);
    expect(removeCalls).toEqual([]);

    // 4. Non-`AlreadyExists` mid-write failure DOES call `fs.remove` to clean up our partial file!
    simulateMode = "partial-write";
    const partialWriteExit = await Effect.runPromiseExit(
      wrappedSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(Exit.isFailure(partialWriteExit)).toBe(true);
    expect(removeCalls).toHaveLength(1);
    expect(existsSync(removeCalls[0]!)).toBe(false);
  });

  it("fails closed as Aliased on a live .habitat-plugin-ledger.json symlink while treating a dangling symlink as absent and atomically replacing it without following it", async () => {
    const fixture = await makeFixture();
    const marketplaceDir = await createSampleMarketplace(
      path.join(fixture.root, "marketplace-dangling"),
      "rawr-hq",
      ["cognition"]
    );
    const session = await acquire(fixture);
    await Effect.runPromise(session.addMarketplace({ kind: "local", root: marketplaceDir }));

    const configDir = path.join(fixture.home, ".gemini", "config");
    const pluginLedgerPath = path.join(configDir, ".habitat-plugin-ledger.json");
    const liveOutsideFile = path.join(fixture.root, "live-outside-plugin-ledger.json");
    await writeFile(liveOutsideFile, "[]\n");

    // 1. Live symlink at `.habitat-plugin-ledger.json` fails closed as `Aliased` on both read and write!
    await symlink(liveOutsideFile, pluginLedgerPath);
    const liveReadExit = await Effect.runPromiseExit(session.inventory());
    expect(failure(liveReadExit)).toMatchObject({
      operation: "inventory",
      reason: "Aliased",
      commandPhase: "command-returned",
    });
    const liveInstallExit = await Effect.runPromiseExit(
      session.installPlugin({ selector: "cognition@rawr-hq" })
    );
    expect(failure(liveInstallExit)).toMatchObject({
      operation: "plugin-install",
      reason: "Aliased",
      commandPhase: "not-started",
    });
    expect(await readFile(liveOutsideFile, "utf8")).toBe("[]\n");
    await rm(pluginLedgerPath);

    // 2. Dangling symlink at `.habitat-plugin-ledger.json` is treated as absent and replaced by a regular file via atomic rename without following!
    const danglingTarget = path.join(fixture.root, "nonexistent-dangling-plugin-ledger.json");
    await symlink(danglingTarget, pluginLedgerPath);
    expect((await lstat(pluginLedgerPath)).isSymbolicLink()).toBe(true);
    expect(existsSync(danglingTarget)).toBe(false);

    const beforeInstallInv = await Effect.runPromise(session.inventory());
    expect(beforeInstallInv.plugins).toEqual([]);

    await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
    expect(existsSync(danglingTarget)).toBe(false);
    const ledgerStat = await lstat(pluginLedgerPath);
    expect(ledgerStat.isSymbolicLink()).toBe(false);
    expect(ledgerStat.isFile()).toBe(true);

    const afterInstallInv = await Effect.runPromise(session.inventory());
    expect(afterInstallInv.plugins).toMatchObject([
      {
        name: "cognition",
        selector: "cognition@rawr-hq",
        marketplaceIdentity: "rawr-hq",
        installed: true,
        enabled: true,
      },
    ]);
  });

  it("tolerates concurrent ENOENT (NotFound) between readDirectory/lstat and remove when sweeping dead-PID temp files", async () => {
    const fixture = await makeFixture();
    const marketplaceDir = await createSampleMarketplace(
      path.join(fixture.root, "marketplace-enoent"),
      "rawr-hq",
      ["cognition"]
    );
    const baselineSession = await acquire(fixture);
    await Effect.runPromise(
      baselineSession.addMarketplace({ kind: "local", root: marketplaceDir })
    );

    const deadPid = findUnusedDeadPid();
    const configDir = path.join(fixture.home, ".gemini", "config");
    const vanishedRemoveCalls: string[] = [];

    const wrappedFsLayer = Layer.effect(
      FileSystem.FileSystem,
      Effect.gen(function* () {
        const baseFs = yield* FileSystem.FileSystem;
        return {
          ...baseFs,
          remove: (
            filePath: string,
            options?: { readonly recursive?: boolean; readonly force?: boolean }
          ) =>
            Effect.suspend(() => {
              if (!filePath.includes("-vanish")) {
                return baseFs.remove(filePath, options);
              }
              vanishedRemoveCalls.push(filePath);
              return baseFs.remove(filePath, options).pipe(
                Effect.andThen(
                  Effect.fail(
                    PlatformError.systemError({
                      _tag: "NotFound",
                      module: "FileSystem",
                      method: "remove",
                      description: "ENOENT: concurrently unlinked",
                      pathOrDescriptor: filePath,
                    })
                  )
                )
              );
            }),
        };
      })
    ).pipe(Layer.provide(NodeServices.layer));

    const wrappedSession = await Effect.runPromise(
      makeAntigravityEffectPlatformNodeProvider({ command: fixture.command })
        .acquire({ home: fixture.home })
        .pipe(Effect.provide(Layer.merge(NodeServices.layer, wrappedFsLayer)))
    );

    await writeFile(
      path.join(configDir, `.habitat-host-mcp-ledger.json.tmp-${deadPid}-1000-vanish1`),
      '{"vanish":1'
    );
    await Effect.runPromise(
      wrappedSession.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );

    await writeFile(
      path.join(configDir, `.habitat-host-mcp-ledger.json.tmp-${deadPid}-1000-vanish2`),
      '{"vanish":2'
    );
    await Effect.runPromise(wrappedSession.removeMcpServer({ name: "agent-bus" }));

    await writeFile(
      path.join(configDir, `.habitat-plugin-ledger.json.tmp-${deadPid}-1000-vanish3`),
      '{"vanish":3'
    );
    await mkdir(path.join(configDir, "marketplaces", ".staging-vanish"), { recursive: true });
    await writeFile(
      path.join(configDir, "marketplaces", ".staging-vanish", "entry-vanish4.json"),
      '{"vanish":4}\n'
    );
    await Effect.runPromise(wrappedSession.installPlugin({ selector: "cognition@rawr-hq" }));

    expect(vanishedRemoveCalls).toHaveLength(4);
  });
});

async function createSampleMarketplace(
  root: string,
  identity: string,
  pluginNames: readonly string[] = ["cognition"]
): Promise<string> {
  await mkdir(path.join(root, ".claude-plugin"), { recursive: true });
  await mkdir(path.join(root, ".agents", "plugins"), { recursive: true });

  await writeFile(
    path.join(root, ".claude-plugin", "marketplace.json"),
    `${JSON.stringify(
      {
        $schema: "https://anthropic.com/claude-code/marketplace.schema.json",
        name: identity,
        owner: { name: "RAWR HQ" },
        plugins: pluginNames.map((pluginName) => ({
          name: pluginName,
          source: `./plugins/agents/${pluginName}`,
          description: `Structured ${pluginName} skills.`,
        })),
      },
      null,
      2
    )}\n`
  );
  await writeFile(
    path.join(root, ".agents", "plugins", "marketplace.json"),
    `${JSON.stringify(
      {
        name: identity,
        plugins: pluginNames.map((pluginName) => ({
          name: pluginName,
          source: { source: "local", path: `./plugins/agents/${pluginName}` },
          policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
          category: "agent",
        })),
      },
      null,
      2
    )}\n`
  );

  for (const pluginName of pluginNames) {
    const pluginDir = path.join(root, "plugins", "agents", pluginName);
    await mkdir(path.join(pluginDir, ".claude-plugin"), { recursive: true });
    await mkdir(path.join(pluginDir, ".codex-plugin"), { recursive: true });
    await mkdir(path.join(pluginDir, "skills", "framing-design"), { recursive: true });
    await mkdir(path.join(pluginDir, "agents"), { recursive: true });
    await mkdir(path.join(pluginDir, "scripts"), { recursive: true });
    await mkdir(path.join(pluginDir, "hooks"), { recursive: true });
    await mkdir(path.join(pluginDir, "workflows"), { recursive: true });

    await writeFile(
      path.join(pluginDir, ".claude-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: pluginName,
          version: "1.2.3",
          description: `Structured ${pluginName} skills.`,
          author: { name: "RAWR HQ" },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(pluginDir, ".codex-plugin", "plugin.json"),
      `${JSON.stringify(
        {
          name: pluginName,
          version: "1.2.3",
          description: `Structured ${pluginName} skills.`,
          interface: { displayName: pluginName.toUpperCase(), category: "agent" },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(pluginDir, ".mcp.json"),
      `${JSON.stringify(
        {
          mcpServers: {
            "agent-bus": { url: "http://127.0.0.1:8096/mcp" },
            linear: { type: "http", url: "https://mcp.linear.app/mcp" },
          },
        },
        null,
        2
      )}\n`
    );
    await writeFile(
      path.join(pluginDir, "skills", "framing-design", "SKILL.md"),
      "---\nname: framing-design\ndescription: Construct frames.\n---\n# Framing\n"
    );
    await writeFile(
      path.join(pluginDir, "agents", "reviewer.md"),
      "---\nname: reviewer\ndescription: Review work.\nmodel: opus\ntools: Bash, Read\n---\n# Reviewer\n"
    );
    const scriptPath = path.join(pluginDir, "scripts", "helper.sh");
    await writeFile(scriptPath, "#!/bin/sh\necho helper\n", { mode: 0o755 });
    await chmod(scriptPath, 0o755);
    await writeFile(
      path.join(pluginDir, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: "^Bash$",
              hooks: [{ type: "command", command: 'bun "${CLAUDE_PLUGIN_ROOT}/hooks/guard.ts"' }],
            },
          ],
        },
      })
    );
    await writeFile(path.join(pluginDir, "hooks", "guard.ts"), 'import "./logic";\n');
    await writeFile(path.join(pluginDir, "hooks", "logic.ts"), "export {};\n");
    await writeFile(path.join(pluginDir, "hooks", "logic.test.ts"), 'import "./logic";\n');
    await writeFile(path.join(pluginDir, "hooks", "README.md"), "# Disabled guard\n");
    await writeFile(
      path.join(pluginDir, "workflows", "legacy.md"),
      "# Legacy\n\nSee ./references/guide.md and ../skills/framing-design/SKILL.md.\n"
    );
    await mkdir(path.join(pluginDir, "workflows", "references"));
    await writeFile(path.join(pluginDir, "workflows", "references", "guide.md"), "# Guide\n");
    await writeFile(path.join(pluginDir, "LICENSE.txt"), "License notice\r\n");
    await writeFile(path.join(pluginDir, "AGENTS.md"), "# Contributor\n");
    await writeFile(path.join(pluginDir, "package.json"), `{"name":"${pluginName}"}\n`);
  }
  return root;
}

async function readSampleSourceEntries(pluginRoot: string) {
  const entries: { path: string; mode: 0o644 | 0o755; bytes: Uint8Array }[] = [];
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const name of (await readdir(dir)).sort()) {
      const full = path.join(dir, name);
      const rel = prefix === "" ? name : `${prefix}/${name}`;
      const st = await lstat(full);
      if (st.isDirectory()) {
        await walk(full, rel);
      } else {
        entries.push({
          path: rel,
          mode: (st.mode & 0o111) !== 0 ? 0o755 : 0o644,
          bytes: new Uint8Array(await readFile(full)),
        });
      }
    }
  };
  await walk(pluginRoot, "");
  return entries;
}

async function makeFixture(
  commandName = "fake-agy"
): Promise<Readonly<{ root: string; command: string; home: string }>> {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "rawr-native-provider-test-")));
  roots.push(root);
  const home = path.join(root, "home");
  const command = path.join(root, commandName);
  await mkdir(home);
  await writeFile(command, fakeAgyScript(), { mode: 0o755 });
  await chmod(command, 0o755);
  return Object.freeze({ root, command, home });
}

async function acquire(fixture: Readonly<{ command: string; home: string }>) {
  return Effect.runPromise(
    makeNodeAntigravityNativeAgentProviderResource({
      command: fixture.command,
    }).acquire({ home: fixture.home })
  );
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

async function lines(file: string): Promise<readonly string[]> {
  const text = await readFile(file, "utf8");
  return text.trim() === "" ? [] : text.trim().split("\n");
}

async function commandLines(geminiRoot: string): Promise<readonly string[]> {
  return lines(path.join(geminiRoot, "commands.log"));
}

function findUnusedDeadPid(): number {
  for (let candidate = 999_999_999; candidate > 1_000_000; candidate -= 1) {
    try {
      process.kill(candidate, 0);
    } catch (cause) {
      if (typeof cause === "object" && cause !== null && Reflect.get(cause, "code") === "ESRCH") {
        return candidate;
      }
    }
  }
  throw new Error("Could not find an unused PID");
}

function failure<A>(
  exit: Exit.Exit<A, NativeAgentProviderFailure>
): NativeAgentProviderFailure | undefined {
  if (!Exit.isFailure(exit)) return undefined;
  const failed = exit.cause.reasons.find(Cause.isFailReason);
  const value = failed?.error;
  return typeof value === "object" && value !== null ? value : undefined;
}

function waitForCommandStart(geminiRoot: string, command: string): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const eventsPath = path.join(geminiRoot, "events.log");
    const expected = `start:${command}\n`;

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

function fakeAgyScript(probeCapture?: string): string {
  return `#!/usr/bin/env bun
import fs from "node:fs";
import path from "node:path";

const home = process.env.HOME ?? "";
const pwd = process.cwd();
if (path.join(home, ".gemini") !== pwd) {
  process.stderr.write(\`Expected PWD (\${pwd}) to equal HOME/.gemini (\${home}/.gemini)\\n\`);
  process.exit(65);
}

const args = process.argv.slice(2);
${
  probeCapture === undefined
    ? ""
    : `
if (args[0] === "--version") {
  fs.writeFileSync(${JSON.stringify(probeCapture)}, JSON.stringify({
    home, cwd: pwd, args,
    claudeConfig: process.env.CLAUDE_CONFIG_DIR ?? null,
    codexConfig: process.env.CODEX_HOME ?? null,
    trust: process.env.AGY_FIXTURE_TRUST ?? null,
    temp: process.env.TMPDIR ?? null
  }));
}
`
}
fs.appendFileSync(path.join(pwd, "commands.log"), \`\${args.join(" ")}\\n\`);
fs.appendFileSync(
  path.join(pwd, "env.log"),
  \`\${home}|\${pwd}|\${process.env.CLAUDE_CONFIG_DIR ?? ""}|\${process.env.CODEX_HOME ?? ""}|\${process.env.PATH ? "set" : ""}\\n\`
);
fs.appendFileSync(path.join(pwd, "events.log"), \`start:\${args.join(" ")}\\n\`);

const pluginsFile = path.join(pwd, "agy-plugins.json");
const readPlugins = () =>
  fs.existsSync(pluginsFile) ? JSON.parse(fs.readFileSync(pluginsFile, "utf8")) : [];
const writePlugins = (entries: unknown) =>
  fs.writeFileSync(pluginsFile, \`\${JSON.stringify(entries, null, 2)}\\n\`);

const mcpConfigFile = path.join(pwd, "config", "mcp_config.json");
const readMcpConfig = () => {
  if (!fs.existsSync(mcpConfigFile)) return { mcpServers: {} };
  const raw = fs.readFileSync(mcpConfigFile, "utf8");
  return raw.trim().length === 0 ? { mcpServers: {} } : JSON.parse(raw);
};
const writeMcpConfig = (doc: unknown) => {
  fs.mkdirSync(path.dirname(mcpConfigFile), { recursive: true });
  fs.writeFileSync(mcpConfigFile, \`\${JSON.stringify(doc, null, 2)}\\n\`);
};

if (args.length === 1 && args[0] === "--version") {
  const sleepMs = Number(process.env.FAKE_AGY_SLEEP_MS ?? "0");
  if (sleepMs > 0) {
    fs.appendFileSync(path.join(pwd, "spans.log"), "enter\\n");
    await Bun.sleep(sleepMs);
    fs.appendFileSync(path.join(pwd, "spans.log"), "exit\\n");
  }
  process.stdout.write("1.5.20\\n");
  process.exit(0);
}

if (args[0] === "mcp" && args[1] === "list") {
  process.stderr.write("forbidden network-probing mcp list command\\n");
  process.exit(64);
}

if (
  args[0] === "mcp" &&
  args[1] === "add" &&
  args[2] === "--type" &&
  args[3] === "http" &&
  args.length === 6
) {
  const name = args[4]!;
  const url = args[5]!;
  if (name === "fail-bus" || url === "http://127.0.0.1:8094/mcp") {
    process.stderr.write("failed\\n");
    process.exit(9);
  }
  if (name === "hang-bus") {
    await Bun.sleep(999_000);
    process.exit(0);
  }
  if (name === "wrote-then-failed-bus") {
    const doc = readMcpConfig();
    doc.mcpServers = doc.mcpServers && typeof doc.mcpServers === "object" ? doc.mcpServers : {};
    doc.mcpServers[name] = { disabled: false, serverUrl: url };
    writeMcpConfig(doc);
    process.stderr.write("failed after write\\n");
    process.exit(9);
  }
  if (name === "corrupt-on-fail-bus") {
    fs.mkdirSync(path.dirname(mcpConfigFile), { recursive: true });
    fs.writeFileSync(mcpConfigFile, "{corrupt\\n");
    process.stderr.write("crashed\\n");
    process.exit(9);
  }
  if (name === "readonly-fail-bus") {
    fs.chmodSync(path.join(pwd, "config"), 0o555);
    process.stderr.write("failed\\n");
    process.exit(9);
  }
  const doc = readMcpConfig();
  doc.mcpServers = doc.mcpServers && typeof doc.mcpServers === "object" ? doc.mcpServers : {};
  doc.mcpServers[name] = { disabled: false, serverUrl: url };
  writeMcpConfig(doc);
  process.stdout.write(\`Added MCP server "\${name}"\\n\`);
  process.exit(0);
}

if (args[0] === "mcp" && args[1] === "remove" && args.length === 3) {
  const name = args[2]!;
  const doc = readMcpConfig();
  const servers = doc.mcpServers && typeof doc.mcpServers === "object" ? doc.mcpServers : {};
  if (!Object.prototype.hasOwnProperty.call(servers, name)) {
    process.stderr.write(\`Error: MCP server "\${name}" not found\\n\`);
    process.exit(1);
  }
  delete servers[name];
  doc.mcpServers = servers;
  writeMcpConfig(doc);
  if (process.env.FAKE_AGY_REMOVE_THEN_FAIL === name) {
    process.stderr.write("failed after remove\\n");
    process.exit(9);
  }
  process.stdout.write(\`Removed MCP server "\${name}"\\n\`);
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "list" && args[2] === "--json") {
  if (fs.existsSync(pluginsFile)) {
    process.stdout.write(fs.readFileSync(pluginsFile, "utf8"));
  } else {
    process.stdout.write("[]\\n");
  }
  process.exit(0);
}

if (
  args[0] === "plugin" &&
  args[1] === "validate" &&
  args[3] === "--strict" &&
  args[4] === "--json"
) {
  const dir = args[2]!;
  const manifestPath = path.join(dir, "plugin.json");
  if (!fs.existsSync(manifestPath)) {
    process.stderr.write("missing plugin.json\\n");
    process.exit(1);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  process.stdout.write(JSON.stringify({ dir, manifest: "plugin.json", name: manifest.name, findings: [] }) + "\\n");
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "install") {
  const srcDir = args[2]!;
  const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, "plugin.json"), "utf8"));
  if (process.env.FAKE_AGY_FAIL_BEFORE_COPY === manifest.name) {
    process.stderr.write("simulated failure before copy\\n");
    process.exit(9);
  }
  const destDir = path.join(pwd, "config", "plugins", manifest.name);
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  fs.cpSync(srcDir, destDir, { recursive: true });
  const list = readPlugins().filter((entry: { name: string }) => entry.name !== manifest.name);
  list.push({
    name: manifest.name,
    enabled: manifest.disabled !== true,
    version: manifest.version ?? null,
    source: "antigravity",
    path: destDir,
  });
  writePlugins(list);
  if (process.env.FAKE_AGY_FAIL_AFTER_COPY === manifest.name) {
    process.stderr.write("simulated failure after copy\\n");
    process.exit(11);
  }
  process.stdout.write(\`Installed \${manifest.name}\\n\`);
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "enable") {
  const name = args[2]!;
  if (name === "fail") {
    process.stderr.write("failed\\n");
    process.exit(7);
  }
  const list = readPlugins().map((entry: { name: string; enabled?: boolean }) =>
    entry.name === name ? { ...entry, enabled: true } : entry
  );
  writePlugins(list);
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "uninstall") {
  const name = args[2]!;
  const destDir = path.join(pwd, "config", "plugins", name);
  fs.rmSync(destDir, { recursive: true, force: true });
  const list = readPlugins().filter((entry: { name: string }) => entry.name !== name);
  writePlugins(list);
  process.stdout.write(\`Uninstalled \${name}\\n\`);
  process.exit(0);
}

process.stderr.write(\`unexpected command: \${args.join(" ")}\\n\`);
process.exit(64);
`;
}
