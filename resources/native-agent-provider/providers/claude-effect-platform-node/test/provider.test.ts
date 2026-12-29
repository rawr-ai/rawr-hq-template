import { afterEach, describe, expect, it } from "bun:test";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import type {
  ClaudePluginStagingCheck,
  NativeAgentProviderFailure,
} from "@habitat-ai/resource-native-agent-provider";
import { Cause, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";

import {
  makeClaudeEffectPlatformNodeProvider,
  makeNodeClaudeNativeAgentProviderResource,
} from "../index";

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

describe("claude-effect-platform-node", () => {
  it("lists local scopes independently and keeps disabled rows beside malformed ones", async () => {
    const { command, home } = await makeFixture();
    const rows = [
      { id: "same@market", scope: "user", enabled: false, version: "1.2.3" },
      { id: "same@market", scope: "project", enabled: true },
      { id: "other@market", scope: "unrecognized", installPath: "/private/secret" },
      { id: "/private/secret" },
      { id: "bad@market", enabled: 42 },
    ];
    await writeProviderJson(home, "claude-plugins.json", rows);
    const read = makeNodeClaudeNativeAgentProviderResource({ command }).listLocalPlugins({ home });
    const result = await Effect.runPromise(read);
    expect(result.registrations.every((row) => !("codex" in row))).toBe(true);
    expect(result).toMatchObject({
      coverage: "partial",
      marketplaces: ["market"],
      registrations: [
        { name: "other", scope: null, enabled: null, version: null },
        { name: "same", scope: "project", enabled: true, version: null },
        { name: "same", scope: "user", enabled: false, version: "1.2.3" },
      ],
    });
    expect(result.issues.map(({ code }) => code)).toEqual([
      "ProtocolFailed",
      "ProtocolFailed",
      "Duplicate",
    ]);
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(JSON.parse(await readFile(path.join(home, "claude-plugins.json"), "utf8"))).toEqual(
      rows
    );
    await writeProviderJson(home, "claude-plugins.json", []);
    expect(await Effect.runPromise(read)).toMatchObject({
      coverage: "complete",
      registrations: [],
      issues: [],
    });
    expect(await commandLines(home)).toEqual(["plugin list --json", "plugin list --json"]);
  });

  it("keeps Claude account registrations separate from a marketplace named synced", async () => {
    const { command, home } = await makeFixture();
    const rows = [
      { id: "sample@synced", scope: "user", enabled: true },
      { id: "sample@synced", scope: "synced", version: "1.2.3", enabled: false },
      { id: "ambiguous@synced" },
      { id: "mismatch@other", scope: "synced" },
    ];
    await writeProviderJson(home, "claude-plugins.json", rows);
    const read = makeNodeClaudeNativeAgentProviderResource({ command }).listLocalPlugins({ home });
    const result = await Effect.runPromise(read);
    expect(result).toMatchObject({
      coverage: "partial",
      remote: "not-checked",
      marketplaces: ["synced"],
      registrations: [
        { name: "ambiguous", marketplace: null, origin: "unknown", scope: null },
        {
          name: "sample",
          marketplace: null,
          origin: "claude-account",
          scope: "synced",
          version: "1.2.3",
          enabled: false,
        },
        { name: "sample", marketplace: "synced", origin: "marketplace", scope: "user" },
      ],
      issues: [
        { code: "ProtocolFailed" },
        { code: "Duplicate", marketplace: null, name: "sample" },
      ],
    });
    await writeProviderJson(home, "claude-plugins.json", rows.reverse());
    expect(await Effect.runPromise(read)).toEqual(result);
    expect(await commandLines(home)).toEqual(["plugin list --json", "plugin list --json"]);
  });

  it("caps local issues and refuses an all-malformed list as evidence of absence", async () => {
    const { command, home } = await makeFixture();
    await writeProviderJson(home, "claude-plugins.json", Array(300).fill(null));
    const result = await Effect.runPromise(
      makeNodeClaudeNativeAgentProviderResource({ command }).listLocalPlugins({ home })
    );
    expect(result.coverage).toBe("unavailable");
    expect(result.issues).toHaveLength(256);
    expect(result.issues).toContainEqual({ code: "LimitExceeded", marketplace: null, name: null });
  });

  it("resolves the ordinary claude command from PATH for an explicit home", async () => {
    const fixture = await makeFixture("claude");
    await withPathPrefix(fixture.root, async () => {
      const session = await Effect.runPromise(
        makeNodeClaudeNativeAgentProviderResource().acquire({ home: fixture.home })
      );

      expect(await Effect.runPromise(session.probe())).toMatchObject({
        provider: "claude",
        home: fixture.home,
        version: "2.1.215 (Claude Code)",
      });
    });

    expect(await commandLines(fixture.home)).toEqual(["--version"]);
  });

  const reads = ["plugin update --help", "plugin marketplace list --json", "plugin list --json"];

  it("inspects retained updates once per batch and refuses an occupied second member", async () => {
    const fixture = await makeFixture();
    const source = {
      kind: "git" as const,
      repositoryUrl: "https://example.invalid/owner/market.git",
      revision: "v2",
      sparsePaths: [],
    };
    const names = ["cognition", "hq"];
    const updates = names.map((name) => ({
      selector: name + "@rawr-hq",
      installedVersion: "1.2.3",
      installedEnabled: true,
      selectedVersion: "1.2.4",
      source,
    }));
    const parent = path.join(fixture.home, "plugins", "cache", "rawr-hq");
    const rows = [];
    for (const name of names) {
      const installPath = path.join(parent, name, "1.2.3");
      await mkdir(installPath, { recursive: true });
      rows.push({
        id: name + "@rawr-hq",
        version: "1.2.3",
        scope: "user",
        installPath,
        enabled: true,
      });
    }
    await writeProviderJson(fixture.home, "claude-plugins.json", rows);
    await writeProviderJson(fixture.home, "claude-marketplaces.json", [
      { name: "rawr-hq", source: "git", url: source.repositoryUrl, ref: source.revision },
    ]);
    const session = await acquire(fixture);
    await Effect.runPromise(session.inspectPluginUpdates([]));
    expect(await Bun.file(path.join(fixture.home, "commands.log")).exists()).toBe(false);
    expect(await Effect.runPromise(session.inspectPluginUpdates(updates))).toBeUndefined();
    expect(await commandLines(fixture.home)).toEqual(reads);

    await mkdir(path.join(parent, "hq", "1.2.4"));
    expect(
      await Effect.runPromise(Effect.flip(session.inspectPluginUpdates(updates)))
    ).toMatchObject({
      selector: "hq@rawr-hq",
      failure: { commandPhase: "not-started", detail: expect.stringContaining("occupied") },
    });
    expect(await commandLines(fixture.home)).toEqual([...reads, ...reads]);

    // A successful preview never authorizes a later mutation.
    await writeFile(fixture.command, fakeClaudeScript("project, local"));
    const checks: ClaudePluginStagingCheck[] = updates.map((update) => ({
      update,
      request: {
        selector: update.selector,
        verifyCompleteTree: true,
        files: [{ relativePath: "README.md", mode: "0644", maxBytes: 4 }],
      },
      matches: () => true,
    }));
    const add = session.addMarketplace(source, { identity: "rawr-hq" }, checks);
    expect(await Effect.runPromise(Effect.flip(add))).toMatchObject({
      commandPhase: "not-started",
      detail: expect.stringContaining("user-scoped plugin update support"),
    });
    expect(await commandLines(fixture.home)).toEqual([...reads, ...reads, "plugin update --help"]);
    await writeFile(fixture.command, fakeClaudeScript());
    expect(await Effect.runPromise(Effect.flip(add))).toMatchObject({
      commandPhase: "not-started",
      detail: expect.stringContaining("occupied"),
    });
    expect(await commandLines(fixture.home)).toEqual([
      ...reads,
      ...reads,
      "plugin update --help",
      ...reads,
    ]);
  });

  it("admits only a scoped native update into a fresh Claude cache slot", async () => {
    const fixture = await makeFixture();
    const parent = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition");
    const installPath = path.join(parent, "1.2.3");
    await mkdir(installPath, { recursive: true });
    const request = {
      selector: "cognition@rawr-hq",
      installedVersion: "1.2.3",
      installedEnabled: true,
      selectedVersion: "1.2.4",
      source: {
        kind: "git" as const,
        repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
        revision: "v2",
        sparsePaths: [],
      },
    };
    await writeProviderJson(fixture.home, "claude-marketplaces.json", [
      { name: "rawr-hq", source: "git", url: request.source.repositoryUrl, ref: "v2" },
    ]);
    const row = {
      id: request.selector,
      version: request.installedVersion,
      scope: "user",
      installPath,
      enabled: true,
    };
    const list = (...rows: (typeof row)[]) =>
      writeProviderJson(fixture.home, "claude-plugins.json", rows);
    await list(row);
    const session = await acquire(fixture);
    const { inspectPluginUpdates: inspect, updatePlugin: update } = session;
    const refused = async () => {
      expect(await Effect.runPromise(Effect.flip(inspect([request])))).toMatchObject({
        failure: { commandPhase: "not-started" },
      });
    };
    // The adapter advertises update even when the installed CLI lacks user scope.
    await writeFile(fixture.command, fakeClaudeScript("project, local"));
    const { capabilities } = await Effect.runPromise(session.probe());
    expect(capabilities).toHaveLength(13);
    expect(capabilities).toContain("plugin-update");
    const unsupported = {
      commandPhase: "not-started",
      detail: expect.stringContaining("user-scoped plugin update support"),
    };
    expect(await Effect.runPromise(Effect.flip(inspect([request])))).toMatchObject({
      failure: unsupported,
    });
    expect(await Effect.runPromise(Effect.flip(update(request)))).toMatchObject(unsupported);
    expect(await commandLines(fixture.home)).toEqual([
      "--version",
      "plugin update --help",
      "plugin update --help",
    ]);
    await writeFile(fixture.command, fakeClaudeScript());
    expect(await Effect.runPromise(inspect([request]))).toBeUndefined();
    const slot = path.join(parent, request.selectedVersion);
    await mkdir(slot);
    await refused();
    expect(await Effect.runPromise(Effect.flip(update(request)))).toMatchObject({
      commandPhase: "not-started",
    });
    await rm(slot, { recursive: true });
    await symlink(path.join(parent, "missing"), slot);
    await refused();
    await rm(slot);
    await rm(installPath, { recursive: true });
    await symlink(fixture.root, installPath);
    await refused();
    await rm(installPath);
    await mkdir(installPath);
    const hostUserHome = path.join(fixture.root, "synthetic-user");
    await mkdir(hostUserHome);
    const alias = path.join(hostUserHome, ".claude");
    await symlink(fixture.home, alias);
    const linked = await Effect.runPromise(
      makeNodeClaudeNativeAgentProviderResource({ command: fixture.command, hostUserHome }).acquire(
        { home: fixture.home, disposableRoot: fixture.root }
      )
    );
    await list({ ...row, installPath: path.join(alias, path.relative(fixture.home, installPath)) });
    expect(await Effect.runPromise(linked.inspectPluginUpdates([request]))).toBeUndefined();
    await rm(alias);
    await symlink(fixture.root, alias);
    expect(
      await Effect.runPromise(Effect.flip(linked.inspectPluginUpdates([request])))
    ).toMatchObject({
      failure: { reason: "Aliased", commandPhase: "not-started" },
    });
    expect(await Bun.file(path.join(fixture.root, "commands.log")).exists()).toBe(false);
    await list({ ...row, scope: "project" });
    await refused();
    const account = { ...request, selector: "cognition@synced" };
    await list({ ...row, id: account.selector, scope: "synced" });
    expect(await Effect.runPromise(Effect.flip(inspect([account])))).toMatchObject({
      failure: { commandPhase: "not-started" },
    });
    expect(await Effect.runPromise(Effect.flip(update(account)))).toMatchObject({
      commandPhase: "not-started",
      detail: expect.stringContaining("Claude user registration"),
    });
    expect(await commandLines(fixture.home)).not.toContainEqual(
      expect.stringContaining(account.selector)
    );
    await list(row, { ...row, scope: "project" });
    await refused();
    await list(row);
    expect(await Effect.runPromise(inspect([request]))).toBeUndefined();
    await list({ ...row, enabled: false });
    expect(await Effect.runPromise(Effect.flip(update(request)))).toMatchObject({
      commandPhase: "not-started",
      detail: expect.stringContaining("enablement changed"),
    });
    await list(row);
    expect(
      (await commandLines(fixture.home)).filter((line) => line.includes(request.selector))
    ).toEqual([]);
    await Effect.runPromise(update(request));
    expect(
      (await commandLines(fixture.home)).filter((line) => line.includes(request.selector))
    ).toEqual(["plugin update cognition@rawr-hq --scope user"]);
  });

  it.each([
    "exact",
    "alternate root spelling",
    "different root",
    "preexisting",
    "divergent",
    "extra",
    "wrong pin",
    "changed user",
    "changed user without staging",
    "changed scope",
    "wrong selector",
    "new session",
    "interrupted",
    "late arrival",
    "replaced directory",
  ] as const)("guards scoped native update after marketplace staging: %s", async (scenario) => {
    const fixture = await makeFixture();
    const parent = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition");
    const installPath = path.join(parent, "1.2.3");
    const slot = path.join(parent, "1.2.4");
    await mkdir(installPath, { recursive: true });
    const source = {
      kind: "git" as const,
      repositoryUrl: "https://example.invalid/owner/market.git",
      revision: "v2",
      sparsePaths: [],
    };
    const update = {
      selector: "cognition@rawr-hq",
      installedVersion: "1.2.3",
      installedEnabled: true,
      selectedVersion: "1.2.4",
      source,
    };
    const registration = {
      id: update.selector,
      version: update.installedVersion,
      scope: "user",
      installPath,
      enabled: true,
    };
    const pin = (ref: string) =>
      writeProviderJson(fixture.home, "claude-marketplaces.json", [
        { name: "rawr-hq", source: "git", url: source.repositoryUrl, ref },
      ]);
    const list = (row: typeof registration) =>
      writeProviderJson(fixture.home, "claude-plugins.json", [row]);
    await pin("v1");
    await list(registration);
    const hostUserHome = path.join(fixture.root, "synthetic-user");
    const alias = path.join(hostUserHome, ".claude");
    if (scenario === "alternate root spelling") {
      await mkdir(hostUserHome);
      await symlink(fixture.home, alias);
    }
    const acquireSession = () =>
      Effect.runPromise(
        makeNodeClaudeNativeAgentProviderResource({
          command: fixture.command,
          managedSettingsRoot: null,
          ...(scenario === "alternate root spelling" ? { hostUserHome } : {}),
        }).acquire({ home: fixture.home })
      );
    const session = await acquireSession();
    const check: ClaudePluginStagingCheck = {
      update,
      request: {
        selector: update.selector,
        verifyCompleteTree: true,
        files: [{ relativePath: "README.md", mode: "0644", maxBytes: 4 }],
      },
      matches: ({ files }) => {
        const file = files[0];
        return (
          file?.kind === "Read" && file.contentBase64 === Buffer.from("next").toString("base64")
        );
      },
    };
    const add = session.addMarketplace(source, { identity: "rawr-hq" }, [check]);
    expect(await Effect.runPromise(session.inspectPluginUpdates([update]))).toBeUndefined();
    if (scenario === "preexisting") {
      await mkdir(slot);
      await writeFile(path.join(slot, "README.md"), "next");
      expect(await Effect.runPromise(Effect.flip(add))).toMatchObject({
        commandPhase: "not-started",
        detail: expect.stringContaining("occupied"),
      });
      expect(await commandLines(fixture.home)).not.toContain(
        "plugin marketplace add https://example.invalid/owner/market.git#v2 --scope user"
      );
    } else {
      if (scenario !== "late arrival" && scenario !== "changed user without staging") {
        await writeFile(path.join(fixture.home, "stage"), "next");
      }
      await Effect.runPromise(add);
    }
    await pin(scenario === "wrong pin" ? "v3" : "v2");
    if (scenario === "alternate root spelling") {
      const spelled = path.join(alias, path.relative(fixture.home, installPath));
      expect(await realpath(spelled)).toBe(installPath);
      await list({ ...registration, installPath: spelled });
    }
    if (scenario === "different root") await list({ ...registration, installPath: slot });
    if (scenario === "late arrival") {
      await mkdir(slot);
      await writeFile(path.join(slot, "README.md"), "next");
    }
    if (scenario === "replaced directory") {
      await rename(slot, slot + "-moved");
      await mkdir(slot);
      await writeFile(path.join(slot, "README.md"), "next");
    }
    if (scenario === "divergent") await writeFile(path.join(slot, "README.md"), "edit");
    if (scenario === "extra") await writeFile(path.join(slot, "retired.md"), "");
    if (scenario === "changed user" || scenario === "changed user without staging") {
      await list({ ...registration, enabled: false });
    }
    if (scenario === "changed user without staging") {
      await expect(lstat(slot)).rejects.toMatchObject({ code: "ENOENT" });
    }
    if (scenario === "changed scope") await list({ ...registration, scope: "project" });
    if (scenario === "wrong selector") await list({ ...registration, id: "other@rawr-hq" });
    if (scenario === "interrupted") {
      expect(
        await Effect.runPromise(Effect.flip(session.inspectPluginUpdates([update])))
      ).toMatchObject({
        failure: { detail: expect.stringContaining("occupied") },
      });
    }
    const current = scenario === "new session" ? await acquireSession() : session;
    const allowed = scenario === "exact" || scenario === "alternate root spelling";
    if (allowed) {
      await Effect.runPromise(current.updatePlugin(update));
      expect(await commandLines(fixture.home)).toEqual([
        ...reads,
        ...reads,
        "plugin marketplace add https://example.invalid/owner/market.git#v2 --scope user",
        ...reads,
        "plugin update cognition@rawr-hq --scope user",
      ]);
    }
    // Even the successful path cannot spend the same staging proof twice.
    const refusal = await Effect.runPromise(Effect.flip(current.updatePlugin(update)));
    expect(refusal).toMatchObject({
      commandPhase: "not-started",
      ...(scenario === "changed user" || scenario === "changed user without staging"
        ? { detail: expect.stringContaining("enablement changed") }
        : {}),
    });
    if (scenario === "different root") expect(refusal.detail).toContain("versioned plugin cache");
    const commands = (await commandLines(fixture.home)).filter((line) =>
      line.includes(update.selector)
    );
    expect(commands).toEqual(allowed ? ["plugin update cognition@rawr-hq --scope user"] : []);
  });

  it("maps exact scoped native commands and normalized inventory", async () => {
    const fixture = await makeFixture();
    const localMarketplace = path.join(fixture.root, "local-marketplace");
    const nativeMarketplace = path.join(fixture.home, "plugins", "marketplaces", "rawr-hq");
    const pluginRoot = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition", "1.2.3");
    await mkdir(localMarketplace);
    await writeProviderJson(fixture.home, "claude-marketplaces.json", [
      {
        name: "local-hq",
        source: "directory",
        path: localMarketplace,
        installLocation: path.join(fixture.home, "plugins", "marketplaces", "local-hq"),
      },
      {
        name: "rawr-hq",
        source: "git",
        url: "https://github.com/rawr-ai/rawr-hq.git",
        installLocation: nativeMarketplace,
        ref: "v2026.2.8",
      },
      {
        name: "unknown-hq",
        installLocation: path.join(fixture.home, "plugins", "marketplaces", "unknown-hq"),
      },
    ]);
    await writeProviderJson(fixture.home, "claude-plugins.json", [
      {
        id: "cognition@rawr-hq",
        version: "1.2.3",
        enabled: true,
        installPath: pluginRoot,
      },
    ]);
    await writeProviderJson(fixture.home, ".claude.json", {
      mcpServers: {
        "sse-foreign": {
          type: "sse",
          url: "https://mcp.example.com/sse",
        },
        "agent-bus": {
          type: "http",
          url: "http://127.0.0.1:8096/mcp",
        },
        "stdio-foreign": {
          type: "stdio",
          command: "echo",
          args: ["hi"],
        },
      },
    });
    const callerHome = path.join(fixture.root, "caller-home");
    const codexHome = path.join(fixture.root, "codex-home");
    await mkdir(callerHome);
    await mkdir(codexHome);
    await withEnvironment({ HOME: callerHome, CODEX_HOME: codexHome }, async () => {
      const session = await acquire(fixture);

      const probe = await Effect.runPromise(session.probe());
      const inventory = await Effect.runPromise(session.inventory());
      await Effect.runPromise(session.addMarketplace({ kind: "local", root: localMarketplace }));
      await Effect.runPromise(
        session.addMarketplace({
          kind: "git",
          repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
          revision: "v2026.2.8",
          sparsePaths: [".claude-plugin", "plugins/agents"],
        })
      );
      await Effect.runPromise(session.removeMarketplace({ identity: "rawr-hq" }));
      await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
      await Effect.runPromise(session.enablePlugin({ selector: "cognition@rawr-hq" }));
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
      await Effect.runPromise(session.removeMcpServer({ name: "new-bus" }));
      expect(
        JSON.parse(await readFile(path.join(fixture.home, ".habitat-host-mcp-ledger.json"), "utf8"))
      ).toEqual({
        schemaVersion: 1,
        servers: [],
      });

      expect(probe).toEqual({
        provider: "claude",
        home: fixture.home,
        version: "2.1.215 (Claude Code)",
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
      });
      expect(inventory).toEqual({
        provider: "claude",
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
              revision: "v2026.2.8",
            },
            installedRoot: nativeMarketplace,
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
            root: pluginRoot,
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
            name: "sse-foreign",
            transport: "other",
            url: "https://mcp.example.com/sse",
            enabled: null,
          },
          {
            name: "stdio-foreign",
            transport: "other",
            url: null,
            enabled: null,
          },
        ],
        managedMcpServers: [],
      });
      expect(await commandLines(fixture.home)).toEqual([
        "--version",
        "plugin marketplace list --json",
        "plugin list --json",
        `plugin marketplace add ${localMarketplace} --scope user`,
        "plugin marketplace add https://github.com/rawr-ai/rawr-hq.git#v2026.2.8 --scope user --sparse .claude-plugin plugins/agents",
        "plugin marketplace remove rawr-hq --scope user",
        "plugin install cognition@rawr-hq --scope user",
        "plugin enable cognition@rawr-hq --scope user",
        "plugin uninstall cognition@rawr-hq --scope user",
        "mcp add --scope user --transport http new-bus http://127.0.0.1:8097/mcp",
        "mcp remove --scope user new-bus",
      ]);
      const environments = await lines(path.join(fixture.home, "env.log"));
      expect(new Set(environments)).toEqual(
        new Set([`${callerHome}|${codexHome}|${fixture.home}|set`])
      );
      expect(await readdir(callerHome)).toEqual([]);
      expect(await readdir(codexHome)).toEqual([]);
    });
  });

  it("normalizes native GitHub locators and unpinned Git sources", async () => {
    const fixture = await makeFixture();
    await writeProviderJson(fixture.home, "claude-marketplaces.json", [
      {
        name: "github-hq",
        source: "github",
        repo: "rawr-ai/rawr-hq",
        installLocation: path.join(fixture.home, "plugins", "marketplaces", "github-hq"),
      },
      {
        name: "github-ref-hq",
        source: "github",
        repo: "rawr-ai/rawr-hq",
        ref: "agent-content-v2",
        installLocation: path.join(fixture.home, "plugins", "marketplaces", "github-ref-hq"),
      },
      {
        name: "git-hq",
        source: "git",
        url: "https://github.com/rawr-ai/rawr-hq.git",
        installLocation: path.join(fixture.home, "plugins", "marketplaces", "git-hq"),
      },
    ]);
    await writeProviderJson(fixture.home, "claude-plugins.json", []);
    const session = await acquire(fixture);

    expect(await Effect.runPromise(session.inventory())).toEqual({
      provider: "claude",
      marketplaces: [
        {
          identity: "git-hq",
          source: {
            kind: "git",
            repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
            revision: null,
          },
          installedRoot: path.join(fixture.home, "plugins", "marketplaces", "git-hq"),
        },
        {
          identity: "github-hq",
          source: {
            kind: "git",
            repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
            revision: null,
          },
          installedRoot: path.join(fixture.home, "plugins", "marketplaces", "github-hq"),
        },
        {
          identity: "github-ref-hq",
          source: {
            kind: "git",
            repositoryUrl: "https://github.com/rawr-ai/rawr-hq.git",
            revision: "agent-content-v2",
          },
          installedRoot: path.join(fixture.home, "plugins", "marketplaces", "github-ref-hq"),
        },
      ],
      plugins: [],
      mcpServers: [],
      managedMcpServers: [],
    });
  });

  it("resolves <hostUserHome>/.claude strictly when CLAUDE_CONFIG_DIR != home, and keeps CLAUDE_CONFIG_DIR mode for profile .claude or explicit CLAUDE_CONFIG_DIR=~/.claude", async () => {
    const fixture = await makeFixture();
    const userHome = path.join(fixture.root, "user");
    const inheritedCodexHome = process.env.CODEX_HOME ?? "";
    const defaultClaudeHome = path.join(userHome, ".claude");
    const inheritedOverride = path.join(fixture.root, "inherited-config-dir");
    await mkdir(defaultClaudeHome, { recursive: true });
    await mkdir(inheritedOverride, { recursive: true });

    await withEnvironment(
      { HOME: path.join(fixture.root, "caller"), CLAUDE_CONFIG_DIR: inheritedOverride },
      async () => {
        const session = await Effect.runPromise(
          makeNodeClaudeNativeAgentProviderResource({
            command: fixture.command,
            hostUserHome: userHome,
          }).acquire({
            home: defaultClaudeHome,
            disposableRoot: fixture.root,
          })
        );
        await Effect.runPromise(session.installPlugin({ selector: "cognition@rawr-hq" }));
        await Effect.runPromise(
          session.addMcpServer({
            name: "agent-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
        );

        expect(
          await Bun.file(
            path.join(defaultClaudeHome, "plugins", "installed-cognition@rawr-hq.marker")
          ).exists()
        ).toBe(true);
        expect(await Bun.file(path.join(defaultClaudeHome, ".claude.json")).exists()).toBe(false);
        expect(JSON.parse(await readFile(path.join(userHome, ".claude.json"), "utf8"))).toEqual({
          mcpServers: {
            "agent-bus": {
              type: "http",
              url: "http://127.0.0.1:8096/mcp",
            },
          },
        });
        expect(
          JSON.parse(
            await readFile(path.join(defaultClaudeHome, ".habitat-host-mcp-ledger.json"), "utf8")
          )
        ).toEqual({
          schemaVersion: 1,
          servers: [
            {
              name: "agent-bus",
              url: "http://127.0.0.1:8096/mcp",
              ownerPluginId: "agent-bus",
            },
          ],
        });

        const observed = await Effect.runPromise(session.inventory());
        expect(observed.mcpServers).toEqual([
          {
            name: "agent-bus",
            transport: "http",
            url: "http://127.0.0.1:8096/mcp",
            enabled: null,
          },
        ]);
        expect(observed.managedMcpServers).toEqual([
          {
            name: "agent-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          },
        ]);

        const envEntries = await lines(path.join(defaultClaudeHome, "env.log"));
        expect(new Set(envEntries)).toEqual(
          new Set([`${userHome}|${inheritedCodexHome}|<unset>|set`])
        );

        // Post-remove ledger prune failure reports commandPhase: "command-returned" (Minor #1).
        await chmod(defaultClaudeHome, 0o555);
        try {
          const pruneFailed = await Effect.runPromiseExit(
            session.removeMcpServer({ name: "agent-bus" })
          );
          expect(failure(pruneFailed)).toMatchObject({
            operation: "mcp-remove",
            reason: "FilesystemFailed",
            commandPhase: "command-returned",
          });
        } finally {
          await chmod(defaultClaudeHome, 0o755);
        }

        // Now live entry is already absent; removeMcpServer prunes the orphan ledger record WITHOUT invoking native `mcp remove`!
        const commandsBeforeOrphanPrune = await commandLines(defaultClaudeHome);
        await Effect.runPromise(session.removeMcpServer({ name: "agent-bus" }));
        expect(await commandLines(defaultClaudeHome)).toEqual(commandsBeforeOrphanPrune);
        const afterPrune = await Effect.runPromise(session.inventory());
        expect(afterPrune.mcpServers).toEqual([]);
        expect(afterPrune.managedMcpServers).toEqual([]);
      }
    );

    // R3 Case 2: Profile directory named `.claude` (`<root>/profiles/work/.claude`, not `<hostUserHome>/.claude`)
    // keeps caller HOME untouched and uses `CLAUDE_CONFIG_DIR = profileClaudeHome` + `<profileClaudeHome>/.claude.json`!
    const callerHome = path.join(fixture.root, "caller-profile");
    const profileClaudeHome = path.join(fixture.root, "profiles", "work", ".claude");
    await mkdir(callerHome, { recursive: true });
    await mkdir(profileClaudeHome, { recursive: true });
    await withEnvironment({ HOME: callerHome }, async () => {
      const profileSession = await Effect.runPromise(
        makeNodeClaudeNativeAgentProviderResource({
          command: fixture.command,
          hostUserHome: userHome,
        }).acquire({
          home: profileClaudeHome,
        })
      );
      await Effect.runPromise(
        profileSession.addMcpServer({
          name: "profile-bus",
          url: "http://127.0.0.1:8098/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(await Bun.file(path.join(profileClaudeHome, ".claude.json")).exists()).toBe(true);
      expect(
        await Bun.file(path.join(path.dirname(profileClaudeHome), ".claude.json")).exists()
      ).toBe(false);
      expect(new Set(await lines(path.join(profileClaudeHome, "env.log")))).toEqual(
        new Set([`${callerHome}|${inheritedCodexHome}|${profileClaudeHome}|set`])
      );
    });

    // R3 Case 3: Explicit `CLAUDE_CONFIG_DIR === <hostUserHome>/.claude` preserves `CLAUDE_CONFIG_DIR`
    // and reads `<hostUserHome>/.claude/.claude.json` while keeping caller HOME untouched!
    await rm(path.join(userHome, ".claude.json"), { force: true });
    await rm(path.join(defaultClaudeHome, "env.log"), { force: true });
    await withEnvironment({ HOME: callerHome, CLAUDE_CONFIG_DIR: defaultClaudeHome }, async () => {
      const explicitSession = await Effect.runPromise(
        makeNodeClaudeNativeAgentProviderResource({
          command: fixture.command,
          hostUserHome: userHome,
        }).acquire({
          home: defaultClaudeHome,
        })
      );
      await Effect.runPromise(
        explicitSession.addMcpServer({
          name: "explicit-bus",
          url: "http://127.0.0.1:8099/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(await Bun.file(path.join(defaultClaudeHome, ".claude.json")).exists()).toBe(true);
      expect(await Bun.file(path.join(userHome, ".claude.json")).exists()).toBe(false);
      expect(new Set(await lines(path.join(defaultClaudeHome, "env.log")))).toEqual(
        new Set([`${callerHome}|${inheritedCodexHome}|${defaultClaudeHome}|set`])
      );
    });

    const rootLevelDotClaude = path.join(fixture.root, ".claude");
    await mkdir(rootLevelDotClaude, { recursive: true });
    const escapedDisposable = await Effect.runPromiseExit(
      makeNodeClaudeNativeAgentProviderResource({
        command: fixture.command,
        hostUserHome: fixture.root,
      }).acquire({
        home: rootLevelDotClaude,
        disposableRoot: fixture.root,
      })
    );
    expect(failure(escapedDisposable)).toMatchObject({
      operation: "acquire",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(String(failure(escapedDisposable)?.detail)).toContain("OutsideDisposableRoot");
    expect(await Bun.file(path.join(rootLevelDotClaude, "commands.log")).exists()).toBe(false);

    // M2: Symlinked `<userHome>/.claude -> T` resolves canonical `T` to `HOME = userHome`, `CLAUDE_CONFIG_DIR` unset, and `<userHome>/.claude.json`!
    const symlinkUserHome = path.join(fixture.root, "symlink-user");
    const dotfilesClaudeTarget = path.join(fixture.root, "dotfiles-claude");
    await mkdir(symlinkUserHome, { recursive: true });
    await mkdir(dotfilesClaudeTarget, { recursive: true });
    await symlink(dotfilesClaudeTarget, path.join(symlinkUserHome, ".claude"));
    await withEnvironment({ HOME: callerHome, CLAUDE_CONFIG_DIR: inheritedOverride }, async () => {
      const symlinkSession = await Effect.runPromise(
        makeNodeClaudeNativeAgentProviderResource({
          command: fixture.command,
          hostUserHome: symlinkUserHome,
        }).acquire({
          home: dotfilesClaudeTarget,
          disposableRoot: fixture.root,
        })
      );
      await Effect.runPromise(
        symlinkSession.addMcpServer({
          name: "dotfiles-bus",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(await Bun.file(path.join(dotfilesClaudeTarget, ".claude.json")).exists()).toBe(false);
      expect(
        JSON.parse(await readFile(path.join(symlinkUserHome, ".claude.json"), "utf8"))
      ).toEqual({
        mcpServers: {
          "dotfiles-bus": {
            type: "http",
            url: "http://127.0.0.1:8096/mcp",
          },
        },
      });
      expect(new Set(await lines(path.join(dotfilesClaudeTarget, "env.log")))).toEqual(
        new Set([`${symlinkUserHome}|${inheritedCodexHome}|<unset>|set`])
      );
      const symlinkObserved = await Effect.runPromise(symlinkSession.inventory());
      expect(symlinkObserved.mcpServers).toEqual([
        {
          name: "dotfiles-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: null,
        },
      ]);

      // S1: In split mode with symlinked `<symlinkUserHome>/.claude -> dotfilesClaudeTarget`, Claude records
      // `installPath` under `<symlinkUserHome>/.claude/plugins/cache/...`. `readPluginFiles` MUST normalize
      // ONLY that leading `<symlinkUserHome>/.claude` alias prefix to `dotfilesClaudeTarget` while still
      // failing closed with `Aliased` on escaping directory/file symlinks or unrelated symlinked roots!
      const realCachedPluginRoot = path.join(
        dotfilesClaudeTarget,
        "plugins",
        "cache",
        "rawr-hq",
        "cognition",
        "1.2.3"
      );
      const aliasedCachedPluginRoot = path.join(
        symlinkUserHome,
        ".claude",
        "plugins",
        "cache",
        "rawr-hq",
        "cognition",
        "1.2.3"
      );
      await mkdir(path.join(realCachedPluginRoot, ".claude-plugin"), { recursive: true });
      await mkdir(path.join(realCachedPluginRoot, "skills", "framing"), { recursive: true });
      await writeFile(
        path.join(realCachedPluginRoot, ".claude-plugin", "plugin.json"),
        '{"name":"cognition"}\n'
      );
      await writeFile(
        path.join(realCachedPluginRoot, "skills", "framing", "SKILL.md"),
        "# Framing Skill\n"
      );

      const outsideSecretDir = path.join(fixture.root, "outside-secret-plugin");
      await mkdir(outsideSecretDir, { recursive: true });
      await writeFile(path.join(outsideSecretDir, "SKILL.md"), "secret\n");

      const escapedDirParent = path.join(
        dotfilesClaudeTarget,
        "plugins",
        "cache",
        "rawr-hq",
        "escaped-dir"
      );
      await mkdir(escapedDirParent, { recursive: true });
      await symlink(outsideSecretDir, path.join(escapedDirParent, "1.0.0"));

      const escapedFileDir = path.join(
        dotfilesClaudeTarget,
        "plugins",
        "cache",
        "rawr-hq",
        "escaped-file",
        "1.0.0"
      );
      await mkdir(escapedFileDir, { recursive: true });
      await symlink(path.join(outsideSecretDir, "SKILL.md"), path.join(escapedFileDir, "SKILL.md"));

      const unrelatedSymlinkRoot = path.join(fixture.root, "unrelated-plugin-link");
      await symlink(realCachedPluginRoot, unrelatedSymlinkRoot);

      await writeProviderJson(dotfilesClaudeTarget, "claude-marketplaces.json", [
        {
          name: "rawr-hq",
          source: "github",
          repo: "rawr-ai/rawr-hq",
          ref: "v1.0.0",
          installLocation: path.join(
            symlinkUserHome,
            ".claude",
            "plugins",
            "marketplaces",
            "rawr-hq"
          ),
        },
      ]);
      await writeProviderJson(dotfilesClaudeTarget, "claude-plugins.json", [
        {
          id: "cognition@rawr-hq",
          version: "1.2.3",
          enabled: true,
          installPath: aliasedCachedPluginRoot,
        },
        {
          id: "escaped-dir@rawr-hq",
          version: "1.0.0",
          enabled: true,
          installPath: path.join(
            symlinkUserHome,
            ".claude",
            "plugins",
            "cache",
            "rawr-hq",
            "escaped-dir",
            "1.0.0"
          ),
        },
        {
          id: "escaped-file@rawr-hq",
          version: "1.0.0",
          enabled: true,
          installPath: path.join(
            symlinkUserHome,
            ".claude",
            "plugins",
            "cache",
            "rawr-hq",
            "escaped-file",
            "1.0.0"
          ),
        },
        {
          id: "unrelated-link@rawr-hq",
          version: "1.2.3",
          enabled: true,
          installPath: unrelatedSymlinkRoot,
        },
      ]);

      const readAliasedInstalled = await Effect.runPromise(
        symlinkSession.readPluginFiles({
          selector: "cognition@rawr-hq",
          files: [
            { relativePath: ".claude-plugin/plugin.json", maxBytes: 128 },
            { relativePath: "skills/framing/SKILL.md", maxBytes: 128 },
          ],
        })
      );
      expect(readAliasedInstalled.files).toHaveLength(2);
      expect(readAliasedInstalled.files[0]?.kind).toBe("Read");
      expect(readAliasedInstalled.files[1]?.kind).toBe("Read");
      if (readAliasedInstalled.files[1]?.kind !== "Read") {
        throw new Error("Expected Read observation for split-mode symlinked ~/.claude plugin");
      }
      expect(
        Buffer.from(readAliasedInstalled.files[1].contentBase64, "base64").toString("utf8")
      ).toBe("# Framing Skill\n");

      for (const [selector, relativePath] of [
        ["escaped-dir@rawr-hq", "SKILL.md"],
        ["escaped-file@rawr-hq", "SKILL.md"],
        ["unrelated-link@rawr-hq", ".claude-plugin/plugin.json"],
      ] as const) {
        const escapedReadExit = await Effect.runPromiseExit(
          symlinkSession.readPluginFiles({
            selector,
            files: [{ relativePath, maxBytes: 128 }],
          })
        );
        expect(failure(escapedReadExit)).toMatchObject({
          provider: "claude",
          operation: "plugin-files-read",
          reason: "Aliased",
          commandPhase: "not-started",
        });
      }

      // Post-`acquire` retargeting guard: if `<symlinkUserHome>/.claude` is retargeted to a second
      // canonical directory `dotfilesClaudeTarget2` after `acquire`, `readPluginFiles` MUST re-verify
      // `realPath(<symlinkUserHome>/.claude) === home` at read time and fail closed with `Aliased`
      // rather than blindly rewriting the `<symlinkUserHome>/.claude` prefix to `dotfilesClaudeTarget`!
      const dotfilesClaudeTarget2 = path.join(fixture.root, "dotfiles-claude-retargeted");
      await mkdir(
        path.join(
          dotfilesClaudeTarget2,
          "plugins",
          "cache",
          "rawr-hq",
          "cognition",
          "1.2.3",
          ".claude-plugin"
        ),
        { recursive: true }
      );
      await writeFile(
        path.join(
          dotfilesClaudeTarget2,
          "plugins",
          "cache",
          "rawr-hq",
          "cognition",
          "1.2.3",
          ".claude-plugin",
          "plugin.json"
        ),
        '{"name":"cognition"}\n'
      );
      await writeProviderJson(dotfilesClaudeTarget2, "claude-marketplaces.json", [
        {
          name: "rawr-hq",
          source: "github",
          repo: "rawr-ai/rawr-hq",
          ref: "v1.0.0",
          installLocation: path.join(
            symlinkUserHome,
            ".claude",
            "plugins",
            "marketplaces",
            "rawr-hq"
          ),
        },
      ]);
      await writeProviderJson(dotfilesClaudeTarget2, "claude-plugins.json", [
        {
          id: "cognition@rawr-hq",
          version: "1.2.3",
          enabled: true,
          installPath: aliasedCachedPluginRoot,
        },
      ]);
      await rm(path.join(symlinkUserHome, ".claude"));
      await symlink(dotfilesClaudeTarget2, path.join(symlinkUserHome, ".claude"));

      const retargetedReadExit = await withEnvironment(
        { FAKE_CLAUDE_ALLOW_RETARGETED_HOME: "1" },
        () =>
          Effect.runPromiseExit(
            symlinkSession.readPluginFiles({
              selector: "cognition@rawr-hq",
              files: [{ relativePath: ".claude-plugin/plugin.json", maxBytes: 128 }],
            })
          )
      );
      expect(failure(retargetedReadExit)).toMatchObject({
        provider: "claude",
        operation: "plugin-files-read",
        reason: "Aliased",
        commandPhase: "not-started",
      });
    });
  });

  it("M1: honors non-empty legacy <home>/.config.json precedence over .claude.json (including split mode) and fails closed only on untrimmed non-empty CLAUDE_CODE_CUSTOM_OAUTH_URL", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const legacyConfigPath = path.join(fixture.home, ".config.json");
    const primaryConfigPath = path.join(fixture.home, ".claude.json");

    // Non-empty `<home>/.config.json` wins over `.claude.json` for foreign collision detection and managed add/drift/remove.
    await writeProviderJson(fixture.home, ".claude.json", {
      mcpServers: {
        "ignored-primary": { type: "http", url: "http://127.0.0.1:8091/mcp" },
      },
    });
    await writeProviderJson(fixture.home, ".config.json", {
      mcpServers: {
        "foreign-legacy": { type: "http", url: "http://127.0.0.1:9000/mcp" },
      },
    });
    const fromLegacy = await Effect.runPromise(session.inventory());
    expect(fromLegacy.mcpServers).toEqual([
      {
        name: "foreign-legacy",
        transport: "http",
        url: "http://127.0.0.1:9000/mcp",
        enabled: null,
      },
    ]);
    const refusedLegacyCollision = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "foreign-legacy",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(refusedLegacyCollision)).toMatchObject({
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });

    await Effect.runPromise(
      session.addMcpServer({
        name: "legacy-managed",
        url: "http://127.0.0.1:8095/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    await Effect.runPromise(session.removeMcpServer({ name: "legacy-managed" }));
    await Effect.runPromise(
      session.addMcpServer({
        name: "legacy-managed",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(JSON.parse(await readFile(legacyConfigPath, "utf8"))).toEqual({
      mcpServers: {
        "foreign-legacy": { type: "http", url: "http://127.0.0.1:9000/mcp" },
        "legacy-managed": { type: "http", url: "http://127.0.0.1:8096/mcp" },
      },
    });
    // Primary `.claude.json` was untouched while `.config.json` was non-empty!
    expect(JSON.parse(await readFile(primaryConfigPath, "utf8"))).toEqual({
      mcpServers: {
        "ignored-primary": { type: "http", url: "http://127.0.0.1:8091/mcp" },
      },
    });
    await Effect.runPromise(session.removeMcpServer({ name: "legacy-managed" }));

    // A 0-byte `<home>/.config.json` falls through to `.claude.json`!
    await writeFile(legacyConfigPath, "");
    const fromPrimaryFallback = await Effect.runPromise(session.inventory());
    expect(fromPrimaryFallback.mcpServers).toEqual([
      {
        name: "ignored-primary",
        transport: "http",
        url: "http://127.0.0.1:8091/mcp",
        enabled: null,
      },
    ]);
    await rm(legacyConfigPath, { force: true });

    // Symlinked `<home>/.config.json` fails closed as Aliased!
    const outsideLegacy = path.join(fixture.root, "outside.config.json");
    await writeFile(outsideLegacy, "{}\n");
    await symlink(outsideLegacy, legacyConfigPath);
    const aliasedLegacy = await Effect.runPromiseExit(session.inventory());
    expect(failure(aliasedLegacy)).toMatchObject({
      operation: "inventory",
      reason: "Aliased",
      commandPhase: "not-started",
    });
    await rm(legacyConfigPath, { force: true });

    // Small 1: Explicit split-mode (`home = <splitUserHome>/.claude`, `claudeUserConfigRoot = splitUserHome`)
    // proves `<home>/.config.json` (NOT `<claudeUserConfigRoot>/.config.json`) takes precedence over `<splitUserHome>/.claude.json`!
    const splitUserHome = path.join(fixture.root, "split-legacy-user");
    const splitClaudeHome = path.join(splitUserHome, ".claude");
    await mkdir(splitClaudeHome, { recursive: true });
    // Put a decoy `.config.json` in `splitUserHome` to prove `<claudeUserConfigRoot>/.config.json` is NEVER read!
    await writeProviderJson(splitUserHome, ".config.json", {
      mcpServers: {
        "wrong-root-decoy": { type: "http", url: "http://127.0.0.1:9999/mcp" },
      },
    });
    await writeProviderJson(splitUserHome, ".claude.json", {
      mcpServers: {
        "primary-only": { type: "http", url: "http://127.0.0.1:8091/mcp" },
        "repointed-in-legacy": { type: "http", url: "http://127.0.0.1:8096/mcp" },
      },
    });
    await writeProviderJson(splitClaudeHome, ".config.json", {
      mcpServers: {
        "split-legacy-foreign": { type: "http", url: "http://127.0.0.1:9001/mcp" },
        "repointed-in-legacy": { type: "http", url: "http://127.0.0.1:9002/mcp" },
      },
    });
    await writeProviderJson(splitClaudeHome, ".habitat-host-mcp-ledger.json", {
      schemaVersion: 1,
      servers: [
        {
          name: "repointed-in-legacy",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    });
    await withEnvironment({ HOME: path.join(fixture.root, "caller-split") }, async () => {
      const splitSession = await Effect.runPromise(
        makeNodeClaudeNativeAgentProviderResource({
          command: fixture.command,
          hostUserHome: splitUserHome,
        }).acquire({
          home: splitClaudeHome,
          disposableRoot: fixture.root,
        })
      );
      const splitObserved = await Effect.runPromise(splitSession.inventory());
      expect(splitObserved.mcpServers).toEqual([
        {
          name: "repointed-in-legacy",
          transport: "http",
          url: "http://127.0.0.1:9002/mcp",
          enabled: null,
        },
        {
          name: "split-legacy-foreign",
          transport: "http",
          url: "http://127.0.0.1:9001/mcp",
          enabled: null,
        },
      ]);

      const splitAddRefused = await Effect.runPromiseExit(
        splitSession.addMcpServer({
          name: "split-legacy-foreign",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      expect(failure(splitAddRefused)).toMatchObject({
        operation: "mcp-add",
        reason: "InvalidInput",
        commandPhase: "not-started",
      });

      const splitRemoveRefused = await Effect.runPromiseExit(
        splitSession.removeMcpServer({ name: "repointed-in-legacy" })
      );
      expect(failure(splitRemoveRefused)).toMatchObject({
        operation: "mcp-remove",
        reason: "InvalidInput",
        commandPhase: "not-started",
      });
    });

    // Small 2: Untrimmed non-empty `CLAUDE_CODE_CUSTOM_OAUTH_URL` (including whitespace `" "`) fails closed,
    // while `USE_STAGING_OAUTH` and `USE_LOCAL_OAUTH` are allowed!
    for (const oauthUrl of [" ", "https://oauth.example.com"] as const) {
      await withEnvironment({ CLAUDE_CODE_CUSTOM_OAUTH_URL: oauthUrl }, async () => {
        const pluginOnlyOk = await Effect.runPromise(
          session.inventory({ observeMcpServers: false })
        );
        expect(pluginOnlyOk.mcpServers).toEqual([]);

        const mcpObsFailed = await Effect.runPromiseExit(
          session.inventory({ observeMcpServers: true })
        );
        expect(failure(mcpObsFailed)).toMatchObject({
          operation: "inventory",
          reason: "InvalidInput",
          commandPhase: "not-started",
        });

        const mcpAddFailed = await Effect.runPromiseExit(
          session.addMcpServer({
            name: "oauth-bus",
            url: "http://127.0.0.1:8096/mcp",
            ownerPluginId: "agent-bus",
          })
        );
        expect(failure(mcpAddFailed)).toMatchObject({
          operation: "mcp-add",
          reason: "InvalidInput",
          commandPhase: "not-started",
        });

        const mcpRemoveFailed = await Effect.runPromiseExit(
          session.removeMcpServer({ name: "oauth-bus" })
        );
        expect(failure(mcpRemoveFailed)).toMatchObject({
          operation: "mcp-remove",
          reason: "InvalidInput",
          commandPhase: "not-started",
        });
      });
    }

    await withEnvironment({ USE_STAGING_OAUTH: "1", USE_LOCAL_OAUTH: "1" }, async () => {
      const allowedObs = await Effect.runPromise(session.inventory({ observeMcpServers: true }));
      expect(allowedObs.mcpServers).toEqual([
        {
          name: "ignored-primary",
          transport: "http",
          url: "http://127.0.0.1:8091/mcp",
          enabled: null,
        },
      ]);
      await Effect.runPromise(
        session.addMcpServer({
          name: "staging-env-allowed",
          url: "http://127.0.0.1:8097/mcp",
          ownerPluginId: "agent-bus",
        })
      );
      await Effect.runPromise(session.removeMcpServer({ name: "staging-env-allowed" }));
    });
  });

  it("covers full real-provider R2 failure matrix, B3 port upgrade, and rollback write-error surfacing", {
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
    expect(
      (await readdir(notStartedFixture.home)).filter((entry) => entry.includes(".tmp-"))
    ).toEqual([]);

    // 2. started / timeout failure where config was NOT written rolls back write-ahead ledger.
    const timeoutFixture = await makeFixture();
    const timedOutExit = await Effect.runPromise(
      Effect.gen(function* () {
        const session = yield* makeClaudeEffectPlatformNodeProvider({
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
          "mcp add --scope user --transport http hang-bus http://127.0.0.1:8096/mcp"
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
        await readFile(path.join(timeoutFixture.home, ".habitat-host-mcp-ledger.json"), "utf8")
      )
    ).toEqual({ schemaVersion: 1, servers: [] });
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

    // 4. Live config re-read fails after `mcp-add` fails -> ledger MUST keep write-ahead entry!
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
    await writeProviderJson(matrixFixture.home, ".claude.json", { mcpServers: {} });
    await Effect.runPromise(matrixSession.removeMcpServer({ name: "corrupt-on-fail-bus" }));

    // 5. Restoring a non-empty previous ledger + B3 port upgrade (:8095 -> :8096) + foreign :9000 refusal!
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

    // B3 port upgrade (:8095 -> :8096) via removeMcpServer + addMcpServer:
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
      enabled: null,
    });
    expect(upgradedInventory.managedMcpServers).toContainEqual({
      name: "agent-bus",
      url: "http://127.0.0.1:8096/mcp",
      ownerPluginId: "agent-bus",
    });

    // Foreign :9000 live entry refuses direct `addMcpServer(:8096)` without overwriting!
    await writeProviderJson(matrixFixture.home, ".claude.json", {
      mcpServers: {
        "agent-bus": { type: "http", url: "http://127.0.0.1:9000/mcp" },
        "other-bus": { type: "http", url: "http://127.0.0.1:8099/mcp" },
      },
    });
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

    // 6. Minor Fix #1: Rollback write failure surfaces combined detail on the returned failure!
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
    const outsideProtected = path.join(fixture.root, "outside-claude-protected");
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

  it("rolls back write-ahead ledger entries on failed mcp-add and refuses unmanaged live MCP overwrites or removals", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);

    // R2: failed native `mcp add` rolls back write-ahead ledger entry so no phantom ownership remains.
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
    const afterFailedAdd = await Effect.runPromise(session.inventory());
    expect(afterFailedAdd.managedMcpServers).toEqual([]);
    expect(afterFailedAdd.mcpServers).toEqual([]);

    // R2 + R1.3: unmanaged live entry refuses both `addMcpServer` and `removeMcpServer` before touching native CLI!
    await writeProviderJson(fixture.home, ".claude.json", {
      mcpServers: {
        "agent-bus": {
          type: "http",
          url: "http://127.0.0.1:9000/mcp",
        },
      },
    });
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
    const commandsBeforeGuards = await commandLines(fixture.home);
    const refusedAdd = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "agent-bus",
        url: "http://127.0.0.1:8096/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(refusedAdd)).toMatchObject({
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    const refusedRemove = await Effect.runPromiseExit(
      session.removeMcpServer({ name: "agent-bus" })
    );
    expect(failure(refusedRemove)).toMatchObject({
      operation: "mcp-remove",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(String(failure(refusedRemove)?.detail)).toContain(
      "Refusing to remove unmanaged MCP server"
    );
    expect(await commandLines(fixture.home)).toEqual(commandsBeforeGuards);
  });

  it("skips .claude.json when MCP observation is disabled and normalizes malformed or >4 MiB foreign entries permissively", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);

    await writeFile(path.join(fixture.home, ".claude.json"), "{broken-while-claude-writes\n");
    const skippedBroken = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(skippedBroken.mcpServers).toEqual([]);
    expect(skippedBroken.managedMcpServers).toEqual([]);

    const fiveMiBPadding = "x".repeat(5 * 1_024 * 1_024);
    const oversizedKey = "k".repeat(300);
    const oversizedUrl = `http://127.0.0.1:8096/${"u".repeat(5_000)}`;
    await writeProviderJson(fixture.home, ".claude.json", {
      largeHistoryBlob: fiveMiBPadding,
      mcpServers: {
        "broken-http": { type: "http" },
        "oversized-url": { type: "http", url: oversizedUrl },
        "non-bool-enabled": {
          type: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: "yes",
        },
        "non-object": "legacy-string",
        [oversizedKey]: { type: "http", url: "http://127.0.0.1:8099/mcp" },
      },
    });

    const skippedLarge = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(skippedLarge.mcpServers).toEqual([]);

    const permissive = await Effect.runPromise(session.inventory({ observeMcpServers: true }));
    expect(permissive.mcpServers).toEqual([
      {
        name: "broken-http",
        transport: "other",
        url: null,
        enabled: null,
      },
      {
        name: "non-bool-enabled",
        transport: "http",
        url: "http://127.0.0.1:8096/mcp",
        enabled: null,
      },
      {
        name: "non-object",
        transport: "other",
        url: null,
        enabled: null,
      },
      {
        name: "oversized-url",
        transport: "other",
        url: null,
        enabled: null,
      },
    ]);

    // When the home's managed MCP ledger is non-empty, inventory still reads .claude.json even if observeMcpServers is false.
    await writeProviderJson(fixture.home, ".habitat-host-mcp-ledger.json", {
      schemaVersion: 1,
      servers: [
        {
          name: "non-bool-enabled",
          url: "http://127.0.0.1:8096/mcp",
          ownerPluginId: "agent-bus",
        },
      ],
    });
    const ledgerTriggered = await Effect.runPromise(
      session.inventory({ observeMcpServers: false })
    );
    expect(ledgerTriggered.managedMcpServers).toHaveLength(1);
    expect(ledgerTriggered.mcpServers.map((entry) => entry.name)).toContain("non-bool-enabled");

    // Minor #2: When relevantOwnerPluginIds excludes the ledger entry's ownerPluginId, .claude.json is skipped even if broken!
    await writeFile(path.join(fixture.home, ".claude.json"), "{broken-again\n");
    const skippedIrrelevantOwner = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, relevantOwnerPluginIds: ["docs"] })
    );
    expect(skippedIrrelevantOwner.mcpServers).toEqual([]);
    expect(skippedIrrelevantOwner.managedMcpServers).toHaveLength(1);

    // Minor #4: Transient mid-write truncation recovers on retry before failing!
    const claudeJsonPath = path.join(fixture.home, ".claude.json");
    await writeFile(claudeJsonPath, "{mid-write-truncated");
    const repairTimer = setTimeout(() => {
      void writeFile(
        claudeJsonPath,
        '{"mcpServers":{"retry-bus":{"type":"http","url":"http://127.0.0.1:8096/mcp"}}}\n'
      );
    }, 15);
    try {
      const recovered = await Effect.runPromise(session.inventory({ observeMcpServers: true }));
      expect(recovered.mcpServers).toEqual([
        {
          name: "retry-bus",
          transport: "http",
          url: "http://127.0.0.1:8096/mcp",
          enabled: null,
        },
      ]);
    } finally {
      clearTimeout(repairTimer);
    }

    // Minor #4: > 64 MiB .claude.json fails closed with LimitExceeded!
    await writeFile(claudeJsonPath, "{}");
    await truncate(claudeJsonPath, 64 * 1_024 * 1_024 + 1);
    try {
      const oversizedExit = await Effect.runPromiseExit(
        session.inventory({ observeMcpServers: true })
      );
      expect(failure(oversizedExit)).toMatchObject({
        operation: "inventory",
        reason: "LimitExceeded",
        commandPhase: "not-started",
      });
    } finally {
      await rm(claudeJsonPath, { force: true });
    }
  });

  it("rejects malformed and contradictory native inventory", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    await writeProviderJson(fixture.home, "claude-marketplaces.json", {});
    const invalidShape = await Effect.runPromiseExit(session.inventory());
    expect(failure(invalidShape)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    await writeProviderJson(fixture.home, "claude-marketplaces.json", []);
    await writeProviderJson(fixture.home, "claude-plugins.json", [
      { id: "not-a-selector", enabled: true },
    ]);
    const invalidSelector = await Effect.runPromiseExit(session.inventory());
    expect(failure(invalidSelector)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    await writeProviderJson(fixture.home, "claude-marketplaces.json", [
      { name: "missing-repository", source: "github" },
    ]);
    await writeProviderJson(fixture.home, "claude-plugins.json", []);
    const missingRepository = await Effect.runPromiseExit(session.inventory());
    expect(failure(missingRepository)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    await writeProviderJson(fixture.home, "claude-marketplaces.json", [
      { name: "unsupported-source", source: "registry" },
    ]);
    const unsupportedSource = await Effect.runPromiseExit(session.inventory());
    expect(failure(unsupportedSource)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });

    await writeProviderJson(fixture.home, "claude-marketplaces.json", []);
    await writeFile(path.join(fixture.home, ".claude.json"), "{broken\n");
    const brokenClaudeJson = await Effect.runPromiseExit(session.inventory());
    expect(failure(brokenClaudeJson)).toMatchObject({
      reason: "InvalidJson",
      commandPhase: "not-started",
    });

    await writeProviderJson(fixture.home, ".claude.json", {
      mcpServers: "not-an-object",
    });
    const nonObjectMcpServers = await Effect.runPromiseExit(session.inventory());
    expect(failure(nonObjectMcpServers)).toMatchObject({
      reason: "ProtocolFailed",
      commandPhase: "not-started",
    });

    await rm(path.join(fixture.home, ".claude.json"));
    const outsideJson = path.join(fixture.root, "outside.claude.json");
    await writeFile(outsideJson, "{}\n");
    await symlink(outsideJson, path.join(fixture.home, ".claude.json"));
    const aliasedClaudeJson = await Effect.runPromiseExit(session.inventory());
    expect(failure(aliasedClaudeJson)).toMatchObject({
      reason: "Aliased",
      commandPhase: "not-started",
    });
  });

  it("maps native Claude command failures to ordinary execution phases", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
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

  it("observes Claude runtime declarations from the active readFromFolder in the provider home", async () => {
    const fixture = await makeFixture();
    const cache = path.join(fixture.home, "cached-plugin");
    const active = path.join(fixture.home, "marketplace", "active-plugin");
    const external = path.join(fixture.root, "active-plugin");
    for (const [root, manifest, skill] of [
      [cache, "cached", "stale"],
      [active, "actual", "current"],
      [external, "external", "outside"],
    ] as const) {
      await mkdir(path.join(root, ".claude-plugin"), { recursive: true });
      await mkdir(path.join(root, "skills", skill), { recursive: true });
      await writeFile(
        path.join(root, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: manifest })
      );
      await writeFile(
        path.join(root, "skills", skill, "SKILL.md"),
        `---\nname: ${skill}\ndescription: Fixture.\n---\n`
      );
    }
    const references = path.join(cache, "skills", "stale", "references");
    const script = path.join(cache, "hooks", "scripts", "start.ts");
    // Ignored trees can contain files that otherwise look like runtime declarations.
    for (const name of ["node_modules", ".git"]) {
      await mkdir(path.join(references, name), { recursive: true });
      await writeFile(path.join(references, name, "SKILL.md"), "ignored fixture");
    }
    await writeFile(path.join(references, "guide.md"), "A readable skill guide.");
    await mkdir(path.dirname(script), { recursive: true });
    await writeFile(script, "export {};\n");
    await writeFile(
      path.join(cache, "hooks", "hooks.json"),
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: "command", command: "fixture-default" }] }] },
      })
    );
    await writeProviderJson(fixture.home, "claude-plugins.json", [
      {
        id: "cached@rawr-hq",
        version: "1.2.3",
        enabled: false,
        installPath: cache,
        scope: "future-scope",
      },
      {
        id: "catalog-name@rawr-hq",
        version: "1.2.3",
        enabled: true,
        installPath: cache,
        readFromFolder: active,
      },
      {
        id: "external@rawr-hq",
        version: "1.2.3",
        enabled: true,
        installPath: cache,
        scope: "project",
        readFromFolder: external,
      },
    ]);
    const session = await acquire(fixture);
    const options = { observeMcpServers: false };
    const externalRegistration = {
      selector: "external@rawr-hq",
      installed: true,
      enabled: true,
      version: "1.2.3",
      root: cache,
      scope: "project",
    };
    const ordinary = await Effect.runPromise(session.inventory(options));
    expect(ordinary.runtimeCapabilitiesScope).toBeUndefined();
    expect(ordinary.plugins[0]?.runtime).toBeUndefined();
    expect(ordinary.plugins.find(({ name }) => name === "external")).toMatchObject(
      externalRegistration
    );

    const observed = await Effect.runPromise(
      session.inventory({ ...options, observeRuntimeCapabilities: true })
    );
    expect(observed.runtimeCapabilitiesScope).toBe("provider-home");
    const catalog = observed.plugins.find(({ name }) => name === "catalog-name");
    expect(catalog).toMatchObject({
      selector: "catalog-name@rawr-hq",
      root: cache,
      runtime: { capabilities: [{ surface: "skill", name: "actual:current" }] },
    });
    expect(catalog).not.toHaveProperty("scope");
    const cached = observed.plugins.find(({ name }) => name === "cached");
    expect(cached).toMatchObject({
      enabled: false,
      runtime: {
        unobserved: [],
        capabilities: [
          { surface: "hook-loader", name: "cached" },
          { surface: "skill", name: "cached:stale" },
        ],
        hooks: [
          {
            event: "SessionStart",
            matcher: null,
            actionDigest: new Bun.CryptoHasher("sha256").update("fixture-default").digest("hex"),
          },
        ],
      },
    });
    expect(cached).not.toHaveProperty("scope");
    const outside = observed.plugins.find(({ name }) => name === "external");
    expect(outside).toMatchObject(externalRegistration);
    expect(outside?.runtime?.capabilities).toEqual([]);
    expect(outside?.runtime?.unobserved).toContain(
      "Installed plugin root is unavailable (Aliased)"
    );
    await writeFile(path.join(path.dirname(script), "bundle.mcpb"), "fixture bundle");
    const withArtifact = await Effect.runPromise(
      session.inventory({ ...options, observeRuntimeCapabilities: true })
    );
    expect(withArtifact.plugins.find(({ name }) => name === "cached")?.runtime?.unobserved).toEqual(
      ["Unobserved plugin effects in hooks/scripts/bundle.mcpb"]
    );
  });

  it("compares complete installed payloads while ignoring Claude's native process markers", async () => {
    const fixture = await makeFixture();
    const root = path.join(fixture.home, "plugins", "cache", "rawr-hq", "example", "1.0.0");
    const lockDirectory = path.join(root, ".in_use");
    await mkdir(lockDirectory, { recursive: true });
    await mkdir(path.join(root, "scripts"));
    const executable = path.join(root, "scripts", "run");
    await writeFile(executable, "run", { mode: 0o755 });
    await writeFile(path.join(lockDirectory, "12345"), "");
    await writeProviderJson(fixture.home, "claude-plugins.json", [
      { id: "example@rawr-hq", version: "1.0.0", enabled: true, installPath: root },
    ]);
    const session = await acquire(fixture);
    const read = () =>
      Effect.runPromise(
        session.readPluginFiles({
          selector: "example@rawr-hq",
          verifyCompleteTree: true,
          files: [{ relativePath: "scripts/run", maxBytes: 3, mode: "0755" }],
        })
      );
    expect((await read()).completeTreeMatches).toBe(true);
    const markerName = "12346.tmp.0123abcd";
    const marker = path.join(lockDirectory, markerName);
    const markerContents = JSON.stringify({ pid: 12346, procStart: 123456789 });
    await writeFile(marker, markerContents);
    expect((await read()).completeTreeMatches).toBe(true);

    for (const name of [
      "retired-reference.md",
      "pid.tmp.0123abcd",
      "0.tmp.0123abcd",
      "-12346.tmp.0123abcd",
      "12346.tmp.0123abc",
      "12346.tmp.0123abcde",
      "12346.tmp.0123abcg",
      "12346.tmp.0123ABCE",
      "12346.tmp",
      "12346.log",
    ]) {
      const unexpected = path.join(lockDirectory, name);
      await writeFile(unexpected, markerContents);
      expect((await read()).completeTreeMatches, name).toBe(false);
      await rm(unexpected);
    }
    const markerLookalike = path.join(lockDirectory, "12347.tmp.0123abcd");
    await mkdir(markerLookalike);
    expect((await read()).completeTreeMatches).toBe(false);
    await rm(markerLookalike, { recursive: true });
    await symlink(marker, markerLookalike);
    expect((await read()).completeTreeMatches).toBe(false);
    await rm(markerLookalike);

    const misplacedMarker = path.join(root, markerName);
    await writeFile(misplacedMarker, markerContents);
    expect((await read()).completeTreeMatches).toBe(false);
    await rm(misplacedMarker);
    const nestedLockDirectory = path.join(root, "scripts", ".in_use");
    await mkdir(nestedLockDirectory);
    await writeFile(path.join(nestedLockDirectory, markerName), markerContents);
    expect((await read()).completeTreeMatches).toBe(false);
    await rm(nestedLockDirectory, { recursive: true });

    await writeFile(path.join(root, "scripts", "retired.md"), "stale");
    expect((await read()).completeTreeMatches).toBe(false);
    await rm(path.join(root, "scripts", "retired.md"));
    await writeFile(executable, "new");
    expect((await read()).files).toMatchObject([
      { kind: "Read", contentBase64: Buffer.from("new").toString("base64") },
    ]);
    await chmod(executable, 0o655);
    expect((await read()).completeTreeMatches).toBe(false);
  });

  it("reads many plugins' files against one native listing regardless of plugin count", async () => {
    const listingsFor = async (count: number) => {
      const fixture = await makeFixture();
      const names = Array.from({ length: count }, (_, index) => `member-${index}`);
      const roots = new Map<string, string>();
      for (const name of names) {
        const root = path.join(fixture.home, "plugins", "cache", "rawr-hq", name, "1.0.0");
        roots.set(name, root);
        await mkdir(path.join(root, ".claude-plugin"), { recursive: true });
        await writeFile(path.join(root, ".claude-plugin", "plugin.json"), `{"name":"${name}"}\n`);
      }
      await writeProviderJson(
        fixture.home,
        "claude-plugins.json",
        names.map((name) => ({
          id: `${name}@rawr-hq`,
          version: "1.0.0",
          enabled: true,
          installPath: roots.get(name),
        }))
      );
      const session = await acquire(fixture);
      const observed = await Effect.runPromise(
        session.readPluginFileBatches({
          plugins: [
            ...names.map((name) => ({
              selector: `${name}@rawr-hq`,
              files: [{ relativePath: ".claude-plugin/plugin.json", maxBytes: 128 }],
            })),
            {
              selector: "absent@rawr-hq",
              files: [{ relativePath: ".claude-plugin/plugin.json", maxBytes: 128 }],
            },
          ],
        })
      );
      return { names, observed, commands: await commandLines(fixture.home) };
    };

    const one = await listingsFor(1);
    const many = await listingsFor(13);

    expect(one.commands).toEqual(["plugin marketplace list --json", "plugin list --json"]);
    expect(many.commands).toEqual(one.commands);
    expect(many.observed.plugins).toHaveLength(14);
    for (const [index, name] of many.names.entries()) {
      const outcome = many.observed.plugins[index];
      if (outcome?.kind !== "Observed") throw new Error(`Expected ${name} to be observed`);
      expect(outcome.observation.selector).toBe(`${name}@rawr-hq`);
      const file = outcome.observation.files[0];
      if (file?.kind !== "Read") throw new Error(`Expected ${name} bytes`);
      expect(Buffer.from(file.contentBase64, "base64").toString("utf8")).toBe(
        `{"name":"${name}"}\n`
      );
    }
    // A plugin missing from the listing fails alone; the rest keep their exact bytes.
    expect(many.observed.plugins[13]).toMatchObject({
      kind: "Unavailable",
      selector: "absent@rawr-hq",
      reason: "Missing",
    });
  });

  it("reads only one selected bounded native package batch per inventory pair", async () => {
    const fixture = await makeFixture();
    const pluginRoot = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition", "1.2.3");
    await mkdir(path.join(pluginRoot, ".claude-plugin"), { recursive: true });
    await mkdir(path.join(pluginRoot, "skills", "state-machine-design", "references"), {
      recursive: true,
    });
    await writeFile(
      path.join(pluginRoot, ".claude-plugin", "plugin.json"),
      '{"name":"cognition"}\n'
    );
    await writeFile(
      path.join(pluginRoot, "skills", "state-machine-design", "references", "guide.md"),
      "state machine guide\n"
    );
    await writeProviderJson(fixture.home, "claude-plugins.json", [
      {
        id: "cognition@rawr-hq",
        version: "1.2.3",
        enabled: true,
        installPath: pluginRoot,
      },
    ]);
    const session = await acquire(fixture);
    const batch = await Effect.runPromise(
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: [
          { relativePath: ".claude-plugin/plugin.json", maxBytes: 128 },
          {
            relativePath: "skills/state-machine-design/references/guide.md",
            maxBytes: 128,
          },
        ],
      })
    );
    const guide = batch.files[1];
    expect(guide?.kind).toBe("Read");
    if (guide?.kind !== "Read") throw new Error("Expected the selected guide observation");
    expect(Buffer.from(guide.contentBase64, "base64").toString("utf8")).toBe(
      "state machine guide\n"
    );
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);

    const bounded = await Effect.runPromise(
      session.readPluginFiles({
        selector: "cognition@rawr-hq",
        files: [
          {
            relativePath: "skills/state-machine-design/references/guide.md",
            maxBytes: 1,
          },
        ],
      })
    );
    expect(bounded.files).toEqual([
      { kind: "TooLarge", relativePath: "skills/state-machine-design/references/guide.md" },
    ]);
  });

  it("exposes enablement and scoped update without disable, config, or generic execution", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const badMcp = await Effect.runPromiseExit(
      session.addMcpServer({
        name: "agent-bus",
        url: "https://mcp.example.com/mcp",
        ownerPluginId: "agent-bus",
      })
    );
    expect(failure(badMcp)).toMatchObject({
      operation: "mcp-add",
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(await Bun.file(path.join(fixture.home, "commands.log")).exists()).toBe(false);
    expect(Object.keys(session).sort()).toEqual([
      "addMarketplace",
      "addMcpServer",
      "enablePlugin",
      "home",
      "inspectMarketplaceAdd",
      "inspectPluginUpdates",
      "installPlugin",
      "inventory",
      "probe",
      "provider",
      "readPluginFileBatches",
      "readPluginFiles",
      "removeMarketplace",
      "removeMcpServer",
      "removePlugin",
      "updatePlugin",
    ]);
  });

  it("inspects and rotates an admitted pinned user marketplace ref while preserving unrelated settings and keeping absent/desired parity", async () => {
    const fixture = await makeFixture();
    await writeFile(fixture.command, fakeClaudeMarketplaceRefScript(), { mode: 0o755 });
    await chmod(fixture.command, 0o755);
    const url = "https://example.invalid/owner/market.git";
    const sparsePaths = [".agents/plugins", ".claude-plugin", "plugins/agents"] as const;
    const desired = { kind: "git" as const, repositoryUrl: url, revision: "v12", sparsePaths };
    const session = await Effect.runPromise(
      makeNodeClaudeNativeAgentProviderResource({
        command: fixture.command,
        managedSettingsRoot: null,
      }).acquire({ home: fixture.home })
    );

    // 1. Absent settings.json -> OrdinaryAdd with zero writes, guarded add executes cleanly.
    const absentPlan = await Effect.runPromise(
      session.inspectMarketplaceAdd!({ identity: "test-market", source: desired })
    );
    expect(absentPlan.kind).toBe("OrdinaryAdd");
    expect(absentPlan.policyVisibilityNote).toContain("native Claude enforces effective policy");
    expect(await Bun.file(path.join(fixture.home, "settings.json")).exists()).toBe(false);
    await Effect.runPromise(session.addMarketplace(desired, { identity: "test-market" }));
    expect(await commandLines(fixture.home)).toEqual([
      `plugin marketplace add ${url}#v12 --scope user --sparse .agents/plugins .claude-plugin plugins/agents`,
    ]);

    // 2. Admitted v11 -> v12 rotation: inspect is read-only, apply edits only source.ref and preserves unrelated settings.
    await mkdir(path.join(fixture.home, "plugins"), { recursive: true });
    await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
      "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
      "other-market": { source: { source: "directory", path: "/tmp/other" } },
    });
    const initialSettings = {
      theme: "dark",
      enabledPlugins: { "keep@test-market": true, "other@other-market": true },
      extraKnownMarketplaces: {
        "test-market": {
          source: { source: "git", url, ref: "v11", sparsePaths },
        },
        "other-market": {
          autoUpdate: false,
          source: { source: "directory", path: "/tmp/other" },
        },
      },
    };
    await writeProviderJson(fixture.home, "settings.json", initialSettings);
    const beforeBytes = await readFile(path.join(fixture.home, "settings.json"), "utf8");

    const rotatePlan = await Effect.runPromise(
      session.inspectMarketplaceAdd!({
        identity: "test-market",
        source: desired,
        authorizedPreviousRevision: "v11",
      })
    );
    expect(rotatePlan).toMatchObject({ kind: "RotatePinnedUserRef", previousRevision: "v11" });
    expect(await readFile(path.join(fixture.home, "settings.json"), "utf8")).toBe(beforeBytes);

    await Effect.runPromise(
      session.addMarketplace(desired, {
        identity: "test-market",
        authorizedPreviousRevision: "v11",
      })
    );
    expect(JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))).toEqual({
      ...initialSettings,
      extraKnownMarketplaces: {
        ...initialSettings.extraKnownMarketplaces,
        "test-market": {
          source: { source: "git", url, ref: "v12", sparsePaths },
        },
      },
    });
    expect(
      JSON.parse(
        await readFile(path.join(fixture.home, "plugins", "known_marketplaces.json"), "utf8")
      )["test-market"].source.ref
    ).toBe("v12");

    // 3. Crash-retry / already-desired parity: settings already has v12 while registry still has v11 -> OrdinaryAdd, no settings edit.
    await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
      "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
    });
    const desiredText = await readFile(path.join(fixture.home, "settings.json"), "utf8");
    const retryPlan = await Effect.runPromise(
      session.inspectMarketplaceAdd!({
        identity: "test-market",
        source: desired,
        authorizedPreviousRevision: "v11",
      })
    );
    expect(retryPlan.kind).toBe("OrdinaryAdd");
    await Effect.runPromise(
      session.addMarketplace(desired, {
        identity: "test-market",
        authorizedPreviousRevision: "v11",
      })
    );
    expect(await readFile(path.join(fixture.home, "settings.json"), "utf8")).toBe(desiredText);
    expect(
      JSON.parse(
        await readFile(path.join(fixture.home, "plugins", "known_marketplaces.json"), "utf8")
      )["test-market"].source.ref
    ).toBe("v12");
  });

  it("blocks genuine declaration, registry, ownership, and managed policy conflicts without mutating settings or invoking Claude", async () => {
    const fixture = await makeFixture();
    await writeFile(fixture.command, fakeClaudeMarketplaceRefScript(), { mode: 0o755 });
    await chmod(fixture.command, 0o755);
    const managedRoot = path.join(fixture.root, "managed");
    await mkdir(managedRoot);
    const url = "https://example.invalid/owner/market.git";
    const sparsePaths = [".agents/plugins", ".claude-plugin", "plugins/agents"] as const;
    const desired = { kind: "git" as const, repositoryUrl: url, revision: "v12", sparsePaths };
    const session = await Effect.runPromise(
      makeNodeClaudeNativeAgentProviderResource({
        command: fixture.command,
        managedSettingsRoot: managedRoot,
      }).acquire({ home: fixture.home })
    );
    await mkdir(path.join(fixture.home, "plugins"), { recursive: true });

    const assertBlocked = async (
      authorizedPreviousRevision: string | undefined,
      expectedText: string
    ) => {
      const plan = await Effect.runPromise(
        session.inspectMarketplaceAdd!({
          identity: "custom-market",
          source: desired,
          ...(authorizedPreviousRevision === undefined ? {} : { authorizedPreviousRevision }),
        })
      );
      expect(plan.kind).toBe("Blocked");
      if (plan.kind === "Blocked") expect(plan.detail).toContain(expectedText);

      const exit = await Effect.runPromiseExit(
        session.addMarketplace(desired, {
          identity: "custom-market",
          ...(authorizedPreviousRevision === undefined ? {} : { authorizedPreviousRevision }),
        })
      );
      expect(failure(exit)).toMatchObject({
        operation: "marketplace-add",
        reason: "InvalidInput",
        commandPhase: "not-started",
      });
      expect(await Bun.file(path.join(fixture.home, "commands.log")).exists()).toBe(false);
    };

    // Unknown old pin
    await writeProviderJson(fixture.home, "settings.json", {
      extraKnownMarketplaces: {
        "custom-market": { source: { source: "git", url, ref: "v9", sparsePaths } },
      },
    });
    await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
      "custom-market": { source: { source: "git", url, ref: "v9", sparsePaths } },
    });
    await assertBlocked("v11", '"v9"');

    // Registry mismatch
    await writeProviderJson(fixture.home, "settings.json", {
      extraKnownMarketplaces: {
        "custom-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
      },
    });
    await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
      "custom-market": { source: { source: "git", url, ref: "v10", sparsePaths } },
    });
    await assertBlocked("v11", '"v10"');

    // Changed sparsePaths
    await writeProviderJson(fixture.home, "settings.json", {
      extraKnownMarketplaces: {
        "custom-market": {
          source: { source: "git", url, ref: "v11", sparsePaths: [".claude-plugin"] },
        },
      },
    });
    await assertBlocked("v11", "different source, URL, or sparsePaths");

    // System managed-settings.json claim (even when user settings is absent)
    await rm(path.join(fixture.home, "settings.json"));
    await writeProviderJson(managedRoot, "managed-settings.json", {
      extraKnownMarketplaces: {
        "custom-market": { source: { source: "git", url, ref: "corp-v1", sparsePaths } },
      },
    });
    await assertBlocked("v11", '"corp-v1"');
    await rm(path.join(managedRoot, "managed-settings.json"));

    // Home remote-settings.json claim
    await writeProviderJson(fixture.home, "remote-settings.json", {
      extraKnownMarketplaces: {
        "custom-market": { source: { source: "git", url, ref: "remote-v1", sparsePaths } },
      },
    });
    await assertBlocked("v11", '"remote-v1"');
    await rm(path.join(fixture.home, "remote-settings.json"));

    // Unreadable managed source reports honestly without blocking ordinary add
    await writeFile(path.join(fixture.home, "remote-settings.json"), "{invalid\n");
    const visibilityPlan = await Effect.runPromise(
      session.inspectMarketplaceAdd!({ identity: "custom-market", source: desired })
    );
    expect(visibilityPlan.kind).toBe("OrdinaryAdd");
    expect(visibilityPlan.policyVisibilityNote).toContain("remote-settings.json (InvalidJson)");
    await rm(path.join(fixture.home, "remote-settings.json"));

    // Ambiguous file ownership: symlinked settings.json
    const outside = path.join(fixture.root, "outside-settings.json");
    await writeFile(outside, "{}\n");
    await symlink(outside, path.join(fixture.home, "settings.json"));
    await assertBlocked("v11", "symbolic link");
    await rm(path.join(fixture.home, "settings.json"));

    // Unrelated same-name native registry hidden from marketplace list blocks even when user declaration is absent or desired
    await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
      "custom-market": { source: { source: "directory", path: "/tmp/unrelated-market" } },
    });
    await assertBlocked("v11", "already registers marketplace custom-market");
    await writeProviderJson(fixture.home, "settings.json", {
      extraKnownMarketplaces: {
        "custom-market": { source: { source: "git", url, ref: "v12", sparsePaths } },
      },
    });
    await assertBlocked("v11", "already registers marketplace custom-market");

    // Selected user entry carries extra outer metadata (e.g. autoUpdate: false) that native add would discard -> blocks on both desired and prior refs
    await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
      "custom-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
    });
    for (const ref of ["v11", "v12"] as const) {
      await writeProviderJson(fixture.home, "settings.json", {
        extraKnownMarketplaces: {
          "custom-market": {
            autoUpdate: false,
            source: { source: "git", url, ref, sparsePaths },
          },
          "other-market": {
            autoUpdate: false,
            source: { source: "directory", path: "/tmp/other" },
          },
        },
      });
      await assertBlocked("v11", "would discard declaration metadata");
    }

    // Unreadable/corrupt known_marketplaces.json blocks ordinary add
    await writeFile(path.join(fixture.home, "plugins", "known_marketplaces.json"), "{corrupt\n");
    await rm(path.join(fixture.home, "settings.json"));
    await assertBlocked("v11", "could not be safely inspected");
    await rm(path.join(fixture.home, "plugins", "known_marketplaces.json"));
  });

  it.each([
    { boundary: "snapshot", expectedRenames: [] },
    { boundary: "rename", expectedRenames: ["v12", "v11"] },
  ] as const)(
    "settles cancellation at the Claude settings $boundary boundary",
    async ({ boundary, expectedRenames }) => {
      const fixture = await makeFixture();
      await writeFile(fixture.command, fakeClaudeMarketplaceRefScript(), { mode: 0o755 });
      const url = "https://example.invalid/owner/market.git";
      const sparsePaths = [".agents/plugins", ".claude-plugin", "plugins/agents"] as const;
      const entry = { source: { source: "git", url, ref: "v11", sparsePaths } };
      const initialSettings = { theme: "dark", extraKnownMarketplaces: { "test-market": entry } };
      await mkdir(path.join(fixture.home, "plugins"));
      await writeProviderJson(fixture.home, "settings.json", initialSettings);
      await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
        "test-market": entry,
      });
      const settingsPath = path.join(fixture.home, "settings.json");
      await chmod(settingsPath, 0o660);
      await writeFile(path.join(fixture.home, "commands.log"), "");

      const controller = new AbortController();
      let settingsReads = 0;
      let cancellationRequested = false;
      let stagedFilesAtCancellation: readonly string[] = [];
      let startedRenames = 0;
      const completedRenames: string[] = [];
      const session = await Effect.runPromise(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          return yield* makeClaudeEffectPlatformNodeProvider({
            command: fixture.command,
            managedSettingsRoot: null,
          })
            .acquire({ home: fixture.home })
            .pipe(
              Effect.provideService(FileSystem.FileSystem, {
                ...fs,
                readFile: (file) =>
                  fs.readFile(file).pipe(
                    Effect.tap(() =>
                      Effect.gen(function* () {
                        if (
                          file !== settingsPath ||
                          ++settingsReads !== 2 ||
                          boundary !== "snapshot"
                        )
                          return;
                        const entries = yield* fs.readDirectory(fixture.home);
                        stagedFilesAtCancellation = entries.filter((name) =>
                          name.startsWith("settings.json.tmp-")
                        );
                        cancellationRequested = true;
                        controller.abort();
                      })
                    )
                  ),
                rename: (from, to) =>
                  Effect.gen(function* () {
                    if (to !== settingsPath) return yield* fs.rename(from, to);
                    startedRenames += 1;
                    const staged = yield* fs.readFileString(from);
                    const ref = JSON.parse(staged).extraKnownMarketplaces["test-market"].source.ref;
                    if (boundary === "rename" && completedRenames.length === 0) {
                      cancellationRequested = true;
                      controller.abort();
                    }
                    yield* fs.rename(from, to);
                    completedRenames.push(ref);
                  }),
              })
            );
        }).pipe(Effect.provide(NodeServices.layer))
      );

      const exit = await Effect.runPromiseExit(
        session.addMarketplace(
          { kind: "git", repositoryUrl: url, revision: "v12", sparsePaths },
          { identity: "test-market", authorizedPreviousRevision: "v11" }
        ),
        { signal: controller.signal }
      );

      expect(cancellationRequested).toBe(true);
      if (boundary === "snapshot") expect(stagedFilesAtCancellation).toHaveLength(1);
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(await commandLines(fixture.home)).toEqual([]);
      expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual(initialSettings);
      expect((await lstat(settingsPath)).mode & 0o777).toBe(0o660);
      expect(
        (await readdir(fixture.home)).filter((name) => name.startsWith("settings.json.tmp-"))
      ).toEqual([]);
      expect({ startedRenames, completedRenames }).toEqual({
        startedRenames: expectedRenames.length,
        completedRenames: [...expectedRenames],
      });
    }
  );

  it("settles failed and interrupted ref rotations safely while preserving concurrent edits or committed registrations", async () => {
    const fixture = await makeFixture();
    await writeFile(fixture.command, fakeClaudeMarketplaceRefScript(), { mode: 0o755 });
    await chmod(fixture.command, 0o755);
    const url = "https://example.invalid/owner/market.git";
    const sparsePaths = [".agents/plugins", ".claude-plugin", "plugins/agents"] as const;
    const session = await Effect.runPromise(
      makeNodeClaudeNativeAgentProviderResource({
        command: fixture.command,
        managedSettingsRoot: null,
      }).acquire({ home: fixture.home })
    );
    await mkdir(path.join(fixture.home, "plugins"), { recursive: true });

    const seed = async () => {
      await writeProviderJson(fixture.home, "settings.json", {
        theme: "dark",
        extraKnownMarketplaces: {
          "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
        },
      });
      await writeProviderJson(fixture.home, "plugins/known_marketplaces.json", {
        "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
      });
    };

    // 1. Failed clone while unrelated setting changes concurrently -> restores v11 and preserves concurrent unrelated edit.
    await seed();
    const settingsPath = path.join(fixture.home, "settings.json");
    await chmod(settingsPath, 0o660);
    const failWithConcurrentTheme = await Effect.runPromiseExit(
      session.addMarketplace(
        { kind: "git", repositoryUrl: url, revision: "fail-concurrent-theme", sparsePaths },
        { identity: "test-market", authorizedPreviousRevision: "v11" }
      )
    );
    expect(failure(failWithConcurrentTheme)).toMatchObject({
      operation: "marketplace-add",
      reason: "CommandFailed",
    });
    expect(await readFile(path.join(fixture.home, "settings-mode-at-add"), "utf8")).toBe("660");
    expect((await lstat(settingsPath)).mode & 0o777).toBe(0o660);
    expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual({
      theme: "light",
      extraKnownMarketplaces: {
        "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
      },
    });

    // 2. Failed clone while concurrent edit changed our marketplace entry -> refuses overwrite and reports changed state.
    await seed();
    const failWithConcurrentEntry = await Effect.runPromiseExit(
      session.addMarketplace(
        { kind: "git", repositoryUrl: url, revision: "fail-concurrent-entry", sparsePaths },
        { identity: "test-market", authorizedPreviousRevision: "v11" }
      )
    );
    expect(failure(failWithConcurrentEntry)).toMatchObject({
      operation: "marketplace-add",
      reason: "CommandFailed",
    });
    expect(String(failure(failWithConcurrentEntry)?.detail)).toContain("changed concurrently");
    expect(
      JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))
        .extraKnownMarketplaces["test-market"].source.ref
    ).toBe("operator-override");

    // 3. Native committed new registration despite returning failure -> preserves new declaration.
    await seed();
    const failAfterCommit = await Effect.runPromiseExit(
      session.addMarketplace(
        { kind: "git", repositoryUrl: url, revision: "fail-after-commit", sparsePaths },
        { identity: "test-market", authorizedPreviousRevision: "v11" }
      )
    );
    expect(failure(failAfterCommit)).toMatchObject({
      operation: "marketplace-add",
      reason: "CommandFailed",
    });
    expect(
      JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))
        .extraKnownMarketplaces["test-market"].source.ref
    ).toBe("fail-after-commit");

    await seed();
    const changedRegistration = await Effect.runPromiseExit(
      session.addMarketplace(
        { kind: "git", repositoryUrl: url, revision: "fail-concurrent-registration", sparsePaths },
        { identity: "test-market", authorizedPreviousRevision: "v11" }
      )
    );
    expect(failure(changedRegistration)?.detail).toContain("native registry changed");
    expect(
      JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))
        .extraKnownMarketplaces["test-market"].source.ref
    ).toBe("fail-concurrent-registration");

    // 4. Failed clone while settings.json mode is changed concurrently -> preserves new mode and reports changed state.
    await seed();
    await chmod(path.join(fixture.home, "settings.json"), 0o600);
    const failWithConcurrentChmod = await Effect.runPromiseExit(
      session.addMarketplace(
        { kind: "git", repositoryUrl: url, revision: "fail-concurrent-chmod", sparsePaths },
        { identity: "test-market", authorizedPreviousRevision: "v11" }
      )
    );
    expect(failure(failWithConcurrentChmod)).toMatchObject({
      operation: "marketplace-add",
      reason: "CommandFailed",
    });
    expect((await lstat(path.join(fixture.home, "settings.json"))).mode & 0o777).toBe(0o640);
    expect(
      JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))
        .extraKnownMarketplaces["test-market"].source.ref
    ).toBe("v11");

    // 5. Zero-exit native no-op leaving registry at old ref -> ProtocolFailed postcondition failure and restores v11 cleanly.
    await seed();
    const zeroNoOp = await Effect.runPromiseExit(
      session.addMarketplace(
        { kind: "git", repositoryUrl: url, revision: "zero-noop-v12", sparsePaths },
        { identity: "test-market", authorizedPreviousRevision: "v11" }
      )
    );
    expect(failure(zeroNoOp)).toMatchObject({
      operation: "marketplace-add",
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    });
    expect(JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))).toEqual({
      theme: "dark",
      extraKnownMarketplaces: {
        "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
      },
    });

    // 6. Cooperative interruption while native add is running -> waits for child exit and restores v11 cleanly.
    await seed();
    await rm(path.join(fixture.home, "events.log"), { force: true });
    const hangRevision = "hang-v12";
    const interruptedExit = await Effect.runPromise(
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          session.addMarketplace(
            { kind: "git", repositoryUrl: url, revision: hangRevision, sparsePaths },
            { identity: "test-market", authorizedPreviousRevision: "v11" }
          )
        );
        yield* waitForCommandStart(
          fixture.home,
          `plugin marketplace add ${url}#${hangRevision} --scope user --sparse .agents/plugins .claude-plugin plugins/agents`
        );
        yield* Fiber.interrupt(fiber);
        return yield* Fiber.await(fiber);
      })
    );
    expect(Exit.isFailure(interruptedExit) && Cause.hasInterruptsOnly(interruptedExit.cause)).toBe(
      true
    );
    expect(JSON.parse(await readFile(path.join(fixture.home, "settings.json"), "utf8"))).toEqual({
      theme: "dark",
      extraKnownMarketplaces: {
        "test-market": { source: { source: "git", url, ref: "v11", sparsePaths } },
      },
    });
    // Ensure no leaked temp files remain.
    const homeEntries = await readdir(fixture.home);
    expect(homeEntries.filter((name) => name.startsWith("settings.json.tmp-"))).toEqual([]);
  });
});

