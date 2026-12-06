import { execFileSync } from "node:child_process";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { DisposableContentTreeEntry } from "@habitat-ai/resource-content-workspace";
import { makeNodeAntigravityNativeAgentProviderResource } from "@habitat-ai/resource-native-agent-provider/providers/antigravity-effect-platform-node";
import { afterEach, describe, expect, it } from "vitest";

import {
  channelRequest,
  createProviderLifecycleClient,
  selectedContentWithHostMcp,
  selectedContentWithMcp,
} from "../support/modules/providers/fixture";
import { testInvocation, unavailableProviderResources } from "../support/service/client";
import {
  createOwnedFixtureRoot,
  disposeOwnedFixtureRoot,
  type OwnedFixtureRoot,
} from "../support/service/owned-fixture-root";

const REPOSITORY_URL = "https://github.com/rawr-ai/rawr-hq.git";
const SPARSE_PATHS = [".agents/plugins", ".claude-plugin", "plugins/agents"] as const;

describe("Antigravity real native provider lifecycle integration", () => {
  let fixtureRoot: OwnedFixtureRoot | undefined;

  afterEach(async () => {
    if (fixtureRoot !== undefined) {
      await disposeOwnedFixtureRoot(fixtureRoot);
      fixtureRoot = undefined;
    }
  });

  it("drives the real Antigravity provider through v1 install, failed marketplace refresh recovery, v2 dropped-member retirement, and converged repeat while preserving unmanaged plugins", async () => {
    fixtureRoot = await createOwnedFixtureRoot();
    const workspaceRoot = path.join(fixtureRoot.path, "content-workspace");
    const antigravityHome = path.join(fixtureRoot.path, "antigravity-home");
    const geminiRoot = path.join(antigravityHome, ".gemini");
    const gitRepoDir = path.join(fixtureRoot.path, "git-marketplace");
    const gitConfig = path.join(fixtureRoot.path, "gitconfig");
    const fakeAgyPath = path.join(fixtureRoot.path, "fake-agy");

    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(geminiRoot, { recursive: true });
    await writeFile(gitConfig, "", { mode: 0o600 });
    await writeFile(fakeAgyPath, fakeAgyScript(), { mode: 0o755 });
    await chmod(fakeAgyPath, 0o755);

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
      ["config", "--global", `url.${pathToFileURL(gitRepoDir).href}.insteadOf`, REPOSITORY_URL],
      { env: { ...process.env, ...gitEnv } }
    );

    // Pre-populate an uppercase foreign plugin (`MyPlugin`) and an omitted foreign plugin (`search`
    // whose manifest `repository` happens to equal `REPOSITORY_URL` with no ledger entry).
    const myPluginDir = path.join(geminiRoot, "config", "plugins", "MyPlugin");
    const foreignSearchDir = path.join(geminiRoot, "config", "plugins", "search");
    await mkdir(myPluginDir, { recursive: true });
    await mkdir(foreignSearchDir, { recursive: true });
    await writeFile(
      path.join(myPluginDir, "plugin.json"),
      `${JSON.stringify({ name: "MyPlugin", version: "1.0.0" }, null, 2)}\n`
    );
    await writeFile(
      path.join(foreignSearchDir, "plugin.json"),
      `${JSON.stringify({ name: "search", version: "0.4.0", repository: REPOSITORY_URL }, null, 2)}\n`
    );
    await writeFile(
      path.join(geminiRoot, "agy-plugins.json"),
      `${JSON.stringify(
        [
          {
            name: "MyPlugin",
            enabled: true,
            version: "1.0.0",
            source: "antigravity",
            path: myPluginDir,
          },
          {
            name: "search",
            enabled: true,
            version: "0.4.0",
            source: "antigravity",
            path: foreignSearchDir,
          },
        ],
        null,
        2
      )}\n`
    );

    const nativeProviders = Object.freeze({
      ...unavailableProviderResources().nativeProviders,
      antigravity: makeNodeAntigravityNativeAgentProviderResource({ command: fakeAgyPath }),
    });

    const contentV1 = selectedContentWithMcp(
      ["cognition", "docs"],
      {
        cognition: {
          "agent-bus": { url: "http://127.0.0.1:8096/mcp" },
          linear: { type: "http", url: "https://mcp.linear.app/mcp" },
        },
      },
      {
        kind: "git",
        repositoryUrl: REPOSITORY_URL,
        revision: "agent-plugins-v1",
        sparsePaths: [...SPARSE_PATHS],
      }
    );
    const v1Fixture = createProviderLifecycleClient(contentV1, nativeProviders, {
      workspaceRoot,
    });
    await commitMarketplaceTreeTag(
      gitRepoDir,
      v1Fixture.gitMarketplaceEntries,
      "agent-plugins-v1",
      gitEnv
    );

    const request = {
      ...channelRequest,
      locator: {
        ...channelRequest.locator,
        workspacePath: workspaceRoot,
      },
      targets: [{ provider: "antigravity" as const, home: antigravityHome }],
    };

    await withEnvironment(gitEnv, async () => {
      const uninitializedHome = path.join(
        path.dirname(antigravityHome),
        "antigravity-uninitialized"
      );
      await mkdir(uninitializedHome);
      const firstUseRequest = {
        ...request,
        targets: [{ provider: "antigravity" as const, home: uninitializedHome }],
      };
      const firstUsePreview = await v1Fixture.client.providers.sync(
        { ...firstUseRequest, dryRun: true },
        testInvocation
      );
      expect(firstUsePreview).toMatchObject({
        dryRun: true,
        classification: "Planned",
        targets: [
          {
            classification: "Planned",
            operations: [],
            plannedSteps: expect.arrayContaining([
              expect.objectContaining({
                kind: "command",
                action: "marketplace-add",
                identity: "rawr-hq",
                initializesAntigravityHome: true,
              }),
            ]),
          },
        ],
      });
      expect(await readdir(uninitializedHome)).toEqual([]);

      const firstUseSync = await v1Fixture.client.providers.sync(firstUseRequest, testInvocation);
      expect(firstUseSync).toMatchObject({ classification: "Changed" });
      expect(await readdir(path.join(uninitializedHome, ".gemini", "config", "plugins"))).toEqual(
        expect.arrayContaining(["cognition", "docs"])
      );

      const homePathsBefore = (await readdir(geminiRoot, { recursive: true })).sort();
      const homeFilesBefore = await Promise.all([
        readFile(path.join(geminiRoot, "agy-plugins.json")),
        readFile(path.join(myPluginDir, "plugin.json")),
        readFile(path.join(foreignSearchDir, "plugin.json")),
      ]);
      const preview = await v1Fixture.client.providers.sync(
        { ...request, dryRun: true },
        testInvocation
      );
      expect(preview).toMatchObject({
        dryRun: true,
        classification: "Planned",
        targets: [
          {
            operations: [],
            plannedSteps: expect.arrayContaining([
              {
                kind: "command",
                action: "marketplace-add",
                identity: "rawr-hq",
                condition: "Always",
              },
              {
                kind: "command",
                action: "plugin-install",
                selector: "cognition@rawr-hq",
                condition: "IfMissing",
              },
            ]),
          },
        ],
      });
      expect((await readdir(geminiRoot, { recursive: true })).sort()).toEqual(homePathsBefore);
      expect(
        await Promise.all([
          readFile(path.join(geminiRoot, "agy-plugins.json")),
          readFile(path.join(myPluginDir, "plugin.json")),
          readFile(path.join(foreignSearchDir, "plugin.json")),
        ])
      ).toEqual(homeFilesBefore);

      // 1. v1 canonical sync stages `rawr-hq`, installs & enables `cognition` + `docs`, and leaves `MyPlugin` & `search` untouched.
      const v1Sync = await v1Fixture.client.providers.sync(request, testInvocation);
      expect(v1Sync.classification).toBe("Changed");
      expect(v1Sync.targets[0]?.operations).toEqual([
        { kind: "marketplace-added", identity: "rawr-hq" },
        { kind: "plugin-installed", selector: "cognition@rawr-hq" },
        { kind: "plugin-installed", selector: "docs@rawr-hq" },
      ]);

      // 2. Prepare v2 selection (which drops `docs`) BEFORE publishing git tag `agent-plugins-v2`
      //    so `marketplace-add` fails after `marketplace-remove`!
      const contentV2 = selectedContentWithMcp(
        ["cognition"],
        {
          cognition: {
            "agent-bus": { url: "http://127.0.0.1:8096/mcp" },
            linear: { type: "http", url: "https://mcp.linear.app/mcp" },
          },
        },
        {
          kind: "git",
          repositoryUrl: REPOSITORY_URL,
          revision: "agent-plugins-v2",
          sparsePaths: [...SPARSE_PATHS],
        }
      );
      const v2Fixture = createProviderLifecycleClient(contentV2, nativeProviders, {
        workspaceRoot,
      });

      const v2Preview = await v2Fixture.client.providers.sync(
        { ...request, dryRun: true },
        testInvocation
      );
      expect(v2Preview).toMatchObject({
        classification: "Planned",
        targets: [
          {
            operations: [],
            plannedSteps: expect.arrayContaining([
              {
                kind: "retire-omitted",
                identity: "rawr-hq",
                observedPluginSelectors: ["docs@rawr-hq"],
                observedMcpNames: [],
              },
            ]),
          },
        ],
      });

      const failedV2Sync = await v2Fixture.client.providers.sync(request, testInvocation);
      expect(failedV2Sync.classification).toBe("Partial");
      expect(failedV2Sync.targets[0]).toMatchObject({
        classification: "Failed",
        operations: [{ kind: "marketplace-removed", identity: "rawr-hq" }],
      });

      // Because `.habitat-plugin-ledger.json` + whole-tree SHA-256 retain `@rawr-hq` ownership,
      // `status` classifies the target as `Drifted` (`MarketplaceDrift`), NOT `Blocked` (`PluginCollision`)!
      const statusAfterFailedRefresh = await v2Fixture.client.providers.status(
        request,
        testInvocation
      );
      expect(statusAfterFailedRefresh.classification).toBe("Drifted");
      expect(statusAfterFailedRefresh.issues).toContainEqual(
        expect.objectContaining({ code: "MarketplaceDrift" })
      );
      expect(
        statusAfterFailedRefresh.issues.some((issue) => issue.code === "PluginCollision")
      ).toBe(false);

      // 3. Publish git tag `agent-plugins-v2` (omitting `docs`); run `sync` to recover and retire `docs@rawr-hq`!
      await commitMarketplaceTreeTag(
        gitRepoDir,
        v2Fixture.gitMarketplaceEntries,
        "agent-plugins-v2",
        gitEnv
      );

      const recoveredV2Sync = await v2Fixture.client.providers.sync(request, testInvocation);
      expect(recoveredV2Sync.classification).toBe("Changed");
      expect(recoveredV2Sync.targets[0]?.operations).toEqual([
        { kind: "marketplace-added", identity: "rawr-hq" },
        { kind: "plugin-removed", selector: "cognition@rawr-hq" },
        { kind: "plugin-installed", selector: "cognition@rawr-hq" },
        { kind: "plugin-removed", selector: "docs@rawr-hq" },
      ]);

      const installedPlugins = JSON.parse(
        await readFile(path.join(geminiRoot, "agy-plugins.json"), "utf8")
      ) as { name: string; enabled?: boolean }[];
      expect(installedPlugins.map((entry) => entry.name).sort()).toEqual([
        "MyPlugin",
        "cognition",
        "search",
      ]);

      // 4. Disable `cognition` natively and prove `sync` dispatches `plugin-enabled` without reinstalling!
      await writeFile(
        path.join(geminiRoot, "agy-plugins.json"),
        `${JSON.stringify(
          installedPlugins.map((entry) =>
            entry.name === "cognition" ? { ...entry, enabled: false } : entry
          ),
          null,
          2
        )}\n`
      );
      const reenabledSync = await v2Fixture.client.providers.sync(request, testInvocation);
      expect(reenabledSync.classification).toBe("Changed");
      expect(reenabledSync.targets[0]?.operations).toEqual([
        { kind: "plugin-enabled", selector: "cognition@rawr-hq" },
      ]);

      // 5. Repeat `sync` converges with zero native mutations while surfacing `mcp-omitted`!
      const convergedRepeat = await v2Fixture.client.providers.sync(request, testInvocation);
      expect(convergedRepeat.classification).toBe("Converged");
      expect(convergedRepeat.targets[0]?.operations).toEqual([]);
      expect(
        convergedRepeat.targets[0]?.facts.filter((fact) => fact.kind === "mcp-omitted")
      ).toEqual([
        expect.objectContaining({
          kind: "mcp-omitted",
          pluginId: "cognition",
          name: "agent-bus",
          reason: "non-remote-https-url",
        }),
      ]);
    });
  });

  it("converges real Antigravity hostMcpServers through mcp_config.json and .habitat-host-mcp-ledger.json, replaces port/disabled drift, refuses foreign collisions, and retires on omission", async () => {
    fixtureRoot = await createOwnedFixtureRoot();
    const workspaceRoot = path.join(fixtureRoot.path, "content-workspace");
    const antigravityHome = path.join(fixtureRoot.path, "antigravity-home");
    const geminiRoot = path.join(antigravityHome, ".gemini");
    const gitRepoDir = path.join(fixtureRoot.path, "git-marketplace");
    const gitConfig = path.join(fixtureRoot.path, "gitconfig");
    const fakeAgyPath = path.join(fixtureRoot.path, "fake-agy");

    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(path.join(geminiRoot, "config"), { recursive: true });
    await writeFile(gitConfig, "", { mode: 0o600 });
    await writeFile(fakeAgyPath, fakeAgyScript(), { mode: 0o755 });
    await chmod(fakeAgyPath, 0o755);

    // Pre-populate an unrelated foreign HTTP MCP server in `<geminiRoot>/config/mcp_config.json`.
    const mcpConfigPath = path.join(geminiRoot, "config", "mcp_config.json");
    await writeFile(
      mcpConfigPath,
      `${JSON.stringify(
        {
          mcpServers: {
            "foreign-http": {
              disabled: false,
              serverUrl: "https://mcp.linear.app/mcp",
            },
          },
        },
        null,
        2
      )}\n`
    );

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
      ["config", "--global", `url.${pathToFileURL(gitRepoDir).href}.insteadOf`, REPOSITORY_URL],
      { env: { ...process.env, ...gitEnv } }
    );

    const nativeProviders = Object.freeze({
      ...unavailableProviderResources().nativeProviders,
      antigravity: makeNodeAntigravityNativeAgentProviderResource({ command: fakeAgyPath }),
    });
    const contentV1 = selectedContentWithHostMcp(
      ["agent-bus", "cognition"],
      {
        "agent-bus": {
          hostMcpServers: {
            "agent-bus": { type: "http", url: "http://127.0.0.1:8095/mcp" },
          },
        },
      },
      {
        kind: "git",
        repositoryUrl: REPOSITORY_URL,
        revision: "agent-plugins-v1",
        sparsePaths: [...SPARSE_PATHS],
      }
    );
    const fixtureV1 = createProviderLifecycleClient(contentV1, nativeProviders, { workspaceRoot });
    await commitMarketplaceTreeTag(
      gitRepoDir,
      fixtureV1.gitMarketplaceEntries,
      "agent-plugins-v1",
      gitEnv
    );

    const request = {
      ...channelRequest,
      locator: {
        ...channelRequest.locator,
        workspacePath: workspaceRoot,
      },
      targets: [{ provider: "antigravity" as const, home: antigravityHome }],
    };

    await withEnvironment(gitEnv, async () => {
      // 1. Initial sync installs plugins and registers `agent-bus` in `<geminiRoot>/config/mcp_config.json` + `.habitat-host-mcp-ledger.json`.
      const synced = await fixtureV1.client.providers.sync(request, testInvocation);
      expect(synced.classification).toBe("Changed");
      expect(synced.issues).toEqual([]);
      expect(synced.targets[0]?.operations).toEqual([
        { kind: "marketplace-added", identity: "rawr-hq" },
        { kind: "plugin-installed", selector: "agent-bus@rawr-hq" },
        { kind: "plugin-installed", selector: "cognition@rawr-hq" },
        { kind: "mcp-added", name: "agent-bus", url: "http://127.0.0.1:8095/mcp" },
      ]);
      expect(synced.targets[0]?.facts).toContainEqual({
        kind: "mcp-configured",
        subject: "agent-bus",
        detail: "http://127.0.0.1:8095/mcp",
      });

      const mcpLedgerPath = path.join(geminiRoot, "config", ".habitat-host-mcp-ledger.json");
      expect(JSON.parse(await readFile(mcpLedgerPath, "utf8"))).toEqual({
        schemaVersion: 1,
        servers: [
          {
            name: "agent-bus",
            url: "http://127.0.0.1:8095/mcp",
            ownerPluginId: "agent-bus",
          },
        ],
      });
      expect(JSON.parse(await readFile(mcpConfigPath, "utf8"))).toEqual({
        mcpServers: {
          "foreign-http": {
            disabled: false,
            serverUrl: "https://mcp.linear.app/mcp",
          },
          "agent-bus": {
            disabled: false,
            serverUrl: "http://127.0.0.1:8095/mcp",
          },
        },
      });

      // 2. Repeat sync converges with zero operations.
      const repeat = await fixtureV1.client.providers.sync(request, testInvocation);
      expect(repeat.classification).toBe("Converged");
      expect(repeat.issues).toEqual([]);
      expect(repeat.targets[0]?.operations).toEqual([]);

      // 3. Disable `agent-bus` in `mcp_config.json` and upgrade desired port `:8095 -> :8096`:
      //    sync removes and re-adds `:8096` with `disabled: false`!
      await writeFile(
        mcpConfigPath,
        `${JSON.stringify(
          {
            mcpServers: {
              "foreign-http": {
                disabled: false,
                serverUrl: "https://mcp.linear.app/mcp",
              },
              "agent-bus": {
                disabled: true,
                serverUrl: "http://127.0.0.1:8095/mcp",
              },
            },
          },
          null,
          2
        )}\n`
      );
      const contentV2 = selectedContentWithHostMcp(
        ["agent-bus", "cognition"],
        {
          "agent-bus": {
            hostMcpServers: {
              "agent-bus": { type: "http", url: "http://127.0.0.1:8096/mcp" },
            },
          },
        },
        {
          kind: "git",
          repositoryUrl: REPOSITORY_URL,
          revision: "agent-plugins-v2",
          sparsePaths: [...SPARSE_PATHS],
        }
      );
      const fixtureV2 = createProviderLifecycleClient(contentV2, nativeProviders, {
        workspaceRoot,
      });
      await commitMarketplaceTreeTag(
        gitRepoDir,
        fixtureV2.gitMarketplaceEntries,
        "agent-plugins-v2",
        gitEnv
      );

      const upgraded = await fixtureV2.client.providers.sync(request, testInvocation);
      expect(upgraded.classification).toBe("Changed");
      expect(upgraded.issues).toEqual([]);
      expect(upgraded.targets[0]?.operations).toContainEqual({
        kind: "mcp-removed",
        name: "agent-bus",
      });
      expect(upgraded.targets[0]?.operations).toContainEqual({
        kind: "mcp-added",
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
      });

      const repeatV2 = await fixtureV2.client.providers.sync(request, testInvocation);
      expect(repeatV2.classification).toBe("Converged");
      expect(repeatV2.issues).toEqual([]);
      expect(repeatV2.targets[0]?.operations).toEqual([]);

      // 4. User repoints `agent-bus` in `mcp_config.json` to `:9999` -> unmanaged collision blocks without overwriting!
      await writeFile(
        mcpConfigPath,
        `${JSON.stringify(
          {
            mcpServers: {
              "foreign-http": {
                disabled: false,
                serverUrl: "https://mcp.linear.app/mcp",
              },
              "agent-bus": {
                disabled: false,
                serverUrl: "http://127.0.0.1:9999/mcp",
              },
            },
          },
          null,
          2
        )}\n`
      );
      const blocked = await fixtureV2.client.providers.sync(request, testInvocation);
      expect(blocked.classification).toBe("Blocked");
      expect(blocked.issues).toContainEqual(
        expect.objectContaining({ code: "McpServerCollision" })
      );

      // 4b. User adds `disabledTools` to the exact `:8096` ledger-managed entry -> closed allowlist triggers `McpServerCollision` (`Blocked`) without deleting user customization!
      await writeFile(
        mcpConfigPath,
        `${JSON.stringify(
          {
            mcpServers: {
              "foreign-http": {
                disabled: false,
                serverUrl: "https://mcp.linear.app/mcp",
              },
              "agent-bus": {
                disabled: false,
                serverUrl: "http://127.0.0.1:8096/mcp",
                disabledTools: ["bus_takeover"],
              },
            },
          },
          null,
          2
        )}\n`
      );
      const blockedCustomized = await fixtureV2.client.providers.sync(request, testInvocation);
      expect(blockedCustomized.classification).toBe("Blocked");
      expect(blockedCustomized.issues).toContainEqual(
        expect.objectContaining({ code: "McpServerCollision" })
      );
      expect(JSON.parse(await readFile(mcpConfigPath, "utf8"))).toEqual({
        mcpServers: {
          "foreign-http": {
            disabled: false,
            serverUrl: "https://mcp.linear.app/mcp",
          },
          "agent-bus": {
            disabled: false,
            serverUrl: "http://127.0.0.1:8096/mcp",
            disabledTools: ["bus_takeover"],
          },
        },
      });

      // Restore `:8096`, then omit `agent-bus` in v3 -> retires both `agent-bus` MCP and plugin while keeping `foreign-http`!
      await writeFile(
        mcpConfigPath,
        `${JSON.stringify(
          {
            mcpServers: {
              "foreign-http": {
                disabled: false,
                serverUrl: "https://mcp.linear.app/mcp",
              },
              "agent-bus": {
                disabled: false,
                serverUrl: "http://127.0.0.1:8096/mcp",
              },
            },
          },
          null,
          2
        )}\n`
      );
      const contentV3 = selectedContentWithHostMcp(
        ["cognition"],
        {},
        {
          kind: "git",
          repositoryUrl: REPOSITORY_URL,
          revision: "agent-plugins-v3",
          sparsePaths: [...SPARSE_PATHS],
        }
      );
      const fixtureV3 = createProviderLifecycleClient(contentV3, nativeProviders, {
        workspaceRoot,
      });
      await commitMarketplaceTreeTag(
        gitRepoDir,
        fixtureV3.gitMarketplaceEntries,
        "agent-plugins-v3",
        gitEnv
      );

      const retired = await fixtureV3.client.providers.sync(request, testInvocation);
      expect(retired.classification).toBe("Changed");
      expect(retired.issues).toEqual([]);
      expect(retired.targets[0]?.operations).toContainEqual({
        kind: "mcp-removed",
        name: "agent-bus",
      });
      expect(retired.targets[0]?.operations).toContainEqual({
        kind: "plugin-removed",
        selector: "agent-bus@rawr-hq",
      });
      expect(retired.targets[0]?.facts).toContainEqual({
        kind: "mcp-absent",
        subject: "agent-bus",
        detail: "Host-scoped HTTP MCP server was retired.",
      });
      expect(JSON.parse(await readFile(mcpLedgerPath, "utf8"))).toEqual({
        schemaVersion: 1,
        servers: [],
      });
      expect(JSON.parse(await readFile(mcpConfigPath, "utf8"))).toEqual({
        mcpServers: {
          "foreign-http": {
            disabled: false,
            serverUrl: "https://mcp.linear.app/mcp",
          },
        },
      });
      expect(
        (await readdir(path.join(geminiRoot, "config"))).filter((entry) => entry.includes(".tmp-"))
      ).toEqual([]);

      const repeatV3 = await fixtureV3.client.providers.sync(request, testInvocation);
      expect(repeatV3.classification).toBe("Converged");
      expect(repeatV3.issues).toEqual([]);
      expect(repeatV3.targets[0]?.operations).toEqual([]);
    });
  });
});

