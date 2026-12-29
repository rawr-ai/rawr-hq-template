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
import {
  MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES,
  type NativeAgentProviderFailure,
  type NativeProviderInventory,
  NativeProviderInventorySchema,
} from "@habitat-ai/resource-native-agent-provider";
import { ByteSize, Cause, Deferred, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import { TestClock } from "effect/testing";
import { Value } from "typebox/value";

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
  it.skipIf(process.platform !== "darwin")(
    "lists only distinct safe local markets and accepts local, git, git-subdir and npm transports",
    async () => {
      const fixture = await makeLocalFixture(["Local_1", "openai-curated"]);
      const rows = [
        { source: "local", path: fixture.home },
        { source: "git", url: "https://example.org/one" },
        { source: "git-subdir", url: "https://example.org/two", path: "sub" },
        { source: "npm", package: "one" },
      ].map((source, index) => ({ ...localRow("p" + index, "Local_1"), source }));
      await writeProviderJson(fixture.home, "Local_1.json", { installed: rows });
      const config = [
        '[plugins."p0@Local_1"]',
        "enabled = false",
        '[plugins."p1@Local_1"]',
        '[plugins."cloud@openai-curated-remote"]',
        "enabled = true",
      ].join("\n");
      await writeFile(fixture.config, config);
      const result = await fixture.list();
      expect(result).toMatchObject({
        coverage: "complete",
        scope: "local",
        remote: "not-checked",
        marketplaces: ["Local_1", "openai-curated"],
        issues: [],
      });
      expect(result.registrations.map((row) => row.name)).toEqual(["p0", "p1", "p2", "p3"]);
      expect(result.registrations[0]).toMatchObject({ enabled: false, version: null, scope: null });
      expect(result.registrations.map((row) => row.codex)).toEqual([
        { preference: "disabled", pluginSource: "local-directory" },
        { preference: "unset", pluginSource: "git" },
        { preference: "unset", pluginSource: "git-subdir" },
        { preference: "unset", pluginSource: "npm" },
      ]);
      expect(await lines(fixture.trace)).toEqual([
        "plugin marketplace list --json",
        "plugin list --marketplace Local_1 --json",
        "plugin list --marketplace openai-curated --json",
      ]);
      expect(await readFile(fixture.config, "utf8")).toBe(config);
      expect(await readdir(fixture.userHome)).toEqual([]);
      expect(await readdir(fixture.home)).not.toContain("write-witness");
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "rejects unsafe, reserved and ambiguous markets and retains valid disabled rows on warnings",
    async () => {
      const fixture = await makeLocalFixture([
        "z",
        "a",
        "../secret",
        "dup",
        "dup",
        "openai-curated-remote",
      ]);
      await writeProviderJson(fixture.home, "a.json", {
        installed: [
          localRow("good", "a"),
          { ...localRow("good", "a"), source: { source: "local", path: fixture.home } },
          localRow("wrong", "b"),
          {
            ...localRow("gone", "a"),
            source: { source: "local", path: path.join(fixture.home, "gone") },
          },
          { ...localRow("foreign", "a"), source: { source: "remote", id: "secret" } },
          { name: "invalid" },
        ],
      });
      await writeFile(path.join(fixture.home, "a.warning"), "Warning: secret at " + fixture.home);
      await writeFile(path.join(fixture.home, "z.json"), "not json");
      const result = await fixture.list();
      expect(result.coverage).toBe("partial");
      expect(result.registrations.map((row) => row.name)).toEqual(["gone", "good", "good"]);
      expect(result.registrations[0]?.codex).toEqual({
        preference: "unset",
        pluginSource: "local-missing",
      });
      expect(result.registrations.slice(1).map((row) => row.codex?.pluginSource)).toEqual([
        "local-directory",
        "npm",
      ]);
      expect(result.issues).toContainEqual({
        code: "MissingSource",
        name: "gone",
        marketplace: "a",
      });
      expect(result.issues).toContainEqual({ code: "Duplicate", name: "good", marketplace: "a" });
      expect(result.issues).toContainEqual({ code: "Duplicate", name: null, marketplace: "dup" });
      expect(result.issues).toContainEqual({ code: "InvalidJson", name: null, marketplace: "z" });
      expect(JSON.stringify(result)).not.toContain("secret");
      expect(JSON.stringify(result)).not.toContain(fixture.home);
      expect(await lines(fixture.trace)).toEqual([
        "plugin marketplace list --json",
        "plugin list --marketplace a --json",
        "plugin list --marketplace z --json",
      ]);
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "distinguishes observed empty, configured only, omitted, warned and failed scopes",
    async () => {
      const fixture = await makeLocalFixture(["a", "b"]);
      expect(await fixture.list()).toMatchObject({ coverage: "complete", registrations: [] });
      await rm(path.join(fixture.home, "b.json"));
      expect(await fixture.list()).toMatchObject({ coverage: "partial", registrations: [] });
      await writeFile(
        fixture.config,
        [
          '[plugins."absent@a"]',
          "enabled = false",
          '[plugins."unknown@b"]',
          "enabled = true",
          '[plugins."orphan@c"]',
          "enabled = true",
          "[marketplaces.omitted]",
          'source_type = "local"',
          'source = "/private/secret"',
        ].join("\n")
      );
      const result = await fixture.list();
      expect(result.registrations).toEqual([]);
      expect(result.issues).toEqual([
        { code: "ConfigurationOnly", marketplace: "a", name: "absent" },
        { code: "CommandFailed", marketplace: "b", name: null },
        { code: "MissingSource", marketplace: "c", name: "orphan" },
        { code: "MissingSource", marketplace: "omitted", name: null },
      ]);
      await writeFile(path.join(fixture.home, "a.warning"), "Warning: snapshot failed to load\n");
      const warned = await fixture.list();
      expect(warned.coverage).toBe("unavailable");
      expect(warned.issues.some(({ code }) => code === "ConfigurationOnly")).toBe(false);
      await writeFile(path.join(fixture.home, "markets.json"), "invalid");
      expect(await fixture.list()).toMatchObject({
        coverage: "unavailable",
        issues: [{ code: "InvalidJson" }],
      });
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "withholds negative claims after ambiguous, malformed, warned or truncated discovery",
    async () => {
      const fixture = await makeLocalFixture(["a", "b"]);
      const a = { name: "a", root: fixture.home };
      const b = { name: "b", root: fixture.home };
      await writeProviderJson(fixture.home, "a.json", { installed: [localRow("good", "a")] });
      await writeFile(
        fixture.config,
        [
          '[plugins."unknown@b"]',
          "enabled = true",
          "[marketplaces.b]",
          'source_type = "local"',
          'source = "/private/secret"',
        ].join("\n")
      );
      for (const marketplaces of [
        [a, { name: "b" }],
        [a, b, { name: "b" }],
        [a, ...Array(1023).fill(null), b],
        [a],
      ]) {
        await writeProviderJson(fixture.home, "markets.json", { marketplaces });
        if (marketplaces.length === 1) await writeFile(path.join(fixture.home, "warn"), "");
        const result = await fixture.list();
        expect(result.coverage).toBe("partial");
        expect(result.registrations.map(({ name }) => name)).toEqual(["good"]);
        expect(
          result.issues.some(({ code }) => code === "ConfigurationOnly" || code === "MissingSource")
        ).toBe(false);
        if (marketplaces.length === 3) {
          expect(result.issues).toContainEqual({ code: "Duplicate", marketplace: "b", name: null });
        }
      }
      expect(await lines(fixture.trace)).not.toContain("plugin list --marketplace b --json");
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "reports inconsistent local path metadata without claiming a missing directory",
    async () => {
      const fixture = await makeLocalFixture(["a"]);
      await writeProviderJson(fixture.home, "markets.json", {
        marketplaces: [
          {
            name: "a",
            root: fixture.home,
            marketplaceSource: { sourceType: "local", source: fixture.root },
          },
        ],
      });
      await writeProviderJson(fixture.home, "a.json", {
        installed: [{ ...localRow("good", "a"), source: { source: "local", path: fixture.root } }],
      });
      const result = await fixture.list();
      expect(result.coverage).toBe("partial");
      expect(result.registrations.map(({ name }) => name)).toEqual(["good"]);
      expect(result.registrations[0]?.codex?.pluginSource).toBeNull();
      expect(result.issues.map(({ code }) => code)).toEqual(["ProtocolFailed", "ProtocolFailed"]);
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "distinguishes unknown and conflicting effective choices from configuration drift",
    async () => {
      const fixture = await makeLocalFixture(["a"]);
      await writeFile(fixture.config, '[plugins."good@a"]\nenabled = true\n');
      for (const enabled of [null, false]) {
        await writeProviderJson(fixture.home, "a.json", {
          installed: [{ ...localRow("good", "a"), enabled }],
        });
        const result = await fixture.list();
        expect(result.coverage).toBe("partial");
        expect(result.registrations[0]?.enabled).toBe(enabled);
        expect(result.registrations[0]?.codex).toEqual({
          preference: "enabled",
          pluginSource: "npm",
        });
        expect(result.issues).toEqual([{ code: "ProtocolFailed", marketplace: "a", name: "good" }]);
      }
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "retains rows without inferring absence across a changed or unreadable final config",
    async () => {
      const fixture = await makeLocalFixture(["a"]);
      await writeProviderJson(fixture.home, "a.json", {
        installed: [{ ...localRow("good", "a"), source: { source: "local", path: fixture.home } }],
      });
      const original =
        '[plugins."good@a"]\nenabled = false\n[plugins."absent@a"]\nenabled = false\n';
      await writeFile(fixture.config, original);
      const size = (await readFile(fixture.config)).byteLength;
      for (const replacement of [original.replace("false", "true"), "[broken"]) {
        let reads = 0;
        const result = await withEnvironment({ HOME: fixture.userHome }, () =>
          Effect.runPromise(
            Effect.gen(function* () {
              const fs = yield* FileSystem.FileSystem;
              const traced = {
                ...fs,
                readFile: (file: string) =>
                  Effect.suspend(() =>
                    file === fixture.config && ++reads > 1
                      ? Effect.succeed(new TextEncoder().encode(replacement.padEnd(size)))
                      : fs.readFile(file)
                  ),
              };
              return yield* makeCodexEffectPlatformNodeProvider({ command: fixture.command })
                .listLocalPlugins({ home: fixture.home })
                .pipe(Effect.provideService(FileSystem.FileSystem, traced));
            }).pipe(Effect.provide(NodeServices.layer))
          )
        );
        expect(reads).toBeGreaterThanOrEqual(2);
        expect(result.coverage).toBe("partial");
        expect(result.registrations[0]?.codex).toEqual({
          preference: null,
          pluginSource: "local-directory",
        });
        expect(result.registrations.map(({ name }) => name)).toEqual(["good"]);
        expect(result.issues.some(({ code }) => code === "ConfigurationOnly")).toBe(false);
        expect(result.issues[0]?.code).toBe(
          replacement === "[broken" ? "ProtocolFailed" : "ConfigurationChanged"
        );
      }
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "separates plugin source from marketplace transport and rejects empty declared sources",
    async () => {
      const fixture = await makeLocalFixture(["openai-curated"]);
      const name = "openai-curated";
      await writeProviderJson(fixture.home, name + ".json", {
        installed: [{ ...localRow("good", name), source: { source: "local", path: fixture.home } }],
      });
      for (const source of ["https://example.org/market", "", "  "]) {
        await writeProviderJson(fixture.home, "markets.json", {
          marketplaces: [
            { name, root: fixture.home, marketplaceSource: { sourceType: "git", source } },
          ],
        });
        const result = await fixture.list();
        expect(result.coverage).toBe(source.trim() ? "complete" : "partial");
        expect(result.registrations[0]?.codex).toEqual({
          preference: "unset",
          pluginSource: source.trim() ? "local-directory" : null,
        });
        if (!source.trim()) {
          expect(result.issues).toEqual([
            { code: "ProtocolFailed", marketplace: name, name: null },
          ]);
        }
      }
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "keeps the native registration when its own directory check times out",
    async () => {
      const fixture = await makeLocalFixture(["a"]);
      const directory = path.join(fixture.home, "pending");
      await writeProviderJson(fixture.home, "a.json", {
        installed: [{ ...localRow("good", "a"), source: { source: "local", path: directory } }],
      });
      await writeFile(fixture.config, '[plugins."good@a"]\nenabled = false\n');
      const result = await withEnvironment({ HOME: fixture.userHome }, () =>
        Effect.runPromise(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem;
            const checking = yield* Deferred.make<void>();
            const traced = {
              ...fs,
              realPath: (file: string) =>
                file === directory
                  ? Deferred.succeed(checking, undefined).pipe(Effect.andThen(Effect.never))
                  : fs.realPath(file),
            };
            const read = yield* makeCodexEffectPlatformNodeProvider({ command: fixture.command })
              .listLocalPlugins({ home: fixture.home })
              .pipe(
                Effect.provideService(FileSystem.FileSystem, traced),
                Effect.forkChild({ startImmediately: true })
              );
            yield* Deferred.await(checking);
            yield* TestClock.adjust("8 seconds");
            return yield* Fiber.join(read);
          }).pipe(Effect.provide(Layer.provideMerge(NodeServices.layer, TestClock.layer())))
        )
      );
      expect(result.coverage).toBe("partial");
      expect(result.registrations).toMatchObject([
        { name: "good", enabled: false, codex: { preference: null, pluginSource: null } },
      ]);
      expect(result.issues).toEqual([{ code: "CommandTimedOut", marketplace: "a", name: null }]);
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "charges cumulative native stdout and stderr and stops before another market",
    async () => {
      const fixture = await makeLocalFixture(["a", "b", "c"]);
      await writeProviderJson(fixture.home, "a.json", {
        installed: [localRow("good", "a")],
        padding: "a".repeat(1_600_000),
      });
      await writeFile(path.join(fixture.home, "b.warning"), "b".repeat(1_600_000));
      const result = await fixture.list();
      expect(result.coverage).toBe("partial");
      expect(result.registrations.map(({ name }) => name)).toEqual(["good"]);
      expect(result.issues).toEqual([{ code: "LimitExceeded", marketplace: "b", name: null }]);
      expect(await lines(fixture.trace)).toHaveLength(3);
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "retains a completed scope and reaps a stalled child and descendant before returning",
    { timeout: 12_000 },
    async () => {
      const fixture = await makeLocalFixture(["a", "b", "c"]);
      await writeProviderJson(fixture.home, "a.json", { installed: [localRow("good", "a")] });
      await writeFile(fixture.config, '[plugins."good@a"]\nenabled = false\n');
      await writeFile(path.join(fixture.home, "b.hang"), "");
      const start = performance.now();
      const result = await fixture.list();
      const elapsed = performance.now() - start;
      const [parent, child] = (await lines(path.join(fixture.root, "pids"))).map(Number);
      expect(processIsReachable(parent)).toBe(false);
      expect(processIsReachable(child)).toBe(false);
      expect(processGroupIsReachable(parent)).toBe(false);
      expect(elapsed).toBeLessThan(8_000);
      expect(result.coverage).toBe("partial");
      expect(result.registrations.map(({ name }) => name)).toEqual(["good"]);
      expect(result.registrations[0]?.codex).toEqual({ preference: null, pluginSource: "npm" });
      expect(result.issues).toEqual([{ code: "CommandTimedOut", marketplace: "b", name: null }]);
      expect(await lines(fixture.trace)).toHaveLength(3);
    }
  );

  it.skipIf(process.platform !== "darwin")(
    "includes the existing per-home permit wait in the same deadline",
    async () => {
      const fixture = await makeFixture();
      const wait = path.join(fixture.home, "codex-marketplace-list.wait");
      await writeFile(wait, "");
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const provider = makeCodexEffectPlatformNodeProvider({ command: fixture.command });
          const session = yield* provider.acquire({ home: fixture.home });
          const held = yield* session
            .inventory()
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* waitForEvent(fixture.home, "ready:marketplace-list\n");
          const read = yield* provider
            .listLocalPlugins({ home: fixture.home })
            .pipe(Effect.forkChild({ startImmediately: true }));
          yield* TestClock.adjust("8 seconds");
          const result = yield* Fiber.join(read);
          yield* Effect.promise(() => rm(wait));
          yield* Fiber.join(held);
          return result;
        }).pipe(Effect.provide(Layer.provideMerge(NodeServices.layer, TestClock.layer())))
      );
      expect(result).toMatchObject({
        coverage: "unavailable",
        issues: [{ code: "CommandTimedOut", marketplace: null, name: null }],
      });
      expect(await commandLines(fixture.home)).toEqual([
        "plugin marketplace list --json",
        "plugin list --json",
      ]);
    }
  );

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

  it.skipIf(process.platform !== "darwin")(
    "write-protects both homes for probe, full inventory, and repeated file inventory",
    async () => {
      const fixture = await makeInstalledPluginFixture(true);
      const userHome = path.join(fixture.root, 'user home "preview"');
      await mkdir(userHome);
      await writeProviderJson(fixture.home, "codex-marketplaces.json", {
        marketplaces: [
          { name: "rawr-hq", root: path.join(fixture.home, "marketplace") },
          { name: "foreign", root: path.join(fixture.home, "foreign-marketplace") },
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
            enabled: false,
          },
          {
            pluginId: "cognition@openai-curated",
            name: "cognition",
            marketplaceName: "openai-curated",
            version: "2.3.4",
            installed: true,
            enabled: true,
          },
          {
            pluginId: "foreign-plugin@foreign",
            name: "foreign-plugin",
            marketplaceName: "foreign",
            version: "1.0.0",
            installed: true,
            enabled: true,
          },
        ],
      });
      await writeFile(
        fixture.command,
        `#!/bin/sh
for home in "$CODEX_HOME" "$HOME"; do
  if /bin/mkdir "$home/write-witness" 2>/dev/null; then exit 71; fi
done
printf '%s\n' 'WARNING: proceeding, even though we could not create PATH aliases: Operation not permitted (os error 1)' >&2
case "$*" in
  "--version") printf '%s\n' 'codex-cli 0.174.0' ;;
  "plugin marketplace list --json") /bin/cat "$CODEX_HOME/codex-marketplaces.json" ;;
  "plugin list --json"|"plugin list --json --marketplace rawr-hq")
    /bin/cat "$CODEX_HOME/codex-plugins.json"
    if [ -f "$CODEX_HOME/remote-warning" ]; then
      printf '%s\n' 'Warning: failed to list remote marketplace plugins: unavailable' >&2
    fi ;;
  *) exit 72 ;;
esac
`
      );
      await withEnvironment({ HOME: userHome }, async () => {
        const provider = makeNodeCodexNativeAgentProviderResource({ command: fixture.command });
        const input = { home: fixture.home, disposableRoot: fixture.root };
        const session = await Effect.runPromise(provider.acquireReadOnly(input));
        expect(await Effect.runPromise(session.probe())).toMatchObject({
          version: "codex-cli 0.174.0",
        });
        const inventory = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
        expect(inventory.marketplaces.map(({ identity }) => identity)).toEqual([
          "foreign",
          "rawr-hq",
        ]);
        expect(inventory.plugins.map(({ selector, enabled }) => ({ selector, enabled }))).toEqual([
          { selector: "cognition@openai-curated", enabled: true },
          { selector: "cognition@rawr-hq", enabled: false },
          { selector: "foreign-plugin@foreign", enabled: true },
        ]);
        const files = [{ relativePath: ".codex-plugin/plugin.json", maxBytes: 128 }];
        const selected = await Effect.runPromise(
          session.readPluginFiles({
            selector: "cognition@rawr-hq",
            files,
          })
        );
        expect(selected.files[0]?.kind).toBe("Read");
        const batch = await Effect.runPromise(
          session.readPluginFileBatches({
            plugins: [{ selector: "cognition@rawr-hq", files }],
          })
        );
        expect(batch).toMatchObject({ plugins: [{ kind: "Observed" }] });
        expect(
          failure(
            await Effect.runPromiseExit(session.removePlugin({ selector: "cognition@rawr-hq" }))
          )
        ).toMatchObject({
          reason: "InvalidInput",
          commandPhase: "not-started",
        });
        await writeFile(path.join(fixture.home, "remote-warning"), "");
        expect(
          failure(await Effect.runPromiseExit(session.inventory({ observeMcpServers: false })))
        ).toMatchObject({
          reason: "ProtocolFailed",
        });
      });
      expect(await readdir(userHome)).toEqual([]);
      expect(await readdir(fixture.home)).not.toContain("write-witness");
    }
  );

  it.skipIf(process.platform === "darwin")(
    "fails read-only acquisition on unsupported hosts",
    async () => {
      const fixture = await makeFixture();
      const provider = makeNodeCodexNativeAgentProviderResource({ command: fixture.command });
      const result = await Effect.runPromiseExit(provider.acquireReadOnly({ home: fixture.home }));
      expect(failure(result)).toMatchObject({ operation: "acquire", commandPhase: "not-started" });
      expect(await readdir(fixture.home)).toEqual([]);
    }
  );

  it("binds the explicit home's configured marketplace ref to its native listing", async () => {
    const fixture = await makeFixture();
    const registeredUrl = "https://github.com/example/plugins.git";
    await writeProviderJson(fixture.home, "codex-marketplaces.json", {
      marketplaces: [
        {
          name: "rawr-hq",
          root: path.join(fixture.home, "marketplace"),
          marketplaceSource: { sourceType: "git", source: registeredUrl },
        },
      ],
    });
    const session = await acquire(fixture);
    const options = { observePluginConfigForMarketplace: "rawr-hq" };
    const writeRegistration = (url: string) =>
      writeFile(
        path.join(fixture.home, "config.toml"),
        [
          "[marketplaces.rawr-hq]",
          'source_type = "git"',
          `source = "${url}"`,
          'ref = "release-11"',
        ].join("\n")
      );
    await writeRegistration(registeredUrl);
    expect((await Effect.runPromise(session.inventory(options))).marketplaces[0]?.source).toEqual({
      kind: "git",
      repositoryUrl: registeredUrl,
      revision: "release-11",
    });
    await writeRegistration("https://github.com/example/other.git");
    expect(failure(await Effect.runPromiseExit(session.inventory(options)))).toMatchObject({
      reason: "ProtocolFailed",
    });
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
      "enabled = false",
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
          '[plugins."implicit@rawr-hq"]',
          '[plugins."archived@rawr-hq"]',
          "enabled = false",
          "",
        ].join("\n")
    );

    const managed = { observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" };
    const inventory = await Effect.runPromise(session.inventory(managed));
    expect(inventory.plugins).toEqual([]);
    const selector = "archived@rawr-hq";
    const configured = {
      marketplaceIdentity: "rawr-hq",
      selectors: [selector, "docs@rawr-hq", "implicit@rawr-hq"],
    };
    expect(inventory.pluginConfig).toEqual({
      ...configured,
      disabledSelectors: [selector],
    });
    expect(inventory.mcpServers).toEqual([]);
    expect(
      Value.Check(NativeProviderInventorySchema, { ...inventory, pluginConfig: configured })
    ).toBe(true);
    for (const disabledSelectors of [[selector, selector], ["missing@rawr-hq"]]) {
      expect(
        Value.Check(NativeProviderInventorySchema, {
          ...inventory,
          pluginConfig: { ...configured, disabledSelectors },
        })
      ).toBe(false);
    }

    await writeFile(configPath, foreignConfig);
    const after = await Effect.runPromise(session.inventory(managed));
    expect(after.pluginConfig).toEqual({
      marketplaceIdentity: "rawr-hq",
      selectors: [],
      disabledSelectors: [],
    });
    const foreign = await Effect.runPromise(
      session.inventory({ ...managed, observePluginConfigForMarketplace: "foreign" })
    );
    expect(foreign.pluginConfig).toEqual({
      marketplaceIdentity: "foreign",
      selectors: ["docs@foreign"],
      disabledSelectors: ["docs@foreign"],
    });
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
      "plugin marketplace list --json",
      "plugin list --json",
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
  });

  it("preserves unaddressable Codex config keys and reports genuine scoped selectors", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const configPath = path.join(fixture.home, "config.toml");
    const lookalikes = [
      "@rawr-hq",
      "docs@other@rawr-hq",
      "docs..old@rawr-hq",
      "docs.@rawr-hq",
      "docs/old@rawr-hq",
      "docs@",
    ];
    const nativeOnlySelector = "A.b@rawr-hq";
    const installedSelector = "docs@rawr-hq";
    const config = [
      ...lookalikes.map((selector) => `plugins."${selector}" = "invalid entry"`),
      `[plugins."${nativeOnlySelector}"]`,
      "enabled = true",
      `[plugins."${installedSelector}"]`,
      "enabled = true",
      "",
    ].join("\n");
    await writeFile(configPath, config);
    await writeProviderJson(fixture.home, "codex-plugins.json", {
      installed: [
        {
          pluginId: installedSelector,
          name: "docs",
          marketplaceName: "rawr-hq",
          installed: true,
          enabled: true,
        },
      ],
    });

    const inventory = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" })
    );
    expect(inventory.pluginConfig?.selectors).toEqual([nativeOnlySelector, installedSelector]);
    expect(inventory.plugins).toMatchObject([{ selector: installedSelector, installed: true }]);
    for (const selector of [...lookalikes, nativeOnlySelector]) {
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

  it("fails a scoped plugin observation when the relevant Codex configuration is invalid or aliased", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const configPath = path.join(fixture.home, "config.toml");
    const options = { observeMcpServers: false, observePluginConfigForMarketplace: "rawr-hq" };
    for (const config of [
      'plugins."docs@rawr-hq" = "invalid"\n',
      '[plugins."A.b@rawr-hq"]\nenabled = "true"\n',
    ]) {
      await writeFile(configPath, config);
      expect(failure(await Effect.runPromiseExit(session.inventory(options)))).toMatchObject({
        reason: "ProtocolFailed",
        detail: expect.stringContaining("invalid plugin entry"),
      });
      expect(await readFile(configPath, "utf8")).toBe(config);
    }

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
      }).pipe(Effect.provide(Layer.provideMerge(NodeServices.layer, TestClock.layer())))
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
      }).pipe(Effect.provide(Layer.provideMerge(NodeServices.layer, TestClock.layer())))
    );
    expect(failure(forceKilled)).toMatchObject({
      reason: "CommandTimedOut",
      commandPhase: "started",
    });
    const forceKillEvents = await lines(path.join(forceKillFixture.home, "events.log"));
    expect(forceKillEvents).toContain("ready:ignore-term");
    expect(forceKillEvents).not.toContain("end:plugin add ignore-term@rawr-hq --json");
  });

  it("grants the 180-second execution cap only to exact unfiltered native Codex plugin list --json", {
    timeout: 15_000,
  }, async () => {
    const files = [{ relativePath: ".codex-plugin/plugin.json", maxBytes: 128 }];
    const runVirtualBound = async <A>(spec: {
      registerMarketplace: boolean;
      waitFile: string;
      readyEvent: string;
      pendingSeconds: `${number} seconds`;
      releaseAfterPending?: boolean;
      run: (
        session: Awaited<ReturnType<typeof acquire>>
      ) => Effect.Effect<A, NativeAgentProviderFailure>;
    }) => {
      const fixture = await makeInstalledPluginFixture(spec.registerMarketplace);
      const waitPath = path.join(fixture.home, spec.waitFile);
      await writeFile(waitPath, "wait\n");
      const exit = await Effect.runPromise(
        Effect.gen(function* () {
          const session = yield* makeCodexEffectPlatformNodeProvider({
            command: fixture.command,
          }).acquire({ home: fixture.home });
          const fiber = yield* spec.run(session).pipe(Effect.forkChild({ startImmediately: true }));
          yield* waitForEvent(fixture.home, spec.readyEvent);
          yield* TestClock.adjust(spec.pendingSeconds);
          expect(yield* Effect.sync(() => fiber.pollUnsafe())).toBeUndefined();
          if (spec.releaseAfterPending) {
            yield* Effect.promise(() => rm(waitPath));
          } else {
            yield* TestClock.adjust("2 seconds");
          }
          return yield* Fiber.await(fiber);
        }).pipe(Effect.provide(Layer.provideMerge(NodeServices.layer, TestClock.layer())))
      );
      return { exit, commands: await commandLines(fixture.home) };
    };

    const timedOut = {
      provider: "codex",
      operation: "inventory",
      reason: "CommandTimedOut",
      commandPhase: "started",
    };

    // 1. Ordinary exact unfiltered `plugin list --json`: pending at 179s, times out at 181s.
    const ordinary = await runVirtualBound({
      registerMarketplace: true,
      waitFile: "codex-plugin-list.wait",
      readyEvent: "ready:plugin-list\n",
      pendingSeconds: "179 seconds",
      run: (session) => session.inventory({ observeMcpServers: false }),
    });
    expect(failure(ordinary.exit)).toMatchObject(timedOut);
    expect(ordinary.commands).toEqual(["plugin marketplace list --json", "plugin list --json"]);

    // 2. Unfiltered selection fallback survives beyond 120s and succeeds before 180s.
    const fallback = await runVirtualBound({
      registerMarketplace: false,
      waitFile: "codex-plugin-list.wait",
      readyEvent: "ready:plugin-list\n",
      pendingSeconds: "179 seconds",
      releaseAfterPending: true,
      run: (session) => session.readPluginFiles({ selector: "cognition@rawr-hq", files }),
    });
    expect(Exit.isSuccess(fallback.exit)).toBe(true);
    expect(fallback.commands).toEqual(["plugin marketplace list --json", "plugin list --json"]);

    // 3. Scoped `plugin list --json --marketplace rawr-hq`: pending at 119s, times out at 121s.
    const scoped = await runVirtualBound({
      registerMarketplace: true,
      waitFile: "codex-plugin-list.wait",
      readyEvent: "ready:plugin-list\n",
      pendingSeconds: "119 seconds",
      run: (session) => session.readPluginFiles({ selector: "cognition@rawr-hq", files }),
    });
    expect(failure(scoped.exit)).toMatchObject(timedOut);
    expect(scoped.commands).toEqual([
      "plugin marketplace list --json",
      "plugin list --json --marketplace rawr-hq",
    ]);

    // 4. Marketplace listing (`plugin marketplace list --json`): pending at 119s, times out at 121s.
    const marketplace = await runVirtualBound({
      registerMarketplace: true,
      waitFile: "codex-marketplace-list.wait",
      readyEvent: "ready:marketplace-list\n",
      pendingSeconds: "119 seconds",
      run: (session) => session.inventory({ observeMcpServers: false }),
    });
    expect(failure(marketplace.exit)).toMatchObject(timedOut);
    expect(marketplace.commands).toEqual(["plugin marketplace list --json"]);
  });

  it("rejects zero-exit unfiltered plugin list output on the exact remote marketplace warning line while allowing valid, scoped, and near-match outputs", async () => {
    const fixture = await makeInstalledPluginFixture(false);
    const session = await acquire(fixture);
    const stderrPath = path.join(fixture.home, "codex-plugin-list.stderr");
    const files = [{ relativePath: ".codex-plugin/plugin.json", maxBytes: 128 }];
    const protocolFailure = {
      provider: "codex",
      operation: "inventory",
      reason: "ProtocolFailed",
      commandPhase: "command-returned",
    };

    const clean = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(clean.plugins.map((entry) => entry.selector)).toEqual(["cognition@rawr-hq"]);

    for (const stderr of [
      "Warning: failed to list remote marketplace plugins: secret-upstream-detail\n",
      "info: checking marketplaces\nWarning: failed to list remote marketplace plugins: secret-upstream-detail\n",
      "Warning: failed to list remote marketplace plugins:\r\n",
      "Warning: failed to list remote marketplace plugins:",
    ]) {
      await writeFile(stderrPath, stderr);
      const rejectedFailure = failure(
        await Effect.runPromiseExit(session.inventory({ observeMcpServers: false }))
      );
      expect(rejectedFailure).toMatchObject(protocolFailure);
      expect(String(rejectedFailure?.detail)).not.toContain("secret-upstream-detail");
    }

    await writeFile(
      stderrPath,
      "Warning: failed to list remote marketplace plugins: remote timed out\n"
    );
    expect(
      failure(
        await Effect.runPromiseExit(
          session.readPluginFiles({ selector: "cognition@rawr-hq", files })
        )
      )
    ).toMatchObject(protocolFailure);
    expect(
      failure(
        await Effect.runPromiseExit(
          session.readPluginFileBatches({
            plugins: [
              { selector: "cognition@rawr-hq", files },
              { selector: "other@openai-curated", files },
            ],
          })
        )
      )
    ).toMatchObject(protocolFailure);

    for (const nearMatch of [
      " Warning: failed to list remote marketplace plugins: leading space\n",
      "info: Warning: failed to list remote marketplace plugins: mid-line\n",
      "warning: failed to list remote marketplace plugins: lowercase\n",
      "Warning: failed to list remote marketplace plugins without colon\n",
      "Warning: failed to list remote marketplace plugin: singular\n",
      "Warning: unrelated marketplace notice\n",
    ]) {
      await writeFile(stderrPath, nearMatch);
      const observed = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
      expect(observed.plugins.map((entry) => entry.selector)).toEqual(["cognition@rawr-hq"]);
    }

    await writeProviderJson(fixture.home, "codex-marketplaces.json", {
      marketplaces: [{ name: "rawr-hq", root: path.join(fixture.home, "marketplace") }],
    });
    await writeFile(
      stderrPath,
      "Warning: failed to list remote marketplace plugins: remote timed out\n"
    );
    const scopedRead = await Effect.runPromise(
      session.readPluginFiles({ selector: "cognition@rawr-hq", files })
    );
    expect(scopedRead.files[0]?.kind).toBe("Read");
    expect((await commandLines(fixture.home)).at(-1)).toBe(
      "plugin list --json --marketplace rawr-hq"
    );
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

  it("observes the exact installed runtime cache only on request and reports incomplete reads", async () => {
    const fixture = await makeFixture();
    const root = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition", "1.2.3");
    const disabledRoot = path.join(
      fixture.home,
      "plugins",
      "cache",
      "rawr-hq",
      "disabled",
      "1.2.3"
    );
    const skill = path.join(root, "skills", "plan");
    await mkdir(path.join(root, ".codex-plugin"), { recursive: true });
    await mkdir(skill, { recursive: true });
    await mkdir(path.join(root, "support"));
    await mkdir(path.join(disabledRoot, ".codex-plugin"), { recursive: true });
    await mkdir(path.join(disabledRoot, "hooks"));
    await writeFile(
      path.join(root, ".codex-plugin", "plugin.json"),
      JSON.stringify({
        name: "cognition",
        hooks: "./support/events.json",
      })
    );
    await writeFile(
      path.join(disabledRoot, ".codex-plugin", "plugin.json"),
      '{"name":"disabled"}\n'
    );
    for (const [file, command] of [
      [path.join(root, "support", "events.json"), "fixture-custom"],
      [path.join(disabledRoot, "hooks", "hooks.json"), "fixture-default"],
    ]) {
      await writeFile(
        file!,
        JSON.stringify({
          hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] },
        })
      );
    }
    await writeFile(
      path.join(skill, "SKILL.md"),
      "---\nname: plan\ndescription: Make a plan.\n---\n"
    );
    await writeFile(path.join(root, ".mcp.json"), '{"fixture":{"command":"fixture"}}\n');
    const unrelated = path.join(root, "large-image.png");
    await writeFile(unrelated, "");
    await truncate(unrelated, 1024 * 1024 + 1);
    await writeProviderJson(fixture.home, "codex-plugins.json", {
      installed: [
        { name: "cognition", installed: true, enabled: true },
        { name: "disabled", installed: true, enabled: false },
        { name: "residue", installed: false, enabled: true },
        { name: "unknown", installed: true, enabled: null },
      ].map((plugin) => ({
        ...plugin,
        pluginId: `${plugin.name}@rawr-hq`,
        marketplaceName: "rawr-hq",
        version: "1.2.3",
      })),
    });
    const session = await acquire(fixture);
    const ordinary = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(ordinary.plugins.every((plugin) => plugin.runtime === undefined)).toBe(true);

    const optedIn = () =>
      Effect.runPromise(
        session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
      );
    const complete = await optedIn();
    expect(complete.plugins.find((plugin) => plugin.name === "cognition")?.runtime).toMatchObject({
      capabilities: [
        { surface: "mcp", name: "fixture" },
        { surface: "skill", name: "cognition:plan" },
      ],
      hooks: [
        {
          event: "SessionStart",
          matcher: null,
          actionDigest: new Bun.CryptoHasher("sha256").update("fixture-custom").digest("hex"),
        },
      ],
      unobserved: [],
      hookExecutionTrust: "unobserved",
    });
    expect(complete.plugins.find((plugin) => plugin.name === "disabled")).toMatchObject({
      enabled: false,
      runtime: {
        hookExecutionTrust: "unobserved",
        hooks: [
          {
            event: "SessionStart",
            matcher: null,
            actionDigest: new Bun.CryptoHasher("sha256").update("fixture-default").digest("hex"),
          },
        ],
      },
    });
    expect(complete.plugins.find((plugin) => plugin.name === "residue")?.runtime).toBeUndefined();
    expect(
      complete.plugins.find((plugin) => plugin.name === "unknown")?.runtime?.unobserved
    ).toContain("Plugin enablement is unknown");

    const outsideSkill = path.join(fixture.root, "outside-skill");
    await mkdir(outsideSkill);
    await writeFile(
      path.join(outsideSkill, "SKILL.md"),
      "---\nname: outside\ndescription: This skill is outside the plugin root.\n---\n"
    );
    await symlink(outsideSkill, path.join(root, "skills", "outside"));
    const nestedSkill = path.join(skill, "nested", "unobserved", "SKILL.md");
    await mkdir(path.dirname(nestedSkill), { recursive: true });
    await writeFile(nestedSkill, "---\nname: nested\ndescription: Nested fixture.\n---\n");
    const oversized = path.join(root, "skills", "large", "SKILL.md");
    await mkdir(path.dirname(oversized), { recursive: true });
    await writeFile(oversized, "");
    await truncate(oversized, 1024 * 1024 + 1);
    const incomplete = (await optedIn()).plugins.find(
      (plugin) => plugin.name === "cognition"
    )?.runtime;
    expect(incomplete?.capabilities).toEqual(complete.plugins[0]?.runtime?.capabilities);
    expect(incomplete?.unobserved).toContain("A plugin runtime entry is aliased");
    expect(incomplete?.unobserved).toContain("Plugin runtime files exceeded the byte limit");
    expect(incomplete?.unobserved).toContain(
      "Unsupported skill layout in skills/plan/nested/unobserved/SKILL.md"
    );
    expect((await commandLines(fixture.home)).every((line) => line.startsWith("plugin "))).toBe(
      true
    );
  });

  it("observes foreign runtime first and keeps unrelated dependency trees out of the scan", async () => {
    const fixture = await makeFixture();
    const selected = { name: "a-selected", marketplaceName: "selected-hq" };
    const foreign = { name: "z-witness", marketplaceName: "other-hq" };
    for (const { name, marketplaceName } of [selected, foreign]) {
      const pluginRoot = path.join(fixture.home, "plugins", "cache", marketplaceName, name, "1");
      await mkdir(path.join(pluginRoot, ".codex-plugin"), { recursive: true });
      await writeFile(
        path.join(pluginRoot, ".codex-plugin", "plugin.json"),
        JSON.stringify({ name })
      );
      await writeFile(path.join(pluginRoot, ".mcp.json"), '{"shared":{"command":"fixture"}}\n');
    }
    const dependencyRoot = path.join(
      fixture.home,
      "plugins",
      "cache",
      selected.marketplaceName,
      selected.name,
      "1",
      "node_modules"
    );
    await mkdir(dependencyRoot);
    for (let offset = 0; offset < 2_100; offset += 50) {
      await Promise.all(
        Array.from({ length: 50 }, (_, index) =>
          writeFile(path.join(dependencyRoot, `dependency-${offset + index}.js`), "")
        )
      );
    }
    await writeProviderJson(fixture.home, "codex-plugins.json", {
      installed: [selected, foreign].map((plugin) => ({
        ...plugin,
        pluginId: `${plugin.name}@${plugin.marketplaceName}`,
        version: "1",
        installed: true,
        enabled: true,
      })),
    });
    const manifests = new Set<string>();
    const observed = await Effect.runPromise(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const traced = {
          ...fs,
          realPath: (candidate: string) => {
            if (candidate.endsWith("/.codex-plugin/plugin.json")) {
              manifests.add(path.basename(path.dirname(path.dirname(path.dirname(candidate)))));
            }
            return fs.realPath(candidate);
          },
        };
        const session = yield* makeCodexEffectPlatformNodeProvider({ command: fixture.command })
          .acquire({ home: fixture.home })
          .pipe(Effect.provideService(FileSystem.FileSystem, traced));
        return yield* session.inventory({
          observeMcpServers: false,
          observeRuntimeCapabilities: true,
          runtimeSelectedMarketplace: selected.marketplaceName,
        });
      }).pipe(Effect.provide(NodeServices.layer))
    );

    expect([...manifests]).toEqual([foreign.name, selected.name]);
    expect(observed.plugins.map(({ name }) => name)).toEqual([selected.name, foreign.name]);
    for (const plugin of observed.plugins) {
      expect(plugin.runtime).toMatchObject({
        capabilities: [{ surface: "mcp", name: "shared" }],
        unobserved: [],
      });
    }
  });

  it("reports an installed-disabled plugin's exact local catalog source inside its cache base", async () => {
    const fixture = await makeFixture();
    const manifestRoot = path.join(fixture.home, ".agents", "plugins");
    const cacheRoot = path.join(fixture.home, "plugins", "cache", "legacy-hq", "legacy");
    const sourceRelative = "plugins/cache/legacy-hq/legacy/0.9.0";
    const sourceRoot = path.join(fixture.home, sourceRelative);
    await mkdir(manifestRoot, { recursive: true });
    await mkdir(sourceRoot, { recursive: true });
    await writeFile(
      path.join(manifestRoot, "marketplace.json"),
      JSON.stringify({
        name: "legacy-hq",
        plugins: [
          { name: "legacy", source: { source: "local", path: `./${sourceRelative}` } },
          { name: "other", source: { source: "local", path: `./${sourceRelative}` } },
        ],
      })
    );
    await writeProviderJson(fixture.home, "codex-marketplaces.json", {
      marketplaces: [
        {
          name: "legacy-hq",
          root: fixture.home,
          marketplaceSource: { sourceType: "local", source: fixture.home },
        },
      ],
    });
    await writeProviderJson(fixture.home, "codex-plugins.json", {
      installed: ["legacy", "other"].map((name) => ({
        name,
        pluginId: `${name}@legacy-hq`,
        marketplaceName: "legacy-hq",
        installed: true,
        enabled: false,
        version: "1.0.0",
      })),
    });
    const session = await acquire(fixture);
    const ordinary = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(ordinary.plugins[0]?.localMarketplaceCacheOverlap).toBeUndefined();
    const observed = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
    );
    expect(observed.plugins[0]).toMatchObject({
      selector: "legacy@legacy-hq",
      installed: true,
      enabled: false,
      localMarketplaceCacheOverlap: { cacheRoot, sourceRoot },
    });
    expect(observed.plugins[0]?.runtime?.unobserved).toContain(
      "Installed plugin root is unavailable (Missing)"
    );
    expect(observed.plugins[1]?.localMarketplaceCacheOverlap).toBeUndefined();
    expect(observed.localMarketplaceCatalogCacheOverlaps).toEqual([]);

    await writeProviderJson(fixture.home, "codex-plugins.json", { installed: [] });
    const catalogOnly = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
    );
    expect(catalogOnly.plugins).toEqual([]);
    expect(catalogOnly.localMarketplaceCatalogCacheOverlaps).toEqual([
      { selector: "legacy@legacy-hq", cacheRoot, sourceRoot, registration: "unknown" },
    ]);
    expect(catalogOnly.codexLocalCatalogGaps).toEqual([]);
    await writeFile(
      path.join(manifestRoot, "marketplace.json"),
      JSON.stringify({
        name: "legacy-hq",
        plugins: [{ name: "legacy", source: { source: "local", path: sourceRelative } }],
      })
    );
    const unsupported = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
    );
    expect(unsupported.localMarketplaceCatalogCacheOverlaps).toEqual([]);
    expect(unsupported.codexLocalCatalogGaps).toEqual([
      { marketplaceIdentity: "legacy-hq", reason: "UnsupportedLocalSourcePath" },
    ]);
    await writeFile(path.join(manifestRoot, "marketplace.json"), "{invalid\n");
    const malformed = await Effect.runPromise(
      session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
    );
    expect(malformed.codexLocalCatalogGaps).toEqual([
      { marketplaceIdentity: "legacy-hq", reason: "MalformedCatalog" },
    ]);
  });

  it("names bounded missing local catalog sources while retaining readable siblings", async () => {
    const fixture = await makeFixture();
    const marketplace = "legacy-hq";
    const manifestRoot = path.join(fixture.home, ".agents", "plugins");
    const manifest = path.join(manifestRoot, "marketplace.json");
    const sourceRelative = (name: string) => `plugins/cache/${marketplace}/${name}/0.9.0`;
    const writeCatalog = (names: readonly string[]) =>
      writeFile(
        manifest,
        JSON.stringify({
          name: marketplace,
          plugins: names.map((name) => ({
            name,
            source: { source: "local", path: `./${sourceRelative(name)}` },
          })),
        })
      );
    const readable = "available";
    const restored = "RestoredPlugin";
    const unusable = "unusable";
    const missingNames = [
      restored,
      ...Array.from(
        { length: MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES },
        (_, index) => `missing-${String(index).padStart(4, "0")}`
      ),
    ];
    const readableRoot = path.join(fixture.home, sourceRelative(readable));
    const unusablePath = path.join(fixture.home, sourceRelative(unusable));
    await mkdir(manifestRoot, { recursive: true });
    await mkdir(readableRoot, { recursive: true });
    await mkdir(path.dirname(unusablePath), { recursive: true });
    await writeFile(unusablePath, "A local source must be a directory");
    await writeCatalog([readable, unusable, ...[...missingNames].reverse()]);
    await writeProviderJson(fixture.home, "codex-marketplaces.json", {
      marketplaces: [
        {
          name: marketplace,
          root: fixture.home,
          marketplaceSource: { sourceType: "local", source: fixture.home },
        },
      ],
    });
    await writeProviderJson(fixture.home, "codex-plugins.json", { installed: [] });
    const session = await acquire(fixture);
    const observe = () =>
      Effect.runPromise(
        session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
      );

    const catalog = await observe();
    expect(catalog.codexMissingLocalCatalogSources).toEqual({
      selectors: missingNames
        .slice(0, MAX_CODEX_MISSING_LOCAL_CATALOG_SOURCES)
        .map((name) => `${name}@${marketplace}`),
      additionalCount: 1,
    });
    const readableSource = {
      selector: `${readable}@${marketplace}`,
      cacheRoot: path.dirname(readableRoot),
      sourceRoot: readableRoot,
      registration: "unknown",
    } satisfies NonNullable<
      NativeProviderInventory["localMarketplaceCatalogCacheOverlaps"]
    >[number];
    expect(catalog.localMarketplaceCatalogCacheOverlaps).toEqual([readableSource]);

    await writeCatalog([readable, restored, unusable]);
    const removedRows = await observe();
    expect(removedRows.codexMissingLocalCatalogSources).toEqual({
      selectors: [`${restored}@${marketplace}`],
      additionalCount: 0,
    });
    await mkdir(path.join(fixture.home, sourceRelative(restored)), { recursive: true });
    const resolvedSource = await observe();
    expect(resolvedSource.codexMissingLocalCatalogSources).toBeUndefined();
    expect(resolvedSource.localMarketplaceCatalogCacheOverlaps).toContainEqual(readableSource);
    expect(resolvedSource.codexLocalCatalogGaps).toEqual([
      { marketplaceIdentity: marketplace, reason: "SourceUnavailable" },
    ]);

    await rm(manifest);
    const missingCatalog = await observe();
    expect(missingCatalog.codexMissingLocalCatalogSources).toBeUndefined();
    expect(missingCatalog.codexLocalCatalogGaps).toEqual([
      { marketplaceIdentity: marketplace, reason: "MissingCatalog" },
    ]);
    const aliasedManifest = path.join(manifestRoot, "other.json");
    await writeFile(aliasedManifest, "{}");
    await symlink(aliasedManifest, manifest);
    const unreadableCatalog = await observe();
    expect(unreadableCatalog.codexMissingLocalCatalogSources).toBeUndefined();
    expect(unreadableCatalog.codexLocalCatalogGaps).toEqual([
      { marketplaceIdentity: marketplace, reason: "UnreadableCatalog" },
    ]);
  });

  it("observes only structural Codex user skill overrides on runtime opt-in", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const config = path.join(fixture.home, "config.toml");
    const fixturePath = path.join(fixture.home, "fixture-private-sentinel");
    await writeFile(fixturePath, "private fixture bytes");
    await writeFile(
      config,
      [
        "[[skills.config]]",
        'name = "fixture:z-last"',
        "enabled = false",
        "[[skills.config]]",
        'name = "fixture:a-first"',
        "enabled = false",
        "[[skills.config]]",
        `path = ${JSON.stringify(fixturePath)}`,
        "enabled = false",
        "",
      ].join("\n")
    );
    const ordinary = await Effect.runPromise(session.inventory({ observeMcpServers: false }));
    expect(ordinary.codexSkillOverrides).toBeUndefined();
    expect(ordinary.localMarketplaceCatalogCacheOverlaps).toBeUndefined();
    const optedIn = () =>
      Effect.runPromise(
        session.inventory({ observeMcpServers: false, observeRuntimeCapabilities: true })
      );
    const observed = await optedIn();
    expect(observed.codexSkillOverrides).toEqual({
      names: ["fixture:a-first", "fixture:z-last"],
      hasPaths: false,
    });
    expect(JSON.stringify(observed)).not.toContain(fixturePath);

    const cachedSkill = path.join(
      fixture.home,
      "plugins",
      "cache",
      "other-hq",
      "unrelated",
      "1",
      "skills",
      "example",
      "SKILL.md"
    );
    await mkdir(path.dirname(cachedSkill), { recursive: true });
    await writeFile(cachedSkill, "fixture skill");
    await rm(fixturePath);
    await symlink(cachedSkill, fixturePath);
    expect((await optedIn()).codexSkillOverrides).toEqual({
      names: ["fixture:a-first", "fixture:z-last"],
      hasPaths: false,
      selectors: ["unrelated@other-hq"],
    });
    const unattributedPath = path.join(fixture.home, "plugins", "cache", "unattributed");
    await writeFile(unattributedPath, "fixture placeholder");
    const previousConfig = await readFile(config, "utf8");
    await writeFile(
      config,
      `${previousConfig}[[skills.config]]\npath = ${JSON.stringify(unattributedPath)}\nenabled = false\n`
    );
    expect((await optedIn()).codexSkillOverrides).toEqual({
      names: ["fixture:a-first", "fixture:z-last"],
      hasPaths: true,
      selectors: ["unrelated@other-hq"],
    });

    await writeFile(config, "[invalid\n");
    expect((await optedIn()).codexSkillOverrides?.unobserved).toEqual(["MalformedConfig"]);
    expect(
      failure(
        await Effect.runPromiseExit(
          session.inventory({
            observeMcpServers: false,
            observeRuntimeCapabilities: true,
            observePluginConfigForMarketplace: "rawr-hq",
          })
        )
      )
    ).toMatchObject({ reason: "ProtocolFailed" });

    await writeFile(config, "[[skills.config]]\nenabled = false\n");
    expect((await optedIn()).codexSkillOverrides?.unobserved).toEqual([
      "UnsupportedSkillOverrides",
    ]);
    const aliasedConfig = path.join(fixture.root, "other-config.toml");
    await writeFile(aliasedConfig, "");
    await rm(config);
    await symlink(aliasedConfig, config);
    expect((await optedIn()).codexSkillOverrides?.unobserved).toEqual(["UnreadableConfig"]);
    await rm(config);
    expect((await optedIn()).codexSkillOverrides).toEqual({ names: [], hasPaths: false });
  });

  it("reads cached plugin files after marketplace removal without consulting MCP config or ledger", async () => {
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

  it("reads many plugins' files against one native listing regardless of plugin count", async () => {
    const listingsFor = async (count: number) => {
      const fixture = await makeFixture();
      await writeProviderJson(fixture.home, "codex-marketplaces.json", {
        marketplaces: [{ name: "rawr-hq", root: path.join(fixture.home, "marketplace") }],
      });
      const names = Array.from({ length: count }, (_, index) => `member-${index}`);
      for (const name of names) {
        const root = path.join(fixture.home, "plugins", "cache", "rawr-hq", name, "1.0.0");
        await mkdir(path.join(root, ".codex-plugin"), { recursive: true });
        await writeFile(path.join(root, ".codex-plugin", "plugin.json"), `{"name":"${name}"}\n`);
      }
      await writeProviderJson(fixture.home, "codex-plugins.json", {
        installed: names.map((name) => ({
          pluginId: `${name}@rawr-hq`,
          name,
          marketplaceName: "rawr-hq",
          version: "1.0.0",
          installed: true,
          enabled: true,
        })),
      });
      const session = await acquire(fixture);
      const observed = await Effect.runPromise(
        session.readPluginFileBatches({
          plugins: [
            ...names.map((name) => ({
              selector: `${name}@rawr-hq`,
              files: [{ relativePath: ".codex-plugin/plugin.json", maxBytes: 128 }],
            })),
            {
              selector: "absent@rawr-hq",
              files: [{ relativePath: ".codex-plugin/plugin.json", maxBytes: 128 }],
            },
          ],
        })
      );
      return { names, observed, commands: await commandLines(fixture.home) };
    };

    const one = await listingsFor(1);
    const many = await listingsFor(13);

    expect(one.commands).toEqual([
      "plugin marketplace list --json",
      "plugin list --json --marketplace rawr-hq",
    ]);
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

    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const request = { relativePath: ".codex-plugin/plugin.json", maxBytes: 128 };
    const duplicated = await Effect.runPromiseExit(
      session.readPluginFileBatches({
        plugins: [
          { selector: "member-0@rawr-hq", files: [request] },
          { selector: "member-0@rawr-hq", files: [request] },
        ],
      })
    );
    expect(failure(duplicated)).toMatchObject({
      reason: "InvalidInput",
      commandPhase: "not-started",
    });
    expect(await Bun.file(path.join(fixture.home, "commands.log")).exists()).toBe(false);
  });

  it("uses the full native listing when a file read spans marketplaces", async () => {
    const fixture = await makeFixture();
    const session = await acquire(fixture);
    const files = [{ relativePath: ".codex-plugin/plugin.json", maxBytes: 128 }];
    await Effect.runPromise(
      session.readPluginFileBatches({
        plugins: [
          { selector: "one@rawr-hq", files },
          { selector: "two@openai-curated-remote", files },
        ],
      })
    );
    expect(await commandLines(fixture.home)).toEqual([
      "plugin marketplace list --json",
      "plugin list --json",
    ]);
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
      "readPluginFileBatches",
      "readPluginFiles",
      "removeMarketplace",
      "removeMcpServer",
      "removePlugin",
    ]);
  });
});