async function makeFixture(
  commandName = "fake-claude"
): Promise<Readonly<{ root: string; command: string; home: string }>> {
  const canonicalTmp = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(path.join(canonicalTmp, "rawr-native-provider-test-")));
  roots.push(root);
  const home = path.join(root, "home");
  const command = path.join(root, commandName);
  await mkdir(home);
  await writeFile(command, fakeClaudeScript(), { mode: 0o755 });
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
    makeNodeClaudeNativeAgentProviderResource({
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

function failure<A>(
  exit: Exit.Exit<A, NativeAgentProviderFailure>
): NativeAgentProviderFailure | undefined {
  if (!Exit.isFailure(exit)) return undefined;
  const failed = exit.cause.reasons.find(Cause.isFailReason);
  const value = failed?.error;
  return typeof value === "object" && value !== null ? value : undefined;
}

function waitForCommandStart(home: string, command: string): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const eventsPath = path.join(home, "events.log");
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

function fakeClaudeMarketplaceRefScript(): string {
  return `#!/bin/sh
set -eu
provider_home="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
printf '%s\\n' "$*" >> "$provider_home/commands.log"
printf 'start:%s\\n' "$*" >> "$provider_home/events.log"
case "$*" in
  "plugin marketplace add "*#hang-v12" --scope user"*)
    exec sleep 999 ;;
  "plugin marketplace add "*#fail-concurrent-theme" --scope user"*)
    PROVIDER_HOME="$provider_home" "${process.execPath}" -e '
      const fs = require("node:fs");
      const p = process.env.PROVIDER_HOME + "/settings.json";
      const mode = fs.statSync(p).mode & 0o777;
      fs.writeFileSync(process.env.PROVIDER_HOME + "/settings-mode-at-add", mode.toString(8));
      const s = JSON.parse(fs.readFileSync(p, "utf8"));
      s.theme = "light";
      fs.writeFileSync(p, JSON.stringify(s, null, 2) + "\\n");
    '
    printf '%s\\n' 'clone failed' >&2
    exit 1 ;;
  "plugin marketplace add "*#fail-concurrent-entry" --scope user"*)
    PROVIDER_HOME="$provider_home" "${process.execPath}" -e '
      const fs = require("node:fs");
      const p = process.env.PROVIDER_HOME + "/settings.json";
      const s = JSON.parse(fs.readFileSync(p, "utf8"));
      s.extraKnownMarketplaces["test-market"].source.ref = "operator-override";
      fs.writeFileSync(p, JSON.stringify(s, null, 2) + "\\n");
    '
    printf '%s\\n' 'clone failed' >&2
    exit 1 ;;
  "plugin marketplace add "*#zero-noop-v12" --scope user"*)
    printf '%s\\n' '{}' ;;
  "plugin marketplace add "*#fail-concurrent-chmod" --scope user"*)
    chmod 0640 "$provider_home/settings.json"
    printf '%s\\n' 'clone failed' >&2
    exit 1 ;;
  "plugin marketplace add "*#fail-after-commit" --scope user"*|"plugin marketplace add "*#fail-concurrent-registration" --scope user"*)
    PROVIDER_HOME="$provider_home" M_REF="\${4#*#}" "${process.execPath}" -e '
      const fs = require("node:fs");
      const p = process.env.PROVIDER_HOME + "/plugins/known_marketplaces.json";
      const k = JSON.parse(fs.readFileSync(p, "utf8"));
      if (process.env.M_REF === "fail-after-commit") k["test-market"].source.ref = process.env.M_REF;
      else k["test-market"].lastUpdated = "changed by another writer";
      fs.writeFileSync(p, JSON.stringify(k, null, 2) + "\\n");
    '
    printf '%s\\n' 'post-commit failure' >&2
    exit 1 ;;
  "plugin marketplace add "*" --scope user"*)
    target="$4"
    url="\${target%%#*}"
    ref="\${target#*#}"
    PROVIDER_HOME="$provider_home" M_URL="$url" M_REF="$ref" "${process.execPath}" -e '
      const fs = require("node:fs");
      const path = require("node:path");
      const settingsPath = path.join(process.env.PROVIDER_HOME, "settings.json");
      if (fs.existsSync(settingsPath)) {
        const s = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
        const decl = s.extraKnownMarketplaces && s.extraKnownMarketplaces["test-market"];
        if (decl && decl.source && decl.source.ref && decl.source.ref !== process.env.M_REF) {
          process.stderr.write("Cannot add marketplace: declared ref mismatch\\n");
          process.exit(1);
        }
      }
      const regPath = path.join(process.env.PROVIDER_HOME, "plugins", "known_marketplaces.json");
      fs.mkdirSync(path.dirname(regPath), { recursive: true });
      const reg = fs.existsSync(regPath) ? JSON.parse(fs.readFileSync(regPath, "utf8")) : {};
      reg["test-market"] = {
        source: {
          source: "git",
          url: process.env.M_URL,
          ref: process.env.M_REF,
          sparsePaths: [".agents/plugins", ".claude-plugin", "plugins/agents"]
        }
      };
      fs.writeFileSync(regPath, JSON.stringify(reg, null, 2) + "\\n");
    '
    printf '%s\\n' '{}' ;;
  *) printf 'unexpected command: %s\\n' "$*" >&2; exit 64 ;;
esac
`;
}

function fakeClaudeScript(updateScopes = "user, project, local, managed"): string {
  return `#!/bin/sh
set -eu
if [ -n "\${CLAUDE_CONFIG_DIR+x}" ]; then
  provider_home="$CLAUDE_CONFIG_DIR"
  default_user_config="$CLAUDE_CONFIG_DIR/.claude.json"
  claude_cfg_log="$CLAUDE_CONFIG_DIR"
else
  provider_home="$HOME/.claude"
  default_user_config="$HOME/.claude.json"
  claude_cfg_log="<unset>"
fi
canonical_provider_home="$(cd "$provider_home" && pwd -P)"
canonical_pwd="$(pwd -P)"
if [ "\${FAKE_CLAUDE_ALLOW_RETARGETED_HOME:-0}" != "1" ]; then
  test "$canonical_provider_home" = "$canonical_pwd" || exit 65
fi
if [ -s "$provider_home/.config.json" ]; then
  user_config="$provider_home/.config.json"
else
  user_config="$default_user_config"
fi
printf '%s\\n' "$*" >> "$provider_home/commands.log"
printf '%s|%s|%s|%s\\n' "$HOME" "\${CODEX_HOME:-}" "$claude_cfg_log" "\${PATH:+set}" >> "$provider_home/env.log"
printf 'start:%s\\n' "$*" >> "$provider_home/events.log"
case "$*" in
  "--version") printf '%s\\n' '2.1.215 (Claude Code)' ;;
  "plugin marketplace add https://example.invalid/owner/market.git#v2 --scope user")
    if [ -f "$provider_home/stage" ]; then
      slot="$provider_home/plugins/cache/rawr-hq/cognition/1.2.4"
      mkdir "$slot"
      cp "$provider_home/stage" "$slot/README.md"
    fi
    printf '%s\\n' '{}' ;;
  "plugin update cognition@rawr-hq --scope user") printf '%s\\n' '{}' ;;
  "plugin update --help") printf '%s\\n' '  -s, --scope <scope>        Installation scope: ${updateScopes}' '  --help   Show help for the current user' ;;
  "plugin marketplace list --json")
    if [ -f "$provider_home/claude-marketplaces.json" ]; then cat "$provider_home/claude-marketplaces.json"; else printf '%s\\n' '[]'; fi ;;
  "plugin list --json")
    if [ -f "$provider_home/claude-plugins.json" ]; then cat "$provider_home/claude-plugins.json"; else printf '%s\\n' '[]'; fi ;;
  "plugin enable fail@rawr-hq --scope user") printf '%s\\n' 'failed' >&2; exit 7 ;;
  "mcp add --scope user --transport http fail-bus "*|"mcp add --scope user --transport http agent-bus http://127.0.0.1:8094/mcp")
    printf '%s\\n' 'failed' >&2; exit 9 ;;
  "mcp add --scope user --transport http hang-bus "*)
    sleep 999 ;;
  "mcp add --scope user --transport http wrote-then-failed-bus "*)
    mcp_name="$7"
    mcp_url="$8"
    USER_CONFIG="$user_config" MCP_NAME="$mcp_name" MCP_URL="$mcp_url" "${process.execPath}" -e '
      const fs = require("node:fs");
      const file = process.env.USER_CONFIG;
      const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      const servers = current.mcpServers && typeof current.mcpServers === "object" ? current.mcpServers : {};
      servers[process.env.MCP_NAME] = { type: "http", url: process.env.MCP_URL };
      current.mcpServers = servers;
      fs.writeFileSync(file, JSON.stringify(current, null, 2) + "\\n");
    '
    printf '%s\\n' 'failed after write' >&2
    exit 9 ;;
  "mcp add --scope user --transport http corrupt-on-fail-bus "*)
    printf '{corrupt-by-crash\\n' > "$user_config"
    printf '%s\\n' 'crashed' >&2
    exit 9 ;;
  "mcp add --scope user --transport http readonly-fail-bus "*)
    chmod 0555 "$provider_home"
    printf '%s\\n' 'failed' >&2
    exit 9 ;;
  "mcp add --scope user --transport http "*)
    mcp_name="$7"
    mcp_url="$8"
    USER_CONFIG="$user_config" MCP_NAME="$mcp_name" MCP_URL="$mcp_url" "${process.execPath}" -e '
      const fs = require("node:fs");
      const file = process.env.USER_CONFIG;
      const name = process.env.MCP_NAME;
      const url = process.env.MCP_URL;
      const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      const servers = current.mcpServers && typeof current.mcpServers === "object" ? current.mcpServers : {};
      if (Object.prototype.hasOwnProperty.call(servers, name)) {
        process.stderr.write("MCP server " + name + " already exists in user config\\n");
        process.exit(1);
      }
      servers[name] = { type: "http", url };
      current.mcpServers = servers;
      fs.writeFileSync(file, JSON.stringify(current, null, 2) + "\\n");
    '
    printf '%s\\n' '{}' ;;
  "mcp remove --scope user "*)
    mcp_name="$5"
    USER_CONFIG="$user_config" MCP_NAME="$mcp_name" "${process.execPath}" -e '
      const fs = require("node:fs");
      const file = process.env.USER_CONFIG;
      const name = process.env.MCP_NAME;
      const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
      const servers = current.mcpServers && typeof current.mcpServers === "object" ? current.mcpServers : {};
      if (!Object.prototype.hasOwnProperty.call(servers, name)) {
        process.stderr.write("No user-scoped MCP server found with name: " + name + "\\n");
        process.exit(1);
      }
      delete servers[name];
      current.mcpServers = servers;
      fs.writeFileSync(file, JSON.stringify(current, null, 2) + "\\n");
    '
    printf '%s\\n' '{}' ;;
  "plugin install "*)
    mkdir -p "$provider_home/plugins"
    : > "$provider_home/plugins/installed-$3.marker"
    printf '%s\\n' '{}' ;;
  "plugin marketplace add "*|"plugin marketplace remove "*|"plugin enable "*|"plugin uninstall "*) printf '%s\\n' '{}' ;;
  *) printf 'unexpected command: %s\\n' "$*" >&2; exit 64 ;;
esac
`;
}