async function commitMarketplaceTreeTag(
  gitRepoDir: string,
  entries: readonly DisposableContentTreeEntry[],
  tagName: string,
  gitEnv: Readonly<Record<string, string>>
): Promise<void> {
  await rm(gitRepoDir, { recursive: true, force: true });
  await mkdir(gitRepoDir, { recursive: true });
  for (const entry of entries) {
    const filePath = path.join(gitRepoDir, ...entry.path.split("/"));
    await mkdir(path.dirname(filePath), { recursive: true });
    const mode = entry.mode === "100755" ? 0o755 : 0o644;
    await writeFile(filePath, entry.bytes, { mode });
    await chmod(filePath, mode);
  }
  execFileSync("git", ["init", "--initial-branch=main", "--quiet"], {
    cwd: gitRepoDir,
    env: { ...process.env, ...gitEnv },
  });
  execFileSync("git", ["add", "--all"], {
    cwd: gitRepoDir,
    env: { ...process.env, ...gitEnv },
  });
  execFileSync("git", ["commit", "-m", tagName, "--quiet"], {
    cwd: gitRepoDir,
    env: { ...process.env, ...gitEnv },
  });
  execFileSync("git", ["tag", tagName], {
    cwd: gitRepoDir,
    env: { ...process.env, ...gitEnv },
  });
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

function fakeAgyScript(): string {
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
const pluginsFile = path.join(pwd, "agy-plugins.json");
const readPlugins = () =>
  fs.existsSync(pluginsFile) ? JSON.parse(fs.readFileSync(pluginsFile, "utf8")) : [];
const writePlugins = (entries: unknown) =>
  fs.writeFileSync(pluginsFile, \`\${JSON.stringify(entries, null, 2)}\\n\`);

if (args.length === 1 && args[0] === "--version") {
  process.stdout.write("1.5.20\\n");
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "list" && args[2] === "--json") {
  process.stdout.write(
    fs.existsSync(pluginsFile) ? fs.readFileSync(pluginsFile, "utf8") : "[]\\n"
  );
  process.exit(0);
}

if (
  args[0] === "plugin" &&
  args[1] === "validate" &&
  args[3] === "--strict" &&
  args[4] === "--json"
) {
  const dir = args[2]!;
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
  process.stdout.write(
    JSON.stringify({ dir, manifest: "plugin.json", name: manifest.name, findings: [] }) + "\\n"
  );
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "install") {
  const srcDir = args[2]!;
  const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, "plugin.json"), "utf8"));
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
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "enable") {
  const name = args[2]!;
  const list = readPlugins().map((entry: { name: string; enabled?: boolean }) =>
    entry.name === name ? { ...entry, enabled: true } : entry
  );
  writePlugins(list);
  process.exit(0);
}

if (args[0] === "plugin" && args[1] === "uninstall") {
  const name = args[2]!;
  fs.rmSync(path.join(pwd, "config", "plugins", name), { recursive: true, force: true });
  writePlugins(readPlugins().filter((entry: { name: string }) => entry.name !== name));
  process.exit(0);
}

if (args[0] === "mcp" && args[1] === "list") {
  process.stderr.write("forbidden mcp list network probe\\n");
  process.exit(64);
}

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

if (
  args[0] === "mcp" &&
  args[1] === "add" &&
  args[2] === "--type" &&
  args[3] === "http" &&
  args.length === 6
) {
  const name = args[4]!;
  const url = args[5]!;
  const doc = readMcpConfig();
  doc.mcpServers = doc.mcpServers && typeof doc.mcpServers === "object" ? doc.mcpServers : {};
  doc.mcpServers[name] = { disabled: false, serverUrl: url };
  writeMcpConfig(doc);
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
  process.exit(0);
}

process.stderr.write(\`unexpected command: \${args.join(" ")}\\n\`);
process.exit(64);
`;
}