function localRow(name: string, marketplaceName: string) {
  return {
    pluginId: name + "@" + marketplaceName,
    name,
    marketplaceName,
    installed: true,
    enabled: false,
    source: { source: "npm", package: name },
  };
}

async function makeLocalFixture(names: readonly string[]) {
  const fixture = await makeFixture();
  const { command, home, root } = fixture;
  const userHome = path.join(root, "user");
  const trace = path.join(root, "trace");
  await mkdir(userHome);
  await writeProviderJson(home, "markets.json", {
    marketplaces: names.map((name) => ({ name, root: home })),
  });
  for (const name of new Set(names)) {
    if (/^[A-Za-z0-9_-]+$/u.test(name))
      await writeProviderJson(home, name + ".json", { installed: [] });
  }
  await writeFile(
    command,
    `#!/bin/sh
set -eu
root=$(dirname "$0")
printf '%s\\n' "$*" >> "$root/trace"
for directory in "$CODEX_HOME" "$HOME"; do
  if /bin/mkdir "$directory/write-witness" 2>/dev/null; then exit 71; fi
done
case "$*" in
  "plugin marketplace list --json")
    if [ -f "$CODEX_HOME/warn" ]; then echo "Warning: incomplete discovery" >&2; fi
    /bin/cat "$CODEX_HOME/markets.json" ;;
  "plugin list --marketplace "*" --json")
    if [ -f "$CODEX_HOME/$4.hang" ]; then
      trap '' TERM
      /bin/sleep 20 &
      child=$!
      printf '%s\\n' "$$" "$child" > "$root/pids"
      wait "$child"
    fi
    if [ -f "$CODEX_HOME/$4.warning" ]; then /bin/cat "$CODEX_HOME/$4.warning" >&2; fi
    /bin/cat "$CODEX_HOME/$4.json" ;;
  *) exit 72 ;;
esac
`
  );
  const read = makeNodeCodexNativeAgentProviderResource({ command }).listLocalPlugins({ home });
  return {
    ...fixture,
    config: path.join(home, "config.toml"),
    userHome,
    trace,
    list: () => withEnvironment({ HOME: userHome }, () => Effect.runPromise(read)),
  };
}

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

async function makeInstalledPluginFixture(registerMarketplace: boolean) {
  const fixture = await makeFixture();
  const pluginRoot = path.join(fixture.home, "plugins", "cache", "rawr-hq", "cognition", "1.2.3");
  await mkdir(path.join(pluginRoot, ".codex-plugin"), { recursive: true });
  await writeFile(path.join(pluginRoot, ".codex-plugin", "plugin.json"), '{"name":"cognition"}\n');
  if (registerMarketplace) {
    await writeProviderJson(fixture.home, "codex-marketplaces.json", {
      marketplaces: [{ name: "rawr-hq", root: path.join(fixture.home, "marketplace") }],
    });
  }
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
  return fixture;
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

function failure<A>(
  exit: Exit.Exit<A, NativeAgentProviderFailure>
): NativeAgentProviderFailure | undefined {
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
# The fixture’s Bun helpers must leave the caller home empty, including on macOS.
export BUN_RUNTIME_TRANSPILER_CACHE_PATH=0
provider_home="$CODEX_HOME"
test "$provider_home" = "$PWD" || exit 65
printf '%s\\n' "$*" >> "$provider_home/commands.log"
printf '%s|%s|%s|%s\\n' "$HOME" "$CODEX_HOME" "\${CLAUDE_CONFIG_DIR:-}" "\${PATH:+set}" >> "$provider_home/env.log"
printf 'start:%s\\n' "$*" >> "$provider_home/events.log"
sleep 0.02
case "$*" in
  "--version") printf '%s\\n' 'codex-cli 0.144.6' ;;
  "plugin marketplace list --json")
    if [ -f "$provider_home/codex-marketplace-list.wait" ]; then
      printf '%s\\n' 'ready:marketplace-list' >> "$provider_home/events.log"
      while [ -f "$provider_home/codex-marketplace-list.wait" ]; do sleep 0.01; done
    fi
    if [ -f "$provider_home/codex-marketplaces.json" ]; then cat "$provider_home/codex-marketplaces.json"; else printf '%s\\n' '{"marketplaces":[]}'; fi ;;
  "plugin list --json"|"plugin list --json --marketplace "*)
    if [ -f "$provider_home/codex-plugin-list.wait" ]; then
      printf '%s\\n' 'ready:plugin-list' >> "$provider_home/events.log"
      while [ -f "$provider_home/codex-plugin-list.wait" ]; do sleep 0.01; done
    fi
    if [ -f "$provider_home/codex-plugin-list.stderr" ]; then cat "$provider_home/codex-plugin-list.stderr" >&2; fi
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
