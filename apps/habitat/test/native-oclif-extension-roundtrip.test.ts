import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

type CommandResult = Readonly<{
  exitCode: number;
  stderr: string;
  stdout: string;
}>;

type PluginEntry = Readonly<{
  commandIDs?: readonly string[];
  name?: string;
  root?: string;
  type?: string;
  version?: string;
}>;

type PublishedPackageVersion = Readonly<{
  filename: string;
  manifest: Record<string, unknown>;
  tarball: Buffer;
  version: string;
}>;

const FIXTURE_PREFIX = "habitat-native-oclif-";
const cliRoot = fileURLToPath(new URL("..", import.meta.url));
const workspaceRoot = fileURLToPath(new URL("../../..", import.meta.url));
const sdkRoot = path.join(workspaceRoot, "packages/core/sdk");
const oclifCoreSource = path.dirname(
  createRequire(path.join(cliRoot, "package.json")).resolve("@oclif/core/package.json")
);
const temporaryParent = await realpath(tmpdir());
const gitLocalEnvironmentVariables = execFileSync("git", ["rev-parse", "--local-env-vars"], {
  cwd: workspaceRoot,
  encoding: "utf8",
})
  .trim()
  .split("\n")
  .filter((name) => name.length > 0);
const bunExecutable = execFileSync("which", ["bun"], { encoding: "utf8" }).trim();
const canonicalCommandIds = [
  "plugins",
  "plugins:inspect",
  "plugins:install",
  "plugins:link",
  "plugins:reset",
  "plugins:uninstall",
  "plugins:update",
] as const;
const nativeAliases = {
  "plugins:install": ["plugins:add"],
  "plugins:uninstall": ["plugins:unlink", "plugins:remove"],
} as const;
const BUILTIN_TRUSTED_CONTROL_NAME = "@airbnb/node-memwatch";

let acceptanceRoot = "";
let isolatedFrozenConsumer = "";
let hoistedConsumer = "";
let habitatExecutable = "";
let guardDir = "";
let guardSpawnLog = "";
let scopedRegistryRequests: string[] = [];
let extRegistryRequests: string[] = [];
let extRegistryOrigin = "";
let extRegistryServer: Server | undefined;
let cliRegistryServer: Server | undefined;
let gitBareDir = "";
let httpTarballBuffer: Buffer = Buffer.alloc(0);

const registryVersions = new Map<
  string,
  { distTags: Record<string, string>; versions: Map<string, PublishedPackageVersion> }
>();

function registerPackageVersion(
  name: string,
  entry: PublishedPackageVersion,
  options: { readonly moveLatest?: boolean } = {}
): void {
  let record = registryVersions.get(name);
  if (!record) {
    record = { distTags: {}, versions: new Map() };
    registryVersions.set(name, record);
  }
  record.versions.set(entry.version, entry);
  if (options.moveLatest !== false || !("latest" in record.distTags)) {
    record.distTags.latest = entry.version;
  }
}

beforeAll(async () => {
  acceptanceRoot = await realpath(await mkdtemp(path.join(temporaryParent, FIXTURE_PREFIX)));
  guardDir = path.join(acceptanceRoot, "guard-bin");
  guardSpawnLog = path.join(acceptanceRoot, "guard-spawns.log");

  await Promise.all(
    [
      "packages",
      "guard-bin",
      "consumers/isolated-initial",
      "consumers/isolated-frozen",
      "consumers/hoisted-initial",
      "runtime/cache",
      "runtime/claude-home",
      "runtime/codex-home",
      "runtime/config",
      "runtime/data",
      "runtime/home",
      "runtime/tmp",
      "runtime/workspace",
      "fixtures",
    ].map((directory) => mkdir(path.join(acceptanceRoot, directory), { recursive: true }))
  );

  await writeFile(path.join(acceptanceRoot, "runtime/codex-home/sentinel"), "codex\n");
  await writeFile(path.join(acceptanceRoot, "runtime/claude-home/sentinel"), "claude\n");
  await writeFile(
    path.join(acceptanceRoot, "runtime/workspace/package.json"),
    `${JSON.stringify({ name: "hab17-empty-workspace", private: true }, null, 2)}\n`
  );

  for (const forbiddenTool of ["npm", "npx", "yarn"]) {
    await writeFile(
      path.join(guardDir, forbiddenTool),
      `#!/bin/sh\necho "${forbiddenTool} $*" >> "${guardSpawnLog}"\nexit 99\n`,
      { mode: 0o755 }
    );
  }

  const cliVersion = await packageVersion(path.join(cliRoot, "package.json"));
  const sdkVersion = await packageVersion(path.join(sdkRoot, "package.json"));
  expect(cliVersion).toBe(sdkVersion);

  const cliTarballPath = await packWithBun(cliRoot, `habitat-ai-cli-${cliVersion}.tgz`);
  const sdkTarballPath = await packWithBun(sdkRoot, `habitat-ai-sdk-${sdkVersion}.tgz`);
  const cliManifest = JSON.parse(await readFile(path.join(cliRoot, "package.json"), "utf8"));
  const sdkManifest = JSON.parse(await readFile(path.join(sdkRoot, "package.json"), "utf8"));
  const cliTarball = await readFile(cliTarballPath);
  const sdkTarball = await readFile(sdkTarballPath);

  const scopedRegistry = await startScopedCliRegistry([
    {
      name: "@habitat-ai/cli",
      version: cliVersion,
      filename: `habitat-ai-cli-${cliVersion}.tgz`,
      manifest: cliManifest,
      tarball: cliTarball,
    },
    {
      name: "@habitat-ai/sdk",
      version: sdkVersion,
      filename: `habitat-ai-sdk-${sdkVersion}.tgz`,
      manifest: sdkManifest,
      tarball: sdkTarball,
    },
  ]);
  cliRegistryServer = scopedRegistry.server;
  scopedRegistryRequests = scopedRegistry.requests;

  const bunfigContent = `[install.scopes]\n"@habitat-ai" = "${scopedRegistry.origin}"\n`;
  const consumerPackageJson = `${JSON.stringify(
    {
      name: "@fixture/habitat-native-oclif-consumer",
      private: true,
      packageManager: "bun@1.5.0",
      dependencies: {
        "@habitat-ai/cli": cliVersion,
      },
    },
    null,
    2
  )}\n`;

  const isolatedInitialConsumer = path.join(acceptanceRoot, "consumers/isolated-initial");
  isolatedFrozenConsumer = path.join(acceptanceRoot, "consumers/isolated-frozen");
  hoistedConsumer = path.join(acceptanceRoot, "consumers/hoisted-initial");

  for (const dir of [isolatedInitialConsumer, isolatedFrozenConsumer, hoistedConsumer]) {
    await writeFile(path.join(dir, "package.json"), consumerPackageJson);
    await writeFile(path.join(dir, "bunfig.toml"), bunfigContent);
  }

  // 1. Cold isolated install with fresh Bun cache
  const isolatedInitial = await run(
    bunExecutable,
    ["install", "--ignore-scripts", "--linker=isolated"],
    {
      cwd: isolatedInitialConsumer,
      env: { BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, "cache-isolated-initial") },
      timeoutMs: 180_000,
    }
  );
  expect(isolatedInitial, isolatedInitial.stderr || isolatedInitial.stdout).toMatchObject({
    exitCode: 0,
  });

  // 2. Fresh isolated frozen-lockfile install with brand-new dir + copied bun.lock + fresh cache
  await cp(
    path.join(isolatedInitialConsumer, "bun.lock"),
    path.join(isolatedFrozenConsumer, "bun.lock")
  );
  const isolatedFrozen = await run(
    bunExecutable,
    ["install", "--ignore-scripts", "--linker=isolated", "--frozen-lockfile"],
    {
      cwd: isolatedFrozenConsumer,
      env: { BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, "cache-isolated-frozen") },
      timeoutMs: 180_000,
    }
  );
  expect(isolatedFrozen, isolatedFrozen.stderr || isolatedFrozen.stdout).toMatchObject({
    exitCode: 0,
  });

  // 3. Hoisted install check (ensuring zero npm/npx leak into hoisted node_modules/.bin)
  const hoistedInitial = await run(
    bunExecutable,
    ["install", "--ignore-scripts", "--linker=hoisted"],
    {
      cwd: hoistedConsumer,
      env: { BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, "cache-hoisted-initial") },
      timeoutMs: 180_000,
    }
  );
  expect(hoistedInitial, hoistedInitial.stderr || hoistedInitial.stdout).toMatchObject({
    exitCode: 0,
  });

  habitatExecutable = path.join(isolatedFrozenConsumer, "node_modules/.bin/habitat");

  // Start the staged loopback extension registry + HTTP tarball + dumb-HTTP git server
  const extServer = await startExtensionFixtureServer();
  extRegistryServer = extServer.server;
  extRegistryOrigin = extServer.origin;
  extRegistryRequests = extServer.requests;

  // Build loopback git+http bare repo fixture
  const gitWorkDir = path.join(acceptanceRoot, "fixtures/git-ext-src");
  gitBareDir = path.join(acceptanceRoot, "fixtures/git-ext.git");
  await writeExtensionSource(gitWorkDir, {
    name: "@fixture/git-http-ext",
    version: "1.0.0",
    commandName: "git-http-cmd",
    output: "git http fixture 1.0.0",
  });
  await mkdir(gitBareDir, { recursive: true });
  execFileSync("git", ["init", "--bare", "--quiet", "--initial-branch=main"], {
    cwd: gitBareDir,
    env: cleanGitEnv(),
  });
  execFileSync("git", ["init", "--quiet", "--initial-branch=main"], {
    cwd: gitWorkDir,
    env: cleanGitEnv(),
  });
  execFileSync("git", ["add", "--all"], { cwd: gitWorkDir, env: cleanGitEnv() });
  execFileSync("git", ["commit", "--quiet", "-m", "initial"], {
    cwd: gitWorkDir,
    env: cleanGitEnv(),
  });
  execFileSync("git", ["push", "--quiet", gitBareDir, "main"], {
    cwd: gitWorkDir,
    env: cleanGitEnv(),
  });
  execFileSync("git", ["update-server-info"], { cwd: gitBareDir, env: cleanGitEnv() });

  // Build loopback HTTP tarball fixture
  const httpExtPkg = await buildPackedFixture({
    name: "@fixture/http-tarball-ext",
    version: "1.0.0",
    commandName: "http-tarball-cmd",
    output: "http tarball fixture 1.0.0",
  });
  httpTarballBuffer = httpExtPkg.tarball;
}, 240_000);

afterAll(async () => {
  await Promise.all([
    extRegistryServer
      ? new Promise<void>((resolve) => extRegistryServer!.close(() => resolve()))
      : Promise.resolve(),
    cliRegistryServer
      ? new Promise<void>((resolve) => cliRegistryServer!.close(() => resolve()))
      : Promise.resolve(),
  ]);
  if (acceptanceRoot !== "") {
    const root = acceptanceRoot;
    acceptanceRoot = "";
    await removeOwnedFixture(root);
  }
});

describe("installed Habitat native Bun external CLI extension lifecycle", () => {
  it("ships root-owned 7-command inventory with zero @oclif/plugin-plugins, npm, or third Habitat package", async () => {
    const installedCliRoot = await realpath(
      path.join(isolatedFrozenConsumer, "node_modules/@habitat-ai/cli")
    );
    const cliRequire = createRequire(path.join(installedCliRoot, "package.json"));
    const installedSdkRoot = await realpath(
      path.dirname(cliRequire.resolve("@habitat-ai/sdk/package.json"))
    );

    expect(isWithin(path.join(isolatedFrozenConsumer, "node_modules"), installedCliRoot)).toBe(
      true
    );
    expect(isWithin(path.join(isolatedFrozenConsumer, "node_modules"), installedSdkRoot)).toBe(
      true
    );
    expect((await readdir(path.dirname(installedCliRoot))).sort()).toEqual(["cli", "sdk"]);

    // Verify zero unexpected @habitat-ai scoped registry requests
    const unexpectedRequests = scopedRegistryRequests.filter(
      (req) =>
        !req.startsWith("/@habitat-ai/cli") &&
        !req.startsWith("/@habitat-ai%2fcli") &&
        !req.startsWith("/@habitat-ai/sdk") &&
        !req.startsWith("/@habitat-ai%2fsdk")
    );
    expect(unexpectedRequests).toEqual([]);

    // Neither isolated nor hoisted consumers carry @oclif/plugin-plugins, npm, or npx
    for (const consumer of [isolatedFrozenConsumer, hoistedConsumer]) {
      const bins = await readdir(path.join(consumer, "node_modules/.bin"));
      expect(bins).not.toContain("npm");
      expect(bins).not.toContain("npx");
      expect(existsSync(path.join(consumer, "node_modules/@oclif/plugin-plugins"))).toBe(false);
    }

    const cliPackage = JSON.parse(
      await readFile(path.join(installedCliRoot, "package.json"), "utf8")
    ) as {
      dependencies?: Readonly<Record<string, string>>;
      oclif?: { hooks?: Readonly<Record<string, unknown>>; plugins?: readonly string[] };
    };
    expect(cliPackage.dependencies?.["@oclif/plugin-plugins"]).toBeUndefined();
    expect(cliPackage.oclif?.plugins).toEqual(["@oclif/plugin-help"]);
    expect(cliPackage.oclif?.hooks?.update).toEqual({
      target: "./dist/oclif.js",
      identifier: "UPDATE_HOOK",
    });

    const manifest = JSON.parse(
      await readFile(path.join(installedCliRoot, "oclif.manifest.json"), "utf8")
    ) as {
      commands: Readonly<
        Record<string, { aliases?: readonly string[]; pluginName?: string; relativePath?: unknown }>
      >;
    };
    for (const id of canonicalCommandIds) {
      expect(manifest.commands[id]?.pluginName).toBe("@habitat-ai/cli");
      expect(manifest.commands[id]).not.toHaveProperty("relativePath");
      const help = await runHabitat([...id.split(":"), "--help"], {
        env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
      });
      expect(help, `${id}\n${help.stderr || help.stdout}`).toMatchObject({ exitCode: 0 });
    }
    expect(manifest.commands["plugins:install"]?.aliases).toEqual(nativeAliases["plugins:install"]);
    expect(manifest.commands["plugins:uninstall"]?.aliases).toEqual(
      nativeAliases["plugins:uninstall"]
    );
    expect(manifest.commands["version:check"]?.pluginName).toBe("@habitat-ai/cli");

    for (const alias of Object.values(nativeAliases).flat()) {
      const help = await runHabitat([...alias.split(":"), "--help"], {
        env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
      });
      expect(help, `${alias}\n${help.stderr || help.stdout}`).toMatchObject({ exitCode: 0 });
    }

    const inventedList = await runHabitat(["plugins", "list", "--help"], {
      env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
    });
    expect(inventedList.exitCode).toBe(2);

    // Core listing omits @oclif/plugin-plugins and succeeds with zero SDK startup
    const coreList = await runHabitat(["plugins", "--core", "--json"], {
      env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
    });
    expect(coreList, coreList.stderr).toMatchObject({ exitCode: 0 });
    const corePlugins = JSON.parse(coreList.stdout) as readonly PluginEntry[];
    expect(corePlugins.some((plugin) => plugin.name === "@oclif/plugin-plugins")).toBe(false);
    expect(corePlugins.some((plugin) => plugin.name === "@oclif/plugin-help")).toBe(true);
  });

  it("stages loopback 1.0.0 then 1.1.0 updates across dist-tag, range, exact pin, UPDATE_HOOK, inspect, and uninstall", async () => {
    const dataDir = await freshDataDir("staged-registry");
    const hookDataDir = await freshDataDir("staged-hook");

    const tag100 = await buildPackedFixture({
      name: "@fixture/ext-tag",
      version: "1.0.0",
      commandName: "ext-tag-cmd",
      output: "ext-tag 1.0.0",
    });
    const range100 = await buildPackedFixture({
      name: "@fixture/ext-range",
      version: "1.0.0",
      commandName: "ext-range-cmd",
      output: "ext-range 1.0.0",
    });
    const pin100 = await buildPackedFixture({
      name: "@fixture/ext-pin",
      version: "1.0.0",
      commandName: "ext-pin-cmd",
      output: "ext-pin 1.0.0",
    });
    const tag110 = await buildPackedFixture({
      name: "@fixture/ext-tag",
      version: "1.1.0",
      commandName: "ext-tag-cmd",
      output: "ext-tag 1.1.0",
    });
    const range110 = await buildPackedFixture({
      name: "@fixture/ext-range",
      version: "1.1.0",
      commandName: "ext-range-cmd",
      output: "ext-range 1.1.0",
    });
    const pin110 = await buildPackedFixture({
      name: "@fixture/ext-pin",
      version: "1.1.0",
      commandName: "ext-pin-cmd",
      output: "ext-pin 1.1.0",
    });

    // Stage 1: serve ONLY 1.0.0
    registerPackageVersion("@fixture/ext-tag", tag100, { moveLatest: true });
    registerPackageVersion("@fixture/ext-range", range100, { moveLatest: true });
    registerPackageVersion("@fixture/ext-pin", pin100, { moveLatest: true });

    for (const targetDataDir of [dataDir, hookDataDir]) {
      const addTag = await runHabitat(["plugins", "add", "@fixture/ext-tag", "--silent"], {
        dataDir: targetDataDir,
        registry: extRegistryOrigin,
        env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
      });
      expect(addTag, addTag.stderr || addTag.stdout).toMatchObject({ exitCode: 0 });

      const addRange = await runHabitat(
        ["plugins", "install", "@fixture/ext-range@^1.0.0", "--silent"],
        {
          dataDir: targetDataDir,
          registry: extRegistryOrigin,
          env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
        }
      );
      expect(addRange, addRange.stderr || addRange.stdout).toMatchObject({ exitCode: 0 });

      const addPin = await runHabitat(
        ["plugins", "install", "@fixture/ext-pin@1.0.0", "--silent"],
        {
          dataDir: targetDataDir,
          registry: extRegistryOrigin,
          env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
        }
      );
      expect(addPin, addPin.stderr || addPin.stdout).toMatchObject({ exitCode: 0 });
    }

    // Verify all 3 invoke 1.0.0 and inspect works
    for (const [cmd, expected] of [
      ["ext-tag-cmd", "ext-tag 1.0.0\n"],
      ["ext-range-cmd", "ext-range 1.0.0\n"],
      ["ext-pin-cmd", "ext-pin 1.0.0\n"],
    ] as const) {
      const invoked = await runHabitat([cmd], {
        dataDir,
        env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
      });
      expect(invoked, invoked.stderr).toMatchObject({ exitCode: 0, stdout: expected });
    }

    const inspected = await runHabitat(["plugins", "inspect", "@fixture/ext-tag", "--json"], {
      dataDir,
      env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
    });
    expect(inspected, inspected.stderr).toMatchObject({ exitCode: 0 });
    expect(JSON.parse(inspected.stdout)).toEqual([
      expect.objectContaining({
        name: "@fixture/ext-tag",
        type: "user",
        version: "1.0.0",
        commandIDs: ["ext-tag-cmd"],
      }),
    ]);

    // Stage 2: publish 1.1.0 and move latest to 1.1.0 BEFORE both tag and range updates
    registerPackageVersion("@fixture/ext-tag", tag110, { moveLatest: true });
    registerPackageVersion("@fixture/ext-range", range110, { moveLatest: true });
    registerPackageVersion("@fixture/ext-pin", pin110, { moveLatest: true });

    const updated = await runHabitat(["plugins", "update"], {
      dataDir,
      registry: extRegistryOrigin,
      env: { HABITAT_COMMAND_TIMEOUT_MS: "0" },
    });
    expect(updated, updated.stderr || updated.stdout).toMatchObject({ exitCode: 0 });

    // Tag & range advanced to 1.1.0; exact pin stayed at 1.0.0
    expect(await runHabitat(["ext-tag-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "ext-tag 1.1.0\n",
    });
    expect(await runHabitat(["ext-range-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "ext-range 1.1.0\n",
    });
    expect(await runHabitat(["ext-pin-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "ext-pin 1.0.0\n",
    });

    // Native UPDATE_HOOK via stock Config.load({ root }) updates hookDataDir with zero SDK startup
    const installedCliRoot = await realpath(
      path.join(isolatedFrozenConsumer, "node_modules/@habitat-ai/cli")
    );
    const hookRun = await run(
      bunExecutable,
      [
        "-e",
        `import { createRequire } from "node:module";
         const { Config } = createRequire(${JSON.stringify(path.join(installedCliRoot, "package.json"))})("@oclif/core");
         const config = await Config.load({ root: ${JSON.stringify(installedCliRoot)} });
         const res = await config.runHook("update", {});
         if (res.failures.length > 0) { console.error(res.failures[0].error); process.exit(1); }
         if (res.successes.length !== 1) { console.error("expected 1 update hook success"); process.exit(1); }`,
      ],
      {
        cwd: isolatedFrozenConsumer,
        env: {
          HABITAT_DATA_DIR: hookDataDir,
          HABITAT_NPM_REGISTRY: extRegistryOrigin,
          HABITAT_COMMAND_TIMEOUT_MS: "0",
        },
      }
    );
    expect(hookRun, hookRun.stderr || hookRun.stdout).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["ext-tag-cmd"], { dataDir: hookDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "ext-tag 1.1.0\n",
    });
    expect(await runHabitat(["ext-range-cmd"], { dataDir: hookDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "ext-range 1.1.0\n",
    });
    expect(await runHabitat(["ext-pin-cmd"], { dataDir: hookDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "ext-pin 1.0.0\n",
    });

    // Uninstall via canonical command and aliases; verify undiscoverable in a new process
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/ext-tag"], { dataDir })
    ).toMatchObject({
      exitCode: 0,
    });
    expect(
      await runHabitat(["plugins", "remove", "@fixture/ext-range"], { dataDir })
    ).toMatchObject({
      exitCode: 0,
    });
    expect(await runHabitat(["plugins", "unlink", "@fixture/ext-pin"], { dataDir })).toMatchObject({
      exitCode: 0,
    });
    const missing = await runHabitat(["ext-tag-cmd"], { dataDir });
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr).toContain("command ext-tag-cmd not found");
  }, 180_000);

  it("supports file:, file://, explicit relative path, HTTP tarball, and git+http while rolling back rejected forms, plain non-Oclif packages, and saved unsupported sources", async () => {
    const dataDir = await freshDataDir("inputs-and-rollback");
    const fileExt = await buildPackedFixture({
      name: "@fixture/file-ext",
      version: "1.0.0",
      commandName: "file-ext-cmd",
      output: "file ext 1.0.0",
    });
    const relExt = await buildPackedFixture({
      name: "@fixture/explicit-rel-ext",
      version: "1.0.0",
      commandName: "explicit-rel-cmd",
      output: "explicit rel ext 1.0.0",
    });
    const relTarballPath = path.join(acceptanceRoot, "packages", relExt.filename);
    const fileTarballPath = path.join(acceptanceRoot, "packages", fileExt.filename);

    // 1. file:// URL install
    expect(
      await runHabitat(["plugins", "install", pathToFileURL(fileTarballPath).href, "--silent"], {
        dataDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["file-ext-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "file ext 1.0.0\n",
    });

    // 2. Explicit relative local path (`../...`) install
    const explicitRelative = path.relative(
      path.join(acceptanceRoot, "runtime/workspace"),
      relTarballPath
    );
    expect(explicitRelative.startsWith("../")).toBe(true);
    expect(
      await runHabitat(["plugins", "install", explicitRelative, "--silent"], {
        dataDir,
        cwd: path.join(acceptanceRoot, "runtime/workspace"),
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["explicit-rel-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "explicit rel ext 1.0.0\n",
    });

    // 3. Loopback HTTP tarball install
    expect(
      await runHabitat(
        ["plugins", "install", `${extRegistryOrigin}/tarballs/http-ext.tgz`, "--silent"],
        {
          dataDir,
        }
      )
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["http-tarball-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "http tarball fixture 1.0.0\n",
    });

    // 4. Loopback git+http install
    expect(
      await runHabitat(
        ["plugins", "install", `git+${extRegistryOrigin}/git/git-ext.git`, "--silent"],
        {
          dataDir,
        }
      )
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["git-http-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "git http fixture 1.0.0\n",
    });

    // 5. Rejected installer forms (standalone git+file://, git://, @tag suffix, and leading-dash):
    //    CLIError + full dataDir preservation without echoing raw stored URLs
    const beforeRejectedPjson = await readFile(path.join(dataDir, "package.json"), "utf8");
    const beforeRejectedLock = await readFile(path.join(dataDir, "bun.lock"), "utf8");
    for (const badSpec of [
      `git+file://${gitBareDir}`,
      "git://127.0.0.1/invalid.git",
      `@fixture/bad-suffix@git+file://${gitBareDir}`,
      "@fixture/bad-suffix@git://127.0.0.1/invalid.git",
    ]) {
      const bad = await runHabitat(["plugins", "install", badSpec], { dataDir });
      expect(bad.exitCode, badSpec).not.toBe(0);
      expect(bad.stderr, badSpec).toContain("Unsupported plugin specifier");
      expect(await readFile(path.join(dataDir, "package.json"), "utf8")).toBe(beforeRejectedPjson);
      expect(await readFile(path.join(dataDir, "bun.lock"), "utf8")).toBe(beforeRejectedLock);
    }
    const dashRejected = await runHabitat(["plugins", "install", "--", "--evil-flag"], { dataDir });
    expect(dashRejected.exitCode).not.toBe(0);
    expect(unwrapOclifWarn(dashRejected.stderr)).toContain('must not start with "-"');
    expect(await readFile(path.join(dataDir, "package.json"), "utf8")).toBe(beforeRejectedPjson);
    expect(await readFile(path.join(dataDir, "bun.lock"), "utf8")).toBe(beforeRejectedLock);

    // 6. Plain non-Oclif package rollback (Config.valid === false)
    const plainMarkerDir = path.join(acceptanceRoot, "plain-marker");
    await mkdir(plainMarkerDir, { recursive: true });
    const plainMarkerFile = path.join(plainMarkerDir, "ran.txt");
    const plainPkg = await buildPackedFixture({
      name: "@fixture/plain-non-oclif",
      version: "1.0.0",
      includeOclif: false,
      postinstallScript: `node -e 'require("node:fs").writeFileSync(${JSON.stringify(plainMarkerFile)}, "ran")'`,
    });
    const plainTarballPath = path.join(acceptanceRoot, "packages", plainPkg.filename);

    // Pinned Bun control: proves Bun itself mutates dependencies & lock for this plain package
    const controlDir = await freshDataDir("plain-control");
    await writeFile(
      path.join(controlDir, "package.json"),
      JSON.stringify({ name: "plain-control", private: true, dependencies: {} }, null, 2)
    );
    const bunControl = await run(bunExecutable, ["add", "--omit=dev", plainTarballPath], {
      cwd: controlDir,
    });
    expect(bunControl.exitCode).toBe(0);
    expect(
      existsSync(path.join(controlDir, "node_modules/@fixture/plain-non-oclif/package.json"))
    ).toBe(true);

    // Habitat rejects plain package on Config.valid === false and rolls back Bun-lock root cleanly
    const plainRejected = await runHabitat(["plugins", "install", plainTarballPath], { dataDir });
    expect(plainRejected.exitCode).not.toBe(0);
    expect(plainRejected.stderr).toContain("plugin is invalid");
    expect(existsSync(path.join(dataDir, "node_modules/@fixture/plain-non-oclif"))).toBe(false);
    expect(await readFile(path.join(dataDir, "package.json"), "utf8")).toBe(beforeRejectedPjson);
    expect(await readFile(path.join(dataDir, "bun.lock"), "utf8")).toBe(beforeRejectedLock);
    expect(await runHabitat(["file-ext-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "file ext 1.0.0\n",
    });

    // 7. Same-name forced replacement with invalid 2.0.0 (Config.valid === false):
    //    test BOTH a Bun-lock root AND an npm-lock-only root!
    const sameNameInvalid200 = await buildPackedFixture({
      name: "@fixture/file-ext",
      version: "2.0.0",
      includeOclif: false,
    });
    const sameNameInvalidPath = path.join(acceptanceRoot, "packages", sameNameInvalid200.filename);

    // 7a. Locked acceptance control: explicitly trusted fixture's postinstall writes a random
    //     UUID nonce inside its installed package; forced same-name invalid 2.0.0 replacement
    //     must restore the exact prior node_modules tree unchanged (exact saved nonce bytes +
    //     old command invocation, falsifying any lock rebuild that would drop or regenerate it).
    const lockedNonceDir = await freshDataDir("locked-nonce-rollback");
    const lockedNonce100 = await buildPackedFixture({
      name: "@fixture/locked-nonce-ext",
      version: "1.0.0",
      commandName: "locked-nonce-cmd",
      output: "locked nonce 1.0.0",
      postinstallScript: `node -e 'require("node:fs").writeFileSync(".postinstall-nonce", require("node:crypto").randomUUID())'`,
    });
    const lockedNonceInvalid200 = await buildPackedFixture({
      name: "@fixture/locked-nonce-ext",
      version: "2.0.0",
      includeOclif: false,
    });
    const lockedNonce100Path = path.join(acceptanceRoot, "packages", lockedNonce100.filename);
    const lockedNonceInvalidPath = path.join(
      acceptanceRoot,
      "packages",
      lockedNonceInvalid200.filename
    );
    await writeFile(
      path.join(lockedNonceDir, "package.json"),
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: ["@fixture/locked-nonce-ext"],
          oclif: { schema: 1, plugins: [] },
        },
        null,
        2
      )}\n`
    );
    expect(
      await runHabitat(["plugins", "install", lockedNonce100Path, "--silent"], {
        dataDir: lockedNonceDir,
      })
    ).toMatchObject({ exitCode: 0 });
    const noncePath = path.join(
      lockedNonceDir,
      "node_modules/@fixture/locked-nonce-ext/.postinstall-nonce"
    );
    const originalNonceBytes = await readFile(noncePath);
    expect(originalNonceBytes.length).toBeGreaterThan(0);
    const beforeLockedNoncePjson = await readFile(
      path.join(lockedNonceDir, "package.json"),
      "utf8"
    );
    const beforeLockedNonceLock = await readFile(path.join(lockedNonceDir, "bun.lock"), "utf8");

    const lockedNonceRejected = await runHabitat(
      ["plugins", "install", lockedNonceInvalidPath, "--force"],
      { dataDir: lockedNonceDir }
    );
    expect(lockedNonceRejected.exitCode).not.toBe(0);
    expect(lockedNonceRejected.stderr).toContain("plugin is invalid");
    expect(await readFile(noncePath)).toEqual(originalNonceBytes);
    expect(await readFile(path.join(lockedNonceDir, "package.json"), "utf8")).toBe(
      beforeLockedNoncePjson
    );
    expect(await readFile(path.join(lockedNonceDir, "bun.lock"), "utf8")).toBe(
      beforeLockedNonceLock
    );
    expect(await runHabitat(["locked-nonce-cmd"], { dataDir: lockedNonceDir })).toMatchObject({
      exitCode: 0,
      stdout: "locked nonce 1.0.0\n",
    });

    // Also verify forced invalid same-name replacement on the multi-plugin Bun-lock dataDir
    const bunLockSameName = await runHabitat(
      ["plugins", "install", sameNameInvalidPath, "--force"],
      { dataDir }
    );
    expect(bunLockSameName.exitCode).not.toBe(0);
    expect(bunLockSameName.stderr).toContain("plugin is invalid");
    expect(await runHabitat(["file-ext-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "file ext 1.0.0\n",
    });

    // 7b. npm-lock-only root (package-lock.json, NO bun.lock): forced invalid same-name
    //     replacement restores working 1.0.0 AND restores original lockfile shape (no bun.lock)!
    const npmLockDataDir = await freshDataDir("npm-lock-rollback");
    const npmLockPjson = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/file-ext": `file:${fileTarballPath}` },
        oclif: {
          schema: 1,
          plugins: [
            { name: "@fixture/file-ext", type: "user", url: pathToFileURL(fileTarballPath).href },
          ],
        },
      },
      null,
      2
    )}\n`;
    const npmLockContent = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": {
            name: "@habitat-ai/cli",
            dependencies: { "@fixture/file-ext": `file:${fileTarballPath}` },
          },
          "node_modules/@fixture/file-ext": {
            version: "1.0.0",
            resolved: pathToFileURL(fileTarballPath).href,
          },
        },
      },
      null,
      2
    )}\n`;
    await writeFile(path.join(npmLockDataDir, "package.json"), npmLockPjson);
    await writeFile(path.join(npmLockDataDir, "package-lock.json"), npmLockContent);
    // Seed working 1.0.0 in node_modules without leaving bun.lock
    const seedInstall = await run(bunExecutable, ["install", "--omit=dev", "--ignore-scripts"], {
      cwd: npmLockDataDir,
    });
    expect(seedInstall.exitCode).toBe(0);
    await rm(path.join(npmLockDataDir, "bun.lock"), { force: true });
    expect(await runHabitat(["file-ext-cmd"], { dataDir: npmLockDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "file ext 1.0.0\n",
    });

    const npmLockSentinel = path.join(
      npmLockDataDir,
      "node_modules/@fixture/file-ext/.generated-sentinel"
    );
    await writeFile(npmLockSentinel, "prior-npm-era-generated-output\n");
    const npmLockFailed = await runHabitat(["plugins", "install", sameNameInvalidPath, "--force"], {
      dataDir: npmLockDataDir,
    });
    expect(npmLockFailed.exitCode).not.toBe(0);
    expect(npmLockFailed.stderr).toContain("plugin is invalid");
    expect(existsSync(path.join(npmLockDataDir, "bun.lock"))).toBe(false);
    expect(await readFile(path.join(npmLockDataDir, "package-lock.json"), "utf8")).toBe(
      npmLockContent
    );
    expect(await readFile(path.join(npmLockDataDir, "package.json"), "utf8")).toBe(npmLockPjson);
    expect(await readFile(npmLockSentinel, "utf8")).toBe("prior-npm-era-generated-output\n");
    expect(await runHabitat(["file-ext-cmd"], { dataDir: npmLockDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "file ext 1.0.0\n",
    });

    // 8. Saved unsupported sources (R1 + R2):
    //    8a. Registration-only unsupported url AND tag (not in manifest dependencies):
    //        plugins:update and UPDATE_HOOK warn, preserve registrations, and advance an eligible
    //        1.0.0 -> 1.1.0 registry extension; BOTH soft reset --reinstall and reset --hard
    //        --reinstall refuse BEFORE any data mutation!
    const regOnlyEligible100 = await buildPackedFixture({
      name: "@fixture/r2-eligible",
      version: "1.0.0",
      commandName: "r2-eligible-cmd",
      output: "r2 eligible 1.0.0",
    });
    const regOnlyEligible110 = await buildPackedFixture({
      name: "@fixture/r2-eligible",
      version: "1.1.0",
      commandName: "r2-eligible-cmd",
      output: "r2 eligible 1.1.0",
    });
    registerPackageVersion("@fixture/r2-eligible", regOnlyEligible100, { moveLatest: true });

    const savedUnsupportedDir = await freshDataDir("saved-unsupported-reg-only");
    expect(
      await runHabitat(["plugins", "install", "@fixture/r2-eligible", "--silent"], {
        dataDir: savedUnsupportedDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["r2-eligible-cmd"], { dataDir: savedUnsupportedDir })).toMatchObject({
      exitCode: 0,
      stdout: "r2 eligible 1.0.0\n",
    });

    // Inject registration-only unsupported url AND tag entries (NOT in dependencies)
    const savedPjson = JSON.parse(
      await readFile(path.join(savedUnsupportedDir, "package.json"), "utf8")
    ) as { oclif: { plugins: Record<string, unknown>[] } };
    savedPjson.oclif.plugins.push(
      {
        name: "@fixture/legacy-git-file",
        type: "user",
        url: `git+file://${gitBareDir}`,
      },
      {
        name: "@fixture/legacy-git-tag",
        type: "user",
        tag: "git://127.0.0.1/legacy-tag.git",
      }
    );
    await writeFile(
      path.join(savedUnsupportedDir, "package.json"),
      `${JSON.stringify(savedPjson, null, 2)}\n`
    );

    // Stage 1.1.0 for eligible entry: registration-only unsupported entries warn & remain preserved
    // while @fixture/r2-eligible advances from 1.0.0 to 1.1.0!
    registerPackageVersion("@fixture/r2-eligible", regOnlyEligible110, { moveLatest: true });
    const updateWithUnsupported = await runHabitat(["plugins", "update"], {
      dataDir: savedUnsupportedDir,
      registry: extRegistryOrigin,
    });
    expect(updateWithUnsupported.exitCode, updateWithUnsupported.stderr).toBe(0);
    expect(updateWithUnsupported.stderr).toContain("Skipping update for @fixture/legacy-git-file");
    expect(updateWithUnsupported.stderr).toContain("Skipping update for @fixture/legacy-git-tag");
    expect(await runHabitat(["r2-eligible-cmd"], { dataDir: savedUnsupportedDir })).toMatchObject({
      exitCode: 0,
      stdout: "r2 eligible 1.1.0\n",
    });
    const afterUpdatePjson = JSON.parse(
      await readFile(path.join(savedUnsupportedDir, "package.json"), "utf8")
    ) as { oclif: { plugins: { name: string; url?: string; tag?: string }[] } };
    expect(
      afterUpdatePjson.oclif.plugins.some(
        (entry) => entry.name === "@fixture/legacy-git-file" && entry.url?.startsWith("git+file://")
      )
    ).toBe(true);
    expect(
      afterUpdatePjson.oclif.plugins.some(
        (entry) => entry.name === "@fixture/legacy-git-tag" && entry.tag?.startsWith("git://")
      )
    ).toBe(true);

    // BOTH soft reset --reinstall AND reset --hard --reinstall refuse BEFORE any data mutation!
    const preResetDigest = await digestDirectory(savedUnsupportedDir);
    for (const resetArgs of [
      ["plugins", "reset", "--reinstall"],
      ["plugins", "reset", "--hard", "--reinstall"],
    ] as const) {
      const blockedReinstall = await runHabitat(resetArgs, {
        dataDir: savedUnsupportedDir,
        registry: extRegistryOrigin,
      });
      expect(blockedReinstall.exitCode, resetArgs.join(" ")).not.toBe(0);
      expect(blockedReinstall.stderr, resetArgs.join(" ")).toContain("@fixture/legacy-git-file");
      expect(await digestDirectory(savedUnsupportedDir), resetArgs.join(" ")).toBe(preResetDigest);
    }

    // Remove the url-based entry, leaving ONLY the tag-encoded unsupported entry, and prove soft
    // reset --reinstall STILL refuses on the unsupported tag before any mutation!
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/legacy-git-file"], {
        dataDir: savedUnsupportedDir,
      })
    ).toMatchObject({ exitCode: 0 });
    const preTagResetDigest = await digestDirectory(savedUnsupportedDir);
    const blockedSoftTagReinstall = await runHabitat(["plugins", "reset", "--reinstall"], {
      dataDir: savedUnsupportedDir,
      registry: extRegistryOrigin,
    });
    expect(blockedSoftTagReinstall.exitCode).not.toBe(0);
    expect(blockedSoftTagReinstall.stderr).toContain("@fixture/legacy-git-tag");
    expect(await digestDirectory(savedUnsupportedDir)).toBe(preTagResetDigest);

    // Normal uninstall and normal reset --hard (without --reinstall) remain available
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/legacy-git-tag"], {
        dataDir: savedUnsupportedDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "reset", "--hard"], { dataDir: savedUnsupportedDir })
    ).toMatchObject({ exitCode: 0 });
    expect(existsSync(path.join(savedUnsupportedDir, "package.json"))).toBe(false);

    //    8b. Real installed legacy package whose unsupported git+file:// or git:// stays in
    //        dataDir/package.json `dependencies` alongside an eligible 1.0.0 extension:
    //        - `plugins update` refuses nonzero with CLIError naming dependency + remediation
    //        - `UPDATE_HOOK` warns with the same dependency + remediation and exits 0
    //        - Both leave dataDir and node_modules byte-identical with zero network attempts
    //        - After `plugins uninstall <legacy>`, `plugins update` advances eligible 1.0.0 -> 1.1.0!
    const installedCliRoot = await realpath(
      path.join(isolatedFrozenConsumer, "node_modules/@habitat-ai/cli")
    );
    const legacyInstalledPkg = await buildPackedFixture({
      name: "@fixture/legacy-dep-installed",
      version: "1.0.0",
      commandName: "legacy-dep-cmd",
      output: "legacy dep 1.0.0",
    });
    const legacyInstalledPath = path.join(acceptanceRoot, "packages", legacyInstalledPkg.filename);
    const r2Blocked100 = await buildPackedFixture({
      name: "@fixture/r2-blocked-eligible",
      version: "1.0.0",
      commandName: "r2-blocked-cmd",
      output: "r2 blocked 1.0.0",
    });
    const r2Blocked110 = await buildPackedFixture({
      name: "@fixture/r2-blocked-eligible",
      version: "1.1.0",
      commandName: "r2-blocked-cmd",
      output: "r2 blocked 1.1.0",
    });

    for (const [label, unsupportedDepUrl, expectedScheme] of [
      ["git-file", `git+file://${gitBareDir}`, "git+file://"],
      ["git-proto", "git://127.0.0.1:9999/legacy-dep.git", "git://"],
    ] as const) {
      // Serve ONLY 1.0.0 while seeding this case
      registryVersions.delete("@fixture/r2-blocked-eligible");
      registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked100, { moveLatest: true });

      const mixedDir = await freshDataDir(`r2-manifest-dep-${label}`);
      expect(
        await runHabitat(["plugins", "install", "@fixture/r2-blocked-eligible", "--silent"], {
          dataDir: mixedDir,
          registry: extRegistryOrigin,
        })
      ).toMatchObject({ exitCode: 0 });
      expect(
        await runHabitat(["plugins", "install", legacyInstalledPath, "--silent"], {
          dataDir: mixedDir,
        })
      ).toMatchObject({ exitCode: 0 });
      // Verify BOTH plugins are genuinely installed and invocable
      expect(await runHabitat(["legacy-dep-cmd"], { dataDir: mixedDir })).toMatchObject({
        exitCode: 0,
        stdout: "legacy dep 1.0.0\n",
      });

      // Rewrite legacy dependency to the real npm-era unsupported git+file:// or git:// specifier
      const mixedPjson = JSON.parse(
        await readFile(path.join(mixedDir, "package.json"), "utf8")
      ) as {
        dependencies: Record<string, string>;
        oclif: { plugins: { name: string; type: string; url?: string }[] };
      };
      mixedPjson.dependencies["@fixture/legacy-dep-installed"] = unsupportedDepUrl;
      for (const entry of mixedPjson.oclif.plugins) {
        if (entry.name === "@fixture/legacy-dep-installed") {
          entry.url = unsupportedDepUrl;
        }
      }
      await writeFile(
        path.join(mixedDir, "package.json"),
        `${JSON.stringify(mixedPjson, null, 2)}\n`
      );

      // Now stage 1.1.0 on the loopback registry
      registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked110, { moveLatest: true });

      const beforeDigest = await digestDirectory(mixedDir);
      const requestsBeforeCmd = extRegistryRequests.length;

      // (i) `plugins update` MUST fail nonzero with precise CLIError and zero network requests
      const blockedUpdateCmd = await runHabitat(["plugins", "update"], {
        dataDir: mixedDir,
        registry: extRegistryOrigin,
      });
      expect(blockedUpdateCmd.exitCode, label).not.toBe(0);
      const blockedCmdText = unwrapOclifWarn(blockedUpdateCmd.stderr);
      expect(blockedCmdText, label).toContain("@fixture/legacy-dep-installed");
      expect(blockedCmdText, label).toContain(expectedScheme);
      expect(blockedCmdText, label).toContain("plugins uninstall @fixture/legacy-dep-installed");
      expect(extRegistryRequests.length, `${label} cmd zero network`).toBe(requestsBeforeCmd);
      expect(await digestDirectory(mixedDir), `${label} cmd untouched`).toBe(beforeDigest);

      // (ii) `UPDATE_HOOK` MUST warn with same dependency/remediation, exit 0, and leave state byte-identical
      const requestsBeforeHook = extRegistryRequests.length;
      const hookBlocked = await run(
        bunExecutable,
        [
          "-e",
          `import { createRequire } from "node:module";
           const { Config } = createRequire(${JSON.stringify(path.join(installedCliRoot, "package.json"))})("@oclif/core");
           const config = await Config.load({ root: ${JSON.stringify(installedCliRoot)} });
           const res = await config.runHook("update", {});
           if (res.failures.length > 0) { console.error(res.failures[0].error); process.exit(1); }
           if (res.successes.length !== 1) { console.error("expected 1 update hook success"); process.exit(1); }
           console.log("SURROUNDING_COMMAND_CONTINUED");`,
        ],
        {
          cwd: isolatedFrozenConsumer,
          env: {
            HABITAT_DATA_DIR: mixedDir,
            HABITAT_NPM_REGISTRY: extRegistryOrigin,
            HABITAT_COMMAND_TIMEOUT_MS: "0",
          },
        }
      );
      expect(hookBlocked.exitCode, `${label} hook stderr: ${hookBlocked.stderr}`).toBe(0);
      expect(hookBlocked.stdout).toContain("SURROUNDING_COMMAND_CONTINUED");
      const hookWarnText = unwrapOclifWarn(hookBlocked.stderr);
      expect(hookWarnText, `${label} hook warning prefix`).toContain("Warning:");
      expect(hookWarnText, label).toContain("@fixture/legacy-dep-installed");
      expect(hookWarnText, label).toContain(expectedScheme);
      expect(hookWarnText, label).toContain("plugins uninstall @fixture/legacy-dep-installed");
      expect(extRegistryRequests.length, `${label} hook zero network`).toBe(requestsBeforeHook);
      expect(await digestDirectory(mixedDir), `${label} hook untouched`).toBe(beforeDigest);

      // Both plugins still invoke 1.0.0 untouched
      expect(await runHabitat(["legacy-dep-cmd"], { dataDir: mixedDir })).toMatchObject({
        exitCode: 0,
        stdout: "legacy dep 1.0.0\n",
      });
      expect(await runHabitat(["r2-blocked-cmd"], { dataDir: mixedDir })).toMatchObject({
        exitCode: 0,
        stdout: "r2 blocked 1.0.0\n",
      });

      // (iii) Post-remediation positive control: uninstall the blocking legacy dep, then update
      //       advances @fixture/r2-blocked-eligible cleanly from 1.0.0 -> 1.1.0!
      expect(
        await runHabitat(["plugins", "uninstall", "@fixture/legacy-dep-installed"], {
          dataDir: mixedDir,
        })
      ).toMatchObject({ exitCode: 0 });
      const postRemediationUpdate = await runHabitat(["plugins", "update"], {
        dataDir: mixedDir,
        registry: extRegistryOrigin,
      });
      expect(postRemediationUpdate, postRemediationUpdate.stderr).toMatchObject({ exitCode: 0 });
      expect(await runHabitat(["r2-blocked-cmd"], { dataDir: mixedDir })).toMatchObject({
        exitCode: 0,
        stdout: "r2 blocked 1.1.0\n",
      });
    }

    //    8c. Positive registration-only UPDATE_HOOK + legacy url-first active-source precedence (B + E):
    //        - Nonempty supported `url` + unsupported inactive `tag` replays the URL (advancing
    //          1.0.0 -> 1.1.0 on overwritten file: target) and preserves raw inactive `tag`
    //          byte-for-byte through BOTH `update` and `reset --hard --reinstall`!
    //        - Empty `url: ""` falls through to unsupported `tag`, where `UPDATE_HOOK` warns &
    //          preserves while advancing eligible entries, and soft/hard `reset --reinstall`
    //          refuses with CLIError and byte-identical digest!
    const urlFirstDir = await freshDataDir("url-first-precedence");
    const replayTarballPath = path.join(acceptanceRoot, "packages/fixture-url-replay-target.tgz");
    const replay100 = await buildPackedFixture({
      name: "@fixture/url-replay-ext",
      version: "1.0.0",
      commandName: "url-replay-cmd",
      output: "url replay 1.0.0",
    });
    const replay110 = await buildPackedFixture({
      name: "@fixture/url-replay-ext",
      version: "1.1.0",
      commandName: "url-replay-cmd",
      output: "url replay 1.1.0",
    });
    await writeFile(replayTarballPath, replay100.tarball);

    const hookPos100 = await buildPackedFixture({
      name: "@fixture/hook-regonly-eligible",
      version: "1.0.0",
      commandName: "hook-regonly-cmd",
      output: "hook regonly 1.0.0",
    });
    const hookPos110 = await buildPackedFixture({
      name: "@fixture/hook-regonly-eligible",
      version: "1.1.0",
      commandName: "hook-regonly-cmd",
      output: "hook regonly 1.1.0",
    });
    registerPackageVersion("@fixture/hook-regonly-eligible", hookPos100, { moveLatest: true });

    expect(
      await runHabitat(["plugins", "install", pathToFileURL(replayTarballPath).href, "--silent"], {
        dataDir: urlFirstDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "install", "@fixture/hook-regonly-eligible", "--silent"], {
        dataDir: urlFirstDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["url-replay-cmd"], { dataDir: urlFirstDir })).toMatchObject({
      exitCode: 0,
      stdout: "url replay 1.0.0\n",
    });

    // Attach inactive unsupported raw `tag` to the nonempty supported `url` record, plus an
    // empty-`url` registration whose active source falls through to an unsupported `tag`.
    const inactiveRawTag = "git+file:///inactive-legacy-tag";
    const urlFirstPjson = JSON.parse(
      await readFile(path.join(urlFirstDir, "package.json"), "utf8")
    ) as { oclif: { plugins: { name: string; type: string; url?: string; tag?: string }[] } };
    for (const entry of urlFirstPjson.oclif.plugins) {
      if (entry.name === "@fixture/url-replay-ext") {
        entry.tag = inactiveRawTag;
      }
    }
    urlFirstPjson.oclif.plugins.push({
      name: "@fixture/empty-url-unsupported-tag",
      type: "user",
      url: "",
      tag: "git://127.0.0.1/empty-url-tag.git",
    });
    await writeFile(
      path.join(urlFirstDir, "package.json"),
      `${JSON.stringify(urlFirstPjson, null, 2)}\n`
    );

    // Overwrite the SAME `file:` tarball target with 1.1.0 and stage 1.1.0 on the registry
    await writeFile(replayTarballPath, replay110.tarball);
    registerPackageVersion("@fixture/hook-regonly-eligible", hookPos110, { moveLatest: true });

    // Run positive registration-only UPDATE_HOOK: warns/preserves empty-url unsupported tag,
    // replays the nonempty supported URL (1.0.0 -> 1.1.0), preserves raw inactive tag byte-for-byte,
    // AND advances the eligible registry extension 1.0.0 -> 1.1.0!
    const hookPositive = await run(
      bunExecutable,
      [
        "-e",
        `import { createRequire } from "node:module";
         const { Config } = createRequire(${JSON.stringify(path.join(installedCliRoot, "package.json"))})("@oclif/core");
         const config = await Config.load({ root: ${JSON.stringify(installedCliRoot)} });
         const res = await config.runHook("update", {});
         if (res.failures.length > 0) { console.error(res.failures[0].error); process.exit(1); }
         if (res.successes.length !== 1) { console.error("expected 1 update hook success"); process.exit(1); }`,
      ],
      {
        cwd: isolatedFrozenConsumer,
        env: {
          HABITAT_DATA_DIR: urlFirstDir,
          HABITAT_NPM_REGISTRY: extRegistryOrigin,
          HABITAT_COMMAND_TIMEOUT_MS: "0",
        },
      }
    );
    expect(hookPositive.exitCode, hookPositive.stderr).toBe(0);
    expect(unwrapOclifWarn(hookPositive.stderr)).toContain(
      "Skipping update for @fixture/empty-url-unsupported-tag"
    );
    expect(await runHabitat(["url-replay-cmd"], { dataDir: urlFirstDir })).toMatchObject({
      exitCode: 0,
      stdout: "url replay 1.1.0\n",
    });
    expect(await runHabitat(["hook-regonly-cmd"], { dataDir: urlFirstDir })).toMatchObject({
      exitCode: 0,
      stdout: "hook regonly 1.1.0\n",
    });
    const afterHookUrlFirst = JSON.parse(
      await readFile(path.join(urlFirstDir, "package.json"), "utf8")
    ) as { oclif: { plugins: { name: string; url?: string; tag?: string }[] } };
    expect(
      afterHookUrlFirst.oclif.plugins.find((e) => e.name === "@fixture/url-replay-ext")?.tag
    ).toBe(inactiveRawTag);
    expect(
      afterHookUrlFirst.oclif.plugins.find((e) => e.name === "@fixture/empty-url-unsupported-tag")
    ).toMatchObject({ url: "", tag: "git://127.0.0.1/empty-url-tag.git" });

    // Empty-url + unsupported tag MUST block both soft and hard reset --reinstall before mutation
    const preEmptyUrlResetDigest = await digestDirectory(urlFirstDir);
    for (const resetArgs of [
      ["plugins", "reset", "--reinstall"],
      ["plugins", "reset", "--hard", "--reinstall"],
    ] as const) {
      const blocked = await runHabitat(resetArgs, { dataDir: urlFirstDir });
      expect(blocked.exitCode, resetArgs.join(" ")).not.toBe(0);
      expect(blocked.stderr, resetArgs.join(" ")).toContain("@fixture/empty-url-unsupported-tag");
      expect(await digestDirectory(urlFirstDir), resetArgs.join(" ")).toBe(preEmptyUrlResetDigest);
    }

    // Remove the empty-url entry, then run `reset --hard --reinstall`: nonempty supported URL +
    // inactive unsupported tag MUST succeed AND preserve `tag === inactiveRawTag` byte-for-byte!
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/empty-url-unsupported-tag"], {
        dataDir: urlFirstDir,
      })
    ).toMatchObject({ exitCode: 0 });
    const hardReinstallUrlFirst = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], {
      dataDir: urlFirstDir,
      registry: extRegistryOrigin,
    });
    expect(hardReinstallUrlFirst, hardReinstallUrlFirst.stderr).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["url-replay-cmd"], { dataDir: urlFirstDir })).toMatchObject({
      exitCode: 0,
      stdout: "url replay 1.1.0\n",
    });
    const afterReinstallUrlFirst = JSON.parse(
      await readFile(path.join(urlFirstDir, "package.json"), "utf8")
    ) as { oclif: { plugins: { name: string; url?: string; tag?: string }[] } };
    expect(
      afterReinstallUrlFirst.oclif.plugins.find((e) => e.name === "@fixture/url-replay-ext")?.tag
    ).toBe(inactiveRawTag);

    //        (b) Legacy npm-alias URL (`alias@npm:@fixture/host-ext`) reset preservation + fresh
    //            control: fresh `plugins install` registers tag-only (no `url`), while URL-driven
    //            `reset --hard --reinstall` preserves exact raw active `url` AND optional raw
    //            inactive `tag` (and omits `tag` when absent instead of persisting the parsed tag).
    const aliasHostPkg = await buildPackedFixture({
      name: "@fixture/alias-host-ext",
      version: "1.0.0",
      commandName: "alias-host-cmd",
      output: "alias host 1.0.0",
    });
    registerPackageVersion("@fixture/alias-host-ext", aliasHostPkg, { moveLatest: true });
    const aliasDir = await freshDataDir("alias-url-reinstall");
    expect(
      await runHabitat(["plugins", "install", "my-alias@npm:@fixture/alias-host-ext", "--silent"], {
        dataDir: aliasDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["alias-host-cmd"], { dataDir: aliasDir })).toMatchObject({
      exitCode: 0,
      stdout: "alias host 1.0.0\n",
    });
    const freshAliasPjson = JSON.parse(
      await readFile(path.join(aliasDir, "package.json"), "utf8")
    ) as { oclif: { plugins: { name: string; type: string; url?: string; tag?: string }[] } };
    const freshAliasEntry = freshAliasPjson.oclif.plugins.find((e) => e.name === "my-alias");
    expect(freshAliasEntry).toEqual({
      name: "my-alias",
      tag: "npm:@fixture/alias-host-ext",
      type: "user",
    });
    expect(Object.hasOwn(freshAliasEntry ?? {}, "url")).toBe(false);

    // Seed saved URL-backed npm-alias records (one with raw inactive tag, one with no tag)
    const inactiveAliasTag = "git+file:///inactive-alias-tag";
    freshAliasPjson.oclif.plugins = [
      {
        name: "my-alias",
        type: "user",
        url: "my-alias@npm:@fixture/alias-host-ext",
        tag: inactiveAliasTag,
      },
      {
        name: "my-alias-notag",
        type: "user",
        url: "my-alias-notag@npm:@fixture/alias-host-ext",
      },
    ];
    await writeFile(
      path.join(aliasDir, "package.json"),
      `${JSON.stringify(freshAliasPjson, null, 2)}\n`
    );
    const aliasHardReinstall = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], {
      dataDir: aliasDir,
      registry: extRegistryOrigin,
    });
    expect(aliasHardReinstall, aliasHardReinstall.stderr).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["alias-host-cmd"], { dataDir: aliasDir })).toMatchObject({
      exitCode: 0,
      stdout: "alias host 1.0.0\n",
    });
    const afterAliasReinstall = JSON.parse(
      await readFile(path.join(aliasDir, "package.json"), "utf8")
    ) as { oclif: { plugins: { name: string; type: string; url?: string; tag?: string }[] } };
    expect(afterAliasReinstall.oclif.plugins.find((e) => e.name === "my-alias")).toEqual({
      name: "my-alias",
      type: "user",
      url: "my-alias@npm:@fixture/alias-host-ext",
      tag: inactiveAliasTag,
    });
    const noTagEntry = afterAliasReinstall.oclif.plugins.find((e) => e.name === "my-alias-notag");
    expect(noTagEntry).toEqual({
      name: "my-alias-notag",
      type: "user",
      url: "my-alias-notag@npm:@fixture/alias-host-ext",
    });
    expect(Object.hasOwn(noTagEntry ?? {}, "tag")).toBe(false);

    //    8d. Shared manifest-blocker preflight & remediation (C):
    //        (i) TWO actual installed blockers (git+file:// and git://) -> update, hook, soft
    //            reset --reinstall, and hard reset --reinstall ALL name BOTH blockers and advise
    //            the required sequence: ONE `bun remove -- <a b>` in dataDir followed by exact
    //            `habitat plugins uninstall <a>` and `habitat plugins uninstall <b>` (no advice to
    //            soft reset without --reinstall); executing that advertised sequence allows
    //            eligible 1.0.0 -> 1.1.0 advancement!
    const multiBlockerDir = await freshDataDir("r2-two-blockers");
    const blockerAPkg = await buildPackedFixture({
      name: "@fixture/legacy-blocker-a",
      version: "1.0.0",
      commandName: "blocker-a-cmd",
      output: "blocker a 1.0.0",
    });
    const blockerBPkg = await buildPackedFixture({
      name: "@fixture/legacy-blocker-b",
      version: "1.0.0",
      commandName: "blocker-b-cmd",
      output: "blocker b 1.0.0",
    });
    const blockerAPath = path.join(acceptanceRoot, "packages", blockerAPkg.filename);
    const blockerBPath = path.join(acceptanceRoot, "packages", blockerBPkg.filename);

    registryVersions.delete("@fixture/r2-blocked-eligible");
    registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked100, { moveLatest: true });
    expect(
      await runHabitat(["plugins", "install", "@fixture/r2-blocked-eligible", "--silent"], {
        dataDir: multiBlockerDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "install", blockerAPath, "--silent"], {
        dataDir: multiBlockerDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "install", blockerBPath, "--silent"], {
        dataDir: multiBlockerDir,
      })
    ).toMatchObject({ exitCode: 0 });

    const multiPjson = JSON.parse(
      await readFile(path.join(multiBlockerDir, "package.json"), "utf8")
    ) as {
      dependencies: Record<string, string>;
      oclif: { plugins: { name: string; type: string; url?: string }[] };
    };
    multiPjson.dependencies["@fixture/legacy-blocker-a"] = `git+file://${gitBareDir}`;
    multiPjson.dependencies["@fixture/legacy-blocker-b"] = "git://127.0.0.1:9999/blocker-b.git";
    for (const entry of multiPjson.oclif.plugins) {
      if (entry.name === "@fixture/legacy-blocker-a") entry.url = `git+file://${gitBareDir}`;
      if (entry.name === "@fixture/legacy-blocker-b")
        entry.url = "git://127.0.0.1:9999/blocker-b.git";
    }
    await writeFile(
      path.join(multiBlockerDir, "package.json"),
      `${JSON.stringify(multiPjson, null, 2)}\n`
    );
    registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked110, { moveLatest: true });

    const multiBeforeDigest = await digestDirectory(multiBlockerDir);
    const expectedBunRemove = "bun remove -- @fixture/legacy-blocker-a @fixture/legacy-blocker-b";

    // Check plugins:update, plugins:reset --reinstall, and plugins:reset --hard --reinstall
    for (const cmdArgs of [
      ["plugins", "update"],
      ["plugins", "reset", "--reinstall"],
      ["plugins", "reset", "--hard", "--reinstall"],
    ] as const) {
      const res = await runHabitat(cmdArgs, {
        dataDir: multiBlockerDir,
        registry: extRegistryOrigin,
      });
      expect(res.exitCode, cmdArgs.join(" ")).not.toBe(0);
      const text = unwrapOclifWarn(res.stderr);
      expect(text, cmdArgs.join(" ")).toContain("@fixture/legacy-blocker-a");
      expect(text, cmdArgs.join(" ")).toContain("@fixture/legacy-blocker-b");
      expect(text, cmdArgs.join(" ")).toContain(expectedBunRemove);
      expect(text, cmdArgs.join(" ")).toContain(
        '"habitat plugins uninstall @fixture/legacy-blocker-a"'
      );
      expect(text, cmdArgs.join(" ")).toContain(
        '"habitat plugins uninstall @fixture/legacy-blocker-b"'
      );
      expect(text, cmdArgs.join(" ")).not.toContain('run "plugins:reset" without "--reinstall"');
      expect(await digestDirectory(multiBlockerDir), cmdArgs.join(" ")).toBe(multiBeforeDigest);
    }

    // Check UPDATE_HOOK on the two blockers
    const multiHook = await runInstalledUpdateHook(multiBlockerDir);
    expect(multiHook.exitCode, multiHook.stderr).toBe(0);
    const multiHookText = unwrapOclifWarn(multiHook.stderr);
    expect(multiHookText).toContain("Warning:");
    expect(multiHookText).toContain("@fixture/legacy-blocker-a");
    expect(multiHookText).toContain("@fixture/legacy-blocker-b");
    expect(multiHookText).toContain(expectedBunRemove);
    expect(multiHookText).toContain('"habitat plugins uninstall @fixture/legacy-blocker-a"');
    expect(multiHookText).toContain('"habitat plugins uninstall @fixture/legacy-blocker-b"');
    expect(await digestDirectory(multiBlockerDir)).toBe(multiBeforeDigest);

    // Execute the exact advertised sequence (combined `bun remove -- ...` then exact named
    // `habitat plugins uninstall` for each former user registration), then verify `plugins update`
    // advances @fixture/r2-blocked-eligible 1.0.0 -> 1.1.0 cleanly.
    expect(
      (
        await run(
          bunExecutable,
          ["remove", "--", "@fixture/legacy-blocker-a", "@fixture/legacy-blocker-b"],
          { cwd: multiBlockerDir }
        )
      ).exitCode
    ).toBe(0);
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/legacy-blocker-a"], {
        dataDir: multiBlockerDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/legacy-blocker-b"], {
        dataDir: multiBlockerDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "update"], {
        dataDir: multiBlockerDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["r2-blocked-cmd"], { dataDir: multiBlockerDir })).toMatchObject({
      exitCode: 0,
      stdout: "r2 blocked 1.1.0\n",
    });

    //        (ii) Single UNREGISTERED manifest dependency (no oclif.plugins entry):
    //             update and UPDATE_HOOK advise `bun remove -- <unregistered>` (NOT `plugins uninstall`);
    //             running that exact command lets `plugins update` advance eligible 1.0.0 -> 1.1.0!
    const unregisteredDir = await freshDataDir("r2-unregistered-blocker");
    registryVersions.delete("@fixture/r2-blocked-eligible");
    registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked100, { moveLatest: true });
    expect(
      await runHabitat(["plugins", "install", "@fixture/r2-blocked-eligible", "--silent"], {
        dataDir: unregisteredDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    const unregPjson = JSON.parse(
      await readFile(path.join(unregisteredDir, "package.json"), "utf8")
    ) as { dependencies: Record<string, string> };
    unregPjson.dependencies["@fixture/unregistered-blocker"] =
      "git://127.0.0.1:9999/unregistered.git";
    await writeFile(
      path.join(unregisteredDir, "package.json"),
      `${JSON.stringify(unregPjson, null, 2)}\n`
    );
    registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked110, { moveLatest: true });
    const unregBeforeDigest = await digestDirectory(unregisteredDir);

    const unregUpdate = await runHabitat(["plugins", "update"], {
      dataDir: unregisteredDir,
      registry: extRegistryOrigin,
    });
    expect(unregUpdate.exitCode).not.toBe(0);
    const unregText = unwrapOclifWarn(unregUpdate.stderr);
    expect(unregText).toContain("@fixture/unregistered-blocker");
    expect(unregText).toContain("bun remove -- @fixture/unregistered-blocker");
    expect(unregText).not.toContain("plugins uninstall @fixture/unregistered-blocker");
    expect(await digestDirectory(unregisteredDir)).toBe(unregBeforeDigest);

    const unregHook = await run(
      bunExecutable,
      [
        "-e",
        `import { createRequire } from "node:module";
         const { Config } = createRequire(${JSON.stringify(path.join(installedCliRoot, "package.json"))})("@oclif/core");
         const config = await Config.load({ root: ${JSON.stringify(installedCliRoot)} });
         const res = await config.runHook("update", {});
         if (res.failures.length > 0) { console.error(res.failures[0].error); process.exit(1); }
         if (res.successes.length !== 1) { console.error("expected 1 update hook success"); process.exit(1); }`,
      ],
      {
        cwd: isolatedFrozenConsumer,
        env: {
          HABITAT_DATA_DIR: unregisteredDir,
          HABITAT_NPM_REGISTRY: extRegistryOrigin,
          HABITAT_COMMAND_TIMEOUT_MS: "0",
        },
      }
    );
    expect(unregHook.exitCode, unregHook.stderr).toBe(0);
    const unregHookText = unwrapOclifWarn(unregHook.stderr);
    expect(unregHookText).toContain("Warning:");
    expect(unregHookText).toContain("@fixture/unregistered-blocker");
    expect(unregHookText).toContain("bun remove -- @fixture/unregistered-blocker");
    expect(unregHookText).not.toContain("plugins uninstall @fixture/unregistered-blocker");
    expect(await digestDirectory(unregisteredDir)).toBe(unregBeforeDigest);

    expect(
      (
        await run(bunExecutable, ["remove", "--", "@fixture/unregistered-blocker"], {
          cwd: unregisteredDir,
        })
      ).exitCode
    ).toBe(0);
    expect(
      await runHabitat(["plugins", "update"], {
        dataDir: unregisteredDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["r2-blocked-cmd"], { dataDir: unregisteredDir })).toMatchObject({
      exitCode: 0,
      stdout: "r2 blocked 1.1.0\n",
    });

    //        (iii) Mixed registered (`type: "user"` with active `tag: "latest"` whose manifest
    //              dependency is `git+file://`) + unregistered (`git://`) blocker set:
    //              leaving the `tag: "latest"` registration behind after `bun remove` would cause
    //              `plugins update` to try reinstalling it; the advertised sequence MUST include
    //              combined `bun remove -- ...` followed by exact `habitat plugins uninstall` for
    //              the registered blocker (and NOT the unregistered blocker), and running that
    //              exact sequence advances eligible 1.0.0 -> 1.1.0 cleanly.
    const mixedBlockerDir = await freshDataDir("r2-mixed-registered-unregistered");
    registryVersions.delete("@fixture/r2-blocked-eligible");
    registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked100, { moveLatest: true });
    expect(
      await runHabitat(["plugins", "install", "@fixture/r2-blocked-eligible", "--silent"], {
        dataDir: mixedBlockerDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "install", blockerAPath, "--silent"], {
        dataDir: mixedBlockerDir,
      })
    ).toMatchObject({ exitCode: 0 });
    const mixedPjson = JSON.parse(
      await readFile(path.join(mixedBlockerDir, "package.json"), "utf8")
    ) as {
      dependencies: Record<string, string>;
      oclif: { plugins: { name: string; type: string; url?: string; tag?: string }[] };
    };
    mixedPjson.dependencies["@fixture/legacy-blocker-a"] = `git+file://${gitBareDir}`;
    mixedPjson.dependencies["@fixture/mixed-unregistered"] = "git://127.0.0.1:9999/mixed.git";
    for (const entry of mixedPjson.oclif.plugins) {
      if (entry.name === "@fixture/legacy-blocker-a") {
        delete entry.url;
        entry.tag = "latest";
      }
    }
    await writeFile(
      path.join(mixedBlockerDir, "package.json"),
      `${JSON.stringify(mixedPjson, null, 2)}\n`
    );
    registerPackageVersion("@fixture/r2-blocked-eligible", r2Blocked110, { moveLatest: true });
    const mixedBeforeDigest = await digestDirectory(mixedBlockerDir);

    const mixedUpdate = await runHabitat(["plugins", "update"], {
      dataDir: mixedBlockerDir,
      registry: extRegistryOrigin,
    });
    expect(mixedUpdate.exitCode).not.toBe(0);
    const mixedUpdateText = unwrapOclifWarn(mixedUpdate.stderr);
    expect(mixedUpdateText).toContain(
      "bun remove -- @fixture/legacy-blocker-a @fixture/mixed-unregistered"
    );
    expect(mixedUpdateText).toContain('"habitat plugins uninstall @fixture/legacy-blocker-a"');
    expect(mixedUpdateText).not.toContain("plugins uninstall @fixture/mixed-unregistered");
    expect(await digestDirectory(mixedBlockerDir)).toBe(mixedBeforeDigest);

    // Run exact advertised sequence: combined bun remove, then exact named habitat uninstall
    expect(
      (
        await run(
          bunExecutable,
          ["remove", "--", "@fixture/legacy-blocker-a", "@fixture/mixed-unregistered"],
          { cwd: mixedBlockerDir }
        )
      ).exitCode
    ).toBe(0);
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/legacy-blocker-a"], {
        dataDir: mixedBlockerDir,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["plugins", "update"], {
        dataDir: mixedBlockerDir,
        registry: extRegistryOrigin,
      })
    ).toMatchObject({ exitCode: 0 });
    expect(await runHabitat(["r2-blocked-cmd"], { dataDir: mixedBlockerDir })).toMatchObject({
      exitCode: 0,
      stdout: "r2 blocked 1.1.0\n",
    });
    const afterMixedPjson = JSON.parse(
      await readFile(path.join(mixedBlockerDir, "package.json"), "utf8")
    ) as {
      dependencies?: Record<string, string>;
      oclif: { plugins: { name: string }[] };
    };
    expect(Object.hasOwn(afterMixedPjson.dependencies ?? {}, "@fixture/legacy-blocker-a")).toBe(
      false
    );
    expect(
      afterMixedPjson.oclif.plugins.some((entry) => entry.name === "@fixture/legacy-blocker-a")
    ).toBe(false);
  }, 240_000);

  it("enforces separate plugins:link lockfile oracles (bun.lock, bun.lockb, foreign/missing, --no-install) and leaves linked roots untouched on reset --hard --reinstall", async () => {
    const dataDir = await freshDataDir("link-oracles");
    const tinyDep = await buildPackedFixture({
      name: "@fixture/link-tiny-dep",
      version: "1.0.0",
      includeOclif: false,
      postinstallScript: `node -e 'require("node:fs").writeFileSync("postinstall-should-be-blocked.txt", "ran")'`,
    });
    const tinyDepPath = path.join(acceptanceRoot, "packages", tinyDep.filename);

    // (a) Native bun.lock linked root (with blocked script dep, no trustedDependencies in linked manifest)
    const bunLockLink = path.join(acceptanceRoot, "fixtures/link-bunlock");
    await writeExtensionSource(bunLockLink, {
      name: "@fixture/link-bunlock-ext",
      version: "1.0.0",
      commandName: "link-bunlock-cmd",
      output: "link bunlock 1.0.0",
      extraDeps: { "@fixture/link-tiny-dep": `file:${tinyDepPath}` },
    });
    expect(
      (await run(bunExecutable, ["install", "--ignore-scripts"], { cwd: bunLockLink })).exitCode
    ).toBe(0);
    await rm(path.join(bunLockLink, "node_modules"), { recursive: true, force: true });
    const origBunLockPjson = await readFile(path.join(bunLockLink, "package.json"), "utf8");
    const origBunLockBytes = await readFile(path.join(bunLockLink, "bun.lock"));

    const linkedA = await runHabitat(["plugins", "link", bunLockLink], { dataDir });
    expect(linkedA, linkedA.stderr || linkedA.stdout).toMatchObject({ exitCode: 0 });
    const linkedAWarn = unwrapOclifWarn(linkedA.stderr);
    expect(linkedAWarn).toContain("@fixture/link-tiny-dep");
    expect(linkedAWarn).toContain("bun pm trust @fixture/link-tiny-dep");
    expect(linkedAWarn).toContain('will create "trustedDependencies"');
    expect(await readFile(path.join(bunLockLink, "package.json"), "utf8")).toBe(origBunLockPjson);
    expect(await readFile(path.join(bunLockLink, "bun.lock"))).toEqual(origBunLockBytes);
    expect(existsSync(path.join(bunLockLink, "node_modules/@fixture/link-tiny-dep"))).toBe(true);
    expect(await runHabitat(["link-bunlock-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "link bunlock 1.0.0\n",
    });

    // (b) Native bun.lockb linked root
    const bunLockbLink = path.join(acceptanceRoot, "fixtures/link-bunlockb");
    await writeExtensionSource(bunLockbLink, {
      name: "@fixture/link-bunlockb-ext",
      version: "1.0.0",
      commandName: "link-bunlockb-cmd",
      output: "link bunlockb 1.0.0",
      extraDeps: { "@fixture/link-tiny-dep": `file:${tinyDepPath}` },
    });
    await writeFile(
      path.join(bunLockbLink, "bunfig.toml"),
      "[install]\nsaveTextLockfile = false\n"
    );
    expect(
      (await run(bunExecutable, ["install", "--ignore-scripts"], { cwd: bunLockbLink })).exitCode
    ).toBe(0);
    expect(existsSync(path.join(bunLockbLink, "bun.lockb"))).toBe(true);
    await rm(path.join(bunLockbLink, "node_modules"), { recursive: true, force: true });
    const origBunLockbPjson = await readFile(path.join(bunLockbLink, "package.json"), "utf8");
    const origBunLockbBytes = await readFile(path.join(bunLockbLink, "bun.lockb"));

    const linkedB = await runHabitat(["plugins", "link", bunLockbLink], { dataDir });
    expect(linkedB, linkedB.stderr || linkedB.stdout).toMatchObject({ exitCode: 0 });
    expect(await readFile(path.join(bunLockbLink, "package.json"), "utf8")).toBe(origBunLockbPjson);
    expect(await readFile(path.join(bunLockbLink, "bun.lockb"))).toEqual(origBunLockbBytes);
    expect(existsSync(path.join(bunLockbLink, "node_modules/@fixture/link-tiny-dep"))).toBe(true);
    expect(await runHabitat(["link-bunlockb-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "link bunlockb 1.0.0\n",
    });

    // (c) Foreign package-lock.json and missing lockfile: warn + register, NO bun.lock created
    const foreignLink = path.join(acceptanceRoot, "fixtures/link-foreign");
    await writeExtensionSource(foreignLink, {
      name: "@fixture/link-foreign-ext",
      version: "1.0.0",
      commandName: "link-foreign-cmd",
      output: "link foreign 1.0.0",
    });
    await writeFile(path.join(foreignLink, "package-lock.json"), '{"lockfileVersion":3}\n');
    const linkedC = await runHabitat(["plugins", "link", foreignLink], { dataDir });
    expect(linkedC, linkedC.stderr || linkedC.stdout).toMatchObject({ exitCode: 0 });
    expect(linkedC.stderr).toContain("package-lock.json is not managed automatically");
    expect(existsSync(path.join(foreignLink, "bun.lock"))).toBe(false);
    expect(existsSync(path.join(foreignLink, "bun.lockb"))).toBe(false);

    const missingLockLink = path.join(acceptanceRoot, "fixtures/link-nolock");
    await writeExtensionSource(missingLockLink, {
      name: "@fixture/link-nolock-ext",
      version: "1.0.0",
      commandName: "link-nolock-cmd",
      output: "link nolock 1.0.0",
    });
    const linkedMissing = await runHabitat(["plugins", "link", missingLockLink], { dataDir });
    expect(linkedMissing, linkedMissing.stderr || linkedMissing.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(linkedMissing.stderr).toContain("No native Bun lockfile");
    expect(existsSync(path.join(missingLockLink, "bun.lock"))).toBe(false);

    // (d) --no-install skips cleanly with no lockfile warning
    const noInstallLink = path.join(acceptanceRoot, "fixtures/link-noinstall");
    await writeExtensionSource(noInstallLink, {
      name: "@fixture/link-noinstall-ext",
      version: "1.0.0",
      commandName: "link-noinstall-cmd",
      output: "link noinstall 1.0.0",
    });
    const linkedD = await runHabitat(["plugins", "link", noInstallLink, "--no-install"], {
      dataDir,
    });
    expect(linkedD, linkedD.stderr || linkedD.stdout).toMatchObject({ exitCode: 0 });
    expect(linkedD.stderr).not.toContain("lockfile");
    expect(existsSync(path.join(noInstallLink, "bun.lock"))).toBe(false);

    // (e) reset --hard --reinstall relinks with install: false, leaving linked root unchanged
    await rm(path.join(bunLockLink, "node_modules"), { recursive: true, force: true });
    const resetHardReinstall = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], {
      dataDir,
    });
    expect(
      resetHardReinstall,
      resetHardReinstall.stderr || resetHardReinstall.stdout
    ).toMatchObject({
      exitCode: 0,
    });
    // Because relink ran with install: false, deleted node_modules in bunLockLink was NOT recreated!
    expect(existsSync(path.join(bunLockLink, "node_modules"))).toBe(false);
    expect(await readFile(path.join(bunLockLink, "package.json"), "utf8")).toBe(origBunLockPjson);
    expect(await readFile(path.join(bunLockLink, "bun.lock"))).toEqual(origBunLockBytes);
  }, 180_000);

  it("preserves legacy npm-era dataDir with package-lock.json and Bun native trustedDependencies tri-state across lifecycle routes", async () => {
    const markerDir = path.join(acceptanceRoot, "trust-markers");
    await mkdir(markerDir, { recursive: true });
    const builtinMarker = path.join(markerDir, "builtin.txt");
    const scripted100Marker = path.join(markerDir, "scripted-100.txt");
    const scripted110Marker = path.join(markerDir, "scripted-110.txt");
    const untrustedMarker = path.join(markerDir, "untrusted.txt");

    // 1. Built-in-list npm-registry control (absent vs empty [])
    const builtinPkg = await buildPackedFixture({
      name: BUILTIN_TRUSTED_CONTROL_NAME,
      version: "1.0.0",
      commandName: "builtin-control-cmd",
      output: "builtin control 1.0.0",
      postinstallScript: `node -e 'require("node:fs").writeFileSync(${JSON.stringify(builtinMarker)}, "ran")'`,
    });
    // Bun checks the configured registry URL before applying implicit trust. Registry
    // tarball names omit the scope that the local pack filename includes.
    const canonical = { ...builtinPkg, filename: "node-memwatch-1.0.0.tgz" };
    registerPackageVersion(BUILTIN_TRUSTED_CONTROL_NAME, canonical, { moveLatest: true });

    // Absent trustedDependencies -> built-in default-trusted applies on configured npm registry
    const absentDataDir = await freshDataDir("trust-absent-builtin");
    const absentRes = await runHabitat(
      ["plugins", "install", BUILTIN_TRUSTED_CONTROL_NAME, "--silent"],
      { dataDir: absentDataDir, registry: extRegistryOrigin }
    );
    expect(absentRes, absentRes.stderr).toMatchObject({ exitCode: 0 });
    expect(extRegistryRequests).toContain(
      `/${BUILTIN_TRUSTED_CONTROL_NAME}/-/${canonical.filename}`
    );
    expect(existsSync(builtinMarker)).toBe(true);
    const absentPjson = JSON.parse(
      await readFile(path.join(absentDataDir, "package.json"), "utf8")
    );
    expect(Object.hasOwn(absentPjson, "trustedDependencies")).toBe(false);

    // Explicit empty [] -> replaces Bun's built-in default-trusted list (script blocked!)
    await rm(builtinMarker, { force: true });
    const emptyTrustDataDir = await freshDataDir("trust-empty-builtin");
    await writeFile(
      path.join(emptyTrustDataDir, "package.json"),
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: [],
          oclif: { schema: 1, plugins: [] },
        },
        null,
        2
      )}\n`
    );
    const emptyRes = await runHabitat(["plugins", "install", BUILTIN_TRUSTED_CONTROL_NAME], {
      dataDir: emptyTrustDataDir,
      registry: extRegistryOrigin,
    });
    expect(emptyRes, emptyRes.stderr).toMatchObject({ exitCode: 0 });
    expect(existsSync(builtinMarker)).toBe(false);
    const emptyWarn = unwrapOclifWarn(emptyRes.stderr);
    expect(emptyWarn).toContain(BUILTIN_TRUSTED_CONTROL_NAME);
    // Existing empty [] already overrides defaults, so warning must NOT claim it will create a new list
    expect(emptyWarn).not.toContain('will create "trustedDependencies"');
    const afterEmptyPjson = JSON.parse(
      await readFile(path.join(emptyTrustDataDir, "package.json"), "utf8")
    );
    expect(afterEmptyPjson.trustedDependencies).toEqual([]);

    // 2. Unlisted script-bearing fixtures: absent -> blocked + creation warning -> explicit bun pm trust
    //    -> sibling untrusted blocked without creation warning -> preserved across update, uninstall,
    //    soft reset, reset --hard --reinstall, and cleared on reset --hard without --reinstall
    const scripted100 = await buildPackedFixture({
      name: "@fixture/scripted-ext",
      version: "1.0.0",
      commandName: "scripted-cmd",
      output: "scripted 1.0.0",
      postinstallScript: `node -e 'require("node:fs").writeFileSync(${JSON.stringify(scripted100Marker)}, "100")'`,
    });
    const scripted110 = await buildPackedFixture({
      name: "@fixture/scripted-ext",
      version: "1.1.0",
      commandName: "scripted-cmd",
      output: "scripted 1.1.0",
      postinstallScript: `node -e 'require("node:fs").writeFileSync(${JSON.stringify(scripted110Marker)}, "110")'`,
    });
    const untrustedPkg = await buildPackedFixture({
      name: "@fixture/scripted-untrusted",
      version: "1.0.0",
      commandName: "untrusted-cmd",
      output: "untrusted 1.0.0",
      postinstallScript: `node -e 'require("node:fs").writeFileSync(${JSON.stringify(untrustedMarker)}, "untrusted")'`,
    });
    registerPackageVersion("@fixture/scripted-ext", scripted100, { moveLatest: true });
    registerPackageVersion("@fixture/scripted-untrusted", untrustedPkg, { moveLatest: true });

    const trustDataDir = await freshDataDir("trust-lifecycle");
    const firstInstall = await runHabitat(["plugins", "install", "@fixture/scripted-ext"], {
      dataDir: trustDataDir,
      registry: extRegistryOrigin,
    });
    expect(firstInstall, firstInstall.stderr).toMatchObject({ exitCode: 0 });
    expect(existsSync(scripted100Marker)).toBe(false);
    const firstWarn = unwrapOclifWarn(firstInstall.stderr);
    expect(firstWarn).toContain("@fixture/scripted-ext");
    expect(firstWarn).toContain("bun pm trust @fixture/scripted-ext");
    expect(firstWarn).toContain('will create "trustedDependencies"');

    // User explicitly trusts @fixture/scripted-ext inside <dataDir>
    const explicitTrust = await run(bunExecutable, ["pm", "trust", "@fixture/scripted-ext"], {
      cwd: trustDataDir,
    });
    expect(explicitTrust, explicitTrust.stderr || explicitTrust.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(existsSync(scripted100Marker)).toBe(true);

    // Install sibling untrusted package: blocked, warns WITHOUT creation/default-list replacement note
    const siblingInstall = await runHabitat(["plugins", "install", "@fixture/scripted-untrusted"], {
      dataDir: trustDataDir,
      registry: extRegistryOrigin,
    });
    expect(siblingInstall, siblingInstall.stderr).toMatchObject({ exitCode: 0 });
    expect(existsSync(untrustedMarker)).toBe(false);
    const siblingWarn = unwrapOclifWarn(siblingInstall.stderr);
    expect(siblingWarn).toContain("@fixture/scripted-untrusted");
    expect(siblingWarn).not.toContain('will create "trustedDependencies"');

    // Stage 1.1.0 for @fixture/scripted-ext -> update runs trusted 1.1.0 script and preserves trust list
    registerPackageVersion("@fixture/scripted-ext", scripted110, { moveLatest: true });
    const updatedTrust = await runHabitat(["plugins", "update"], {
      dataDir: trustDataDir,
      registry: extRegistryOrigin,
    });
    expect(updatedTrust, updatedTrust.stderr).toMatchObject({ exitCode: 0 });
    expect(existsSync(scripted110Marker)).toBe(true);
    expect(existsSync(untrustedMarker)).toBe(false);

    // reset --hard --reinstall preserves explicit trust (scripted-ext 1.1.0 runs; untrusted stays blocked!)
    await rm(scripted110Marker, { force: true });
    await rm(untrustedMarker, { force: true });
    const hardReinstall = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], {
      dataDir: trustDataDir,
      registry: extRegistryOrigin,
    });
    expect(hardReinstall, hardReinstall.stderr || hardReinstall.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(existsSync(scripted110Marker)).toBe(true);
    expect(existsSync(untrustedMarker)).toBe(false);
    const afterHardReinstall = JSON.parse(
      await readFile(path.join(trustDataDir, "package.json"), "utf8")
    );
    expect(afterHardReinstall.trustedDependencies).toEqual(["@fixture/scripted-ext"]);

    // uninstall preserves trustedDependencies verbatim
    expect(
      await runHabitat(["plugins", "uninstall", "@fixture/scripted-untrusted"], {
        dataDir: trustDataDir,
      })
    ).toMatchObject({ exitCode: 0 });
    const afterUninstall = JSON.parse(
      await readFile(path.join(trustDataDir, "package.json"), "utf8")
    );
    expect(afterUninstall.trustedDependencies).toEqual(["@fixture/scripted-ext"]);

    // reset --hard without --reinstall clears dataDir/package.json (returning to absent state)
    expect(
      await runHabitat(["plugins", "reset", "--hard"], { dataDir: trustDataDir })
    ).toMatchObject({
      exitCode: 0,
    });
    expect(existsSync(path.join(trustDataDir, "package.json"))).toBe(false);

    // 3. Preexisting npm-era dataDir with package-lock.json, unrelated fields, explicit trust,
    //    and legacy bare string oclif.plugins entry -> first normal Bun --omit=dev mutation
    //    creates bun.lock, preserves package-lock.json byte-for-byte, preserves unrelated fields
    //    and trust, and normalizes bare string for discovery in a new native Oclif process!
    const legacyDataDir = await freshDataDir("legacy-npm-era");
    const legacyExt = await buildPackedFixture({
      name: "@fixture/legacy-string-ext",
      version: "1.0.0",
      commandName: "legacy-string-cmd",
      output: "legacy string ext 1.0.0",
    });
    const extraExt = await buildPackedFixture({
      name: "@fixture/extra-ext",
      version: "1.0.0",
      commandName: "extra-ext-cmd",
      output: "extra ext 1.0.0",
    });
    const legacyTarball = path.join(acceptanceRoot, "packages", legacyExt.filename);
    const extraTarball = path.join(acceptanceRoot, "packages", extraExt.filename);

    const origLegacyPkgLock = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": {
            name: "@habitat-ai/cli",
            dependencies: { "@fixture/legacy-string-ext": `file:${legacyTarball}` },
          },
          "node_modules/@fixture/legacy-string-ext": {
            version: "1.0.0",
            resolved: pathToFileURL(legacyTarball).href,
          },
        },
      },
      null,
      2
    )}\n`;
    await writeFile(
      path.join(legacyDataDir, "package.json"),
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          customOwnerField: "preserve-me",
          trustedDependencies: ["existing-explicit-trust"],
          dependencies: { "@fixture/legacy-string-ext": `file:${legacyTarball}` },
          oclif: {
            schema: 1,
            plugins: ["@fixture/legacy-string-ext"],
          },
        },
        null,
        2
      )}\n`
    );
    await writeFile(path.join(legacyDataDir, "package-lock.json"), origLegacyPkgLock);
    // Seed node_modules for legacy extension without bun.lock
    expect(
      (
        await run(bunExecutable, ["install", "--omit=dev", "--ignore-scripts"], {
          cwd: legacyDataDir,
        })
      ).exitCode
    ).toBe(0);
    await rm(path.join(legacyDataDir, "bun.lock"), { force: true });

    // Perform first normal mutating install (--omit=dev)
    const firstLegacyMutation = await runHabitat(["plugins", "install", extraTarball, "--silent"], {
      dataDir: legacyDataDir,
    });
    expect(
      firstLegacyMutation,
      firstLegacyMutation.stderr || firstLegacyMutation.stdout
    ).toMatchObject({ exitCode: 0 });
    expect(existsSync(path.join(legacyDataDir, "bun.lock"))).toBe(true);
    expect(await readFile(path.join(legacyDataDir, "package-lock.json"), "utf8")).toBe(
      origLegacyPkgLock
    );
    const migratedPjson = JSON.parse(
      await readFile(path.join(legacyDataDir, "package.json"), "utf8")
    ) as {
      customOwnerField?: string;
      trustedDependencies?: string[];
      oclif?: { plugins?: { name: string; tag?: string; type: string }[] };
    };
    expect(migratedPjson.customOwnerField).toBe("preserve-me");
    expect(migratedPjson.trustedDependencies).toEqual(["existing-explicit-trust"]);
    expect(migratedPjson.oclif?.plugins).toEqual(
      expect.arrayContaining([{ name: "@fixture/legacy-string-ext", tag: "latest", type: "user" }])
    );

    // Fresh native Oclif process now discovers the normalized legacy extension!
    expect(await runHabitat(["legacy-string-cmd"], { dataDir: legacyDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "legacy string ext 1.0.0\n",
    });
    expect(await runHabitat(["extra-ext-cmd"], { dataDir: legacyDataDir })).toMatchObject({
      exitCode: 0,
      stdout: "extra ext 1.0.0\n",
    });
  }, 180_000);

  it("replays a packaged git+http extension with its existing lock and a cold cache", async () => {
    const dataDir = await freshDataDir("git-http-replay");
    const source = `git+${extRegistryOrigin}/git/git-ext.git`;
    const installed = await runHabitat(["plugins", "install", source, "--silent"], { dataDir });
    expect(installed, installed.stderr).toMatchObject({ exitCode: 0 });
    expect(existsSync(path.join(dataDir, "bun.lock"))).toBe(true);
    expect(await runHabitat(["git-http-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "git http fixture 1.0.0\n",
    });

    const requestsBeforeUpdate = extRegistryRequests.length;
    const cache = path.join(acceptanceRoot, "git-http-update-cache");
    expect(existsSync(cache)).toBe(false);
    const updated = await runHabitat(["plugins", "update"], {
      dataDir,
      env: { BUN_INSTALL_CACHE_DIR: cache },
    });
    expect(updated, updated.stderr).toMatchObject({ exitCode: 0 });
    expect(extRegistryRequests.slice(requestsBeforeUpdate)).toContain("/git/git-ext.git/info/refs");
    expect(await runHabitat(["git-http-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "git http fixture 1.0.0\n",
    });
  });

  it("replays a case-sensitive URL-backed package name through update and hard reset", async () => {
    const dataDir = await freshDataDir("saved-uppercase-name");
    const sourceDir = path.join(acceptanceRoot, "fixtures/uppercase-extension-source");
    const name = "@fixture/LegacyExtension";
    const commandName = "uppercase-legacy-cmd";
    const url = "https://fixture.invalid/hab17/uppercase-extension.git";
    const source = `git+${url}`;
    const eligible = "@fixture/uppercase-eligible-control";
    const eligibleCommand = "uppercase-eligible-cmd";
    const eligible100 = await buildPackedFixture({
      name: eligible,
      version: "1.0.0",
      commandName: eligibleCommand,
    });
    const eligible110 = await buildPackedFixture({
      name: eligible,
      version: "1.1.0",
      commandName: eligibleCommand,
    });
    registerPackageVersion(eligible, eligible100, { moveLatest: true });
    await writeExtensionSource(sourceDir, { name, version: "1.0.0", commandName });
    await commitFixtureRepository(sourceDir);

    const options = {
      dataDir,
      registry: extRegistryOrigin,
      env: {
        GIT_ALLOW_PROTOCOL: "file",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: `url.${pathToFileURL(sourceDir).href}.insteadOf`,
        GIT_CONFIG_VALUE_0: url,
      },
    };
    const installed = await runHabitat(
      ["plugins", "install", source, eligible, "--silent"],
      options
    );
    expect(installed, installed.stderr).toMatchObject({ exitCode: 0 });
    expect(await runHabitat([commandName], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: `${name} 1.0.0\n`,
    });
    expect(await runHabitat([eligibleCommand], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: `${eligible} 1.0.0\n`,
    });
    const pjsonPath = path.join(dataDir, "package.json");
    const savedRegistration = { name, type: "user", url: source };
    const checkCommandsAndRegistration = async () => {
      expect(await runHabitat([commandName], { dataDir })).toMatchObject({
        exitCode: 0,
        stdout: `${name} 1.0.0\n`,
      });
      expect(await runHabitat([eligibleCommand], { dataDir })).toMatchObject({
        exitCode: 0,
        stdout: `${eligible} 1.1.0\n`,
      });
      const saved = JSON.parse(await readFile(pjsonPath, "utf8"));
      expect(saved.oclif.plugins).toContainEqual(savedRegistration);
    };

    registerPackageVersion(eligible, eligible110, { moveLatest: true });
    const updateTrace = path.join(acceptanceRoot, "uppercase-git-update.log");
    const updated = await runHabitat(["plugins", "update"], {
      ...options,
      env: {
        ...options.env,
        BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, "uppercase-update-cache"),
        GIT_TRACE: updateTrace,
      },
    });
    expect(updated, updated.stderr).toMatchObject({ exitCode: 0 });
    expect(unwrapOclifWarn(updated.stderr)).not.toContain(`Skipping update for ${name}`);
    expect(await readFile(updateTrace, "utf8")).toContain(sourceDir);
    await checkCommandsAndRegistration();

    const reset = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], options);
    expect(reset, reset.stderr).toMatchObject({ exitCode: 0 });
    await checkCommandsAndRegistration();

    const before = await digestDirectory(dataDir);
    for (const invalidAlias of [
      "extension@git@fixture.invalid:team/repo",
      "@fixture/extension@git@fixture.invalid:team/repo",
    ]) {
      const refused = await runHabitat(["plugins", "install", invalidAlias], options);
      expect(refused.exitCode, invalidAlias).not.toBe(0);
      expect(unwrapOclifWarn(refused.stderr)).toContain("package-name aliases of SCP-like SSH");
      expect(await digestDirectory(dataDir)).toBe(before);
    }
  });

  it("updates compatible npm-era hosted sources and recovers from conflicting HTTPS replay", async () => {
    const name = "hab17-legacy-control";
    const eligible = "@fixture/npm-era-eligible";
    const commandName = "npm-era-eligible-cmd";
    const oldPackage = await buildPackedFixture({ name: eligible, version: "1.0.0", commandName });
    const newPackage = await buildPackedFixture({ name: eligible, version: "1.1.0", commandName });

    const gitlabName = "hab17-gitlab-legacy";
    const gitlabUrl = "ssh://git@gitlab.com/hab17/repo.git";
    const gitlabRepo = path.join(acceptanceRoot, "fixtures/npm-era-gitlab");
    await writeExtensionSource(gitlabRepo, {
      name: gitlabName,
      version: "1.0.0",
      commandName: `${gitlabName}-cmd`,
    });
    const gitRevision = await commitFixtureRepository(gitlabRepo);

    // These root dependencies and lock v3 Git entries come from offline npm 10.9.4
    // package-lock-only runs against local Git fixtures. Use the actual local commit for SSH replay.
    const gitlab = {
      name: gitlabName,
      source: "gitlab:hab17/repo",
      resolved: `git+${gitlabUrl}#${gitRevision}`,
    };
    const bitbucket = {
      name: "hab17-bitbucket-legacy",
      source: "bitbucket:hab17/repo",
      resolved:
        "git+ssh://git@bitbucket.org/hab17/repo.git#519bd13d0ec3e4993533380eaa3e40cf19e45819",
    };
    const github = {
      name: "hab17-github-legacy",
      source: "github:hab17/repo",
      resolved: "git+ssh://git@github.com/hab17/repo.git#524d7f5690626989a19509ae2777661315bf5a2e",
    };
    const cases: readonly {
      id: string;
      deps: readonly {
        name: string;
        source: string;
        resolved: string;
        url?: string;
        conflict?: string;
      }[];
    }[] = [
      { id: "ssh-backed", deps: [{ ...gitlab, url: `git+${gitlabUrl}` }] },
      { id: "unregistered", deps: [gitlab] },
      {
        id: "gitlab-bitbucket-conflict",
        deps: [
          {
            ...bitbucket,
            url: bitbucket.source,
            conflict: "bitbucket: conflicts with HTTPS replay",
          },
          { ...gitlab, url: gitlab.source, conflict: "gitlab: conflicts with HTTPS replay" },
        ],
      },
      {
        id: "github-conflict",
        deps: [
          {
            ...github,
            url: "https://github.com/hab17/repo",
            conflict: "github: conflicts with HTTPS replay",
          },
        ],
      },
      {
        id: "github-www-conflict",
        deps: [
          {
            ...github,
            url: "https://www.github.com/hab17/repo",
            conflict: "github: conflicts with HTTPS replay",
          },
        ],
      },
      {
        id: "scp-conflict",
        deps: [
          {
            ...bitbucket,
            url: "git@bitbucket.org:hab17/repo.git",
            conflict: "bitbucket: conflicts with SCP replay",
          },
          {
            ...gitlab,
            url: "git@gitlab.com:hab17/repo.git",
            conflict: "gitlab: conflicts with SCP replay",
          },
          {
            ...github,
            url: "git@github.com:hab17/repo.git",
            conflict: "github: conflicts with SCP replay",
          },
        ],
      },
    ];

    for (const { id, deps } of cases) {
      const dataDir = await freshDataDir(`legacy-npm-${id}`);
      registerPackageVersion(eligible, oldPackage, { moveLatest: true });
      const dependencies: Record<string, string> = {
        ...Object.fromEntries(deps.map((entry) => [entry.name, entry.source])),
        [eligible]: "^1.0.0",
      };
      const plugins = [
        ...deps.flatMap(({ name, url }) => (url ? [{ name, type: "user", url }] : [])),
        { name: eligible, type: "user", tag: "^1.0.0" },
      ];
      const pjsonPath = path.join(dataDir, "package.json");
      const manifest = { name, private: true, dependencies, oclif: { schema: 1, plugins } };
      await writeFile(pjsonPath, `${JSON.stringify(manifest, null, 2)}\n`);
      const packageLock = {
        name,
        lockfileVersion: 3,
        requires: true,
        packages: {
          "": { name, dependencies },
          ...Object.fromEntries(
            deps.map((entry) => [
              `node_modules/${entry.name}`,
              { version: "1.0.0", resolved: entry.resolved },
            ])
          ),
          [`node_modules/${eligible}`]: {
            version: oldPackage.version,
            resolved: `${extRegistryOrigin}/${eligible}/-/${oldPackage.filename}`,
            integrity: `sha512-${createHash("sha512").update(oldPackage.tarball).digest("base64")}`,
            license: "MIT",
          },
        },
      };
      await writeFile(
        path.join(dataDir, "package-lock.json"),
        `${JSON.stringify(packageLock, null, 2)}\n`
      );
      await writeFile(path.join(dataDir, ".npmrc"), `registry=${extRegistryOrigin}\n`);
      for (const packageName of Object.keys(dependencies)) {
        await writeExtensionSource(path.join(dataDir, "node_modules", packageName), {
          name: packageName,
          version: "1.0.0",
          commandName: packageName === eligible ? commandName : `${packageName}-cmd`,
        });
      }
      expect(existsSync(path.join(dataDir, "bun.lock"))).toBe(false);
      expect(await runHabitat([commandName], { dataDir })).toMatchObject({
        exitCode: 0,
        stdout: `${eligible} 1.0.0\n`,
      });
      registerPackageVersion(eligible, newPackage, { moveLatest: true });

      const trace = path.join(acceptanceRoot, `npm-era-git-trace-${id}.log`);
      const insteadOf = `url.${pathToFileURL(gitlabRepo).href}.insteadOf`;
      const env = {
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, `npm-era-cache-${id}`),
        HTTP_PROXY: "http://127.0.0.1:9",
        HTTPS_PROXY: "http://127.0.0.1:9",
        NO_PROXY: "127.0.0.1",
        GIT_ALLOW_PROTOCOL: "file",
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: insteadOf,
        GIT_CONFIG_VALUE_0: gitlabUrl,
        GIT_CONFIG_KEY_1: insteadOf,
        GIT_CONFIG_VALUE_1: "gitlab:hab17/repo",
        GIT_TRACE: trace,
      };
      const lifecycle = { dataDir, registry: extRegistryOrigin, env };
      const blockers = deps.filter((entry) => entry.conflict);
      const blockerNames = blockers.map((entry) => entry.name);
      if (blockers.length > 0) {
        const before = await digestDirectory(dataDir);
        const checkRemediation = (stderr: string) => {
          const diagnostic = unwrapOclifWarn(stderr);
          for (const entry of blockers) {
            expect(diagnostic, id).toContain(`${entry.name} (${entry.conflict})`);
            expect(diagnostic, id).toContain(`"habitat plugins uninstall ${entry.name}"`);
          }
          if (blockers.length > 1) {
            expect(diagnostic, id).toContain(`"bun remove -- ${blockerNames.join(" ")}"`);
          }
        };
        for (const argv of [
          ["plugins", "update"],
          ["plugins", "reset", "--hard", "--reinstall"],
        ]) {
          const refused = await runHabitat(argv, lifecycle);
          expect(refused.exitCode, `${id} ${argv.join(" ")}`).not.toBe(0);
          checkRemediation(refused.stderr);
          expect(await digestDirectory(dataDir)).toBe(before);
        }
        const hook = await runInstalledUpdateHook(dataDir, env);
        expect(hook, hook.stderr).toMatchObject({ exitCode: 0 });
        expect(unwrapOclifWarn(hook.stderr)).toContain("Warning:");
        checkRemediation(hook.stderr);
        expect(await digestDirectory(dataDir)).toBe(before);

        if (blockers.length > 1) {
          const removed = await run(bunExecutable, ["remove", "--", ...blockerNames], {
            cwd: dataDir,
            env,
          });
          expect(removed, removed.stderr).toMatchObject({ exitCode: 0 });
        }
        for (const blockerName of blockerNames) {
          const cleaned = await runHabitat(["plugins", "uninstall", blockerName], lifecycle);
          expect(cleaned, cleaned.stderr).toMatchObject({ exitCode: 0 });
          expect(existsSync(path.join(dataDir, "node_modules", blockerName))).toBe(false);
        }
      }

      const updated = await runHabitat(["plugins", "update"], lifecycle);
      expect(updated, `${id}: ${updated.stderr}`).toMatchObject({ exitCode: 0 });
      expect(await runHabitat([commandName], { dataDir })).toMatchObject({
        exitCode: 0,
        stdout: `${eligible} 1.1.0\n`,
      });
      const after = JSON.parse(await readFile(pjsonPath, "utf8")) as typeof manifest;
      expect(after.oclif.plugins, id).toEqual(
        plugins.filter((entry) => !blockerNames.includes(entry.name))
      );
      for (const entry of deps) {
        if (entry.conflict) {
          expect(Object.hasOwn(after.dependencies, entry.name), id).toBe(false);
        } else {
          // Bun can persist the exact registered SSH replay URL in place of the npm
          // shorthand. An unregistered dependency must retain its original spelling.
          if (id === "ssh-backed") {
            expect([entry.source, `git+${gitlabUrl}`], id).toContain(
              after.dependencies[entry.name]
            );
          } else {
            expect(after.dependencies[entry.name], id).toBe(entry.source);
          }
          expect(
            await packageVersion(path.join(dataDir, "node_modules", entry.name, "package.json"))
          ).toBe("1.0.0");
        }
      }
      if (blockers.length === 0) {
        expect(await readFile(path.join(dataDir, "package-lock.json"), "utf8"), id).toBe(
          `${JSON.stringify(packageLock, null, 2)}\n`
        );
      }
      if (id === "ssh-backed") {
        expect(await readFile(trace, "utf8")).toContain(gitlabRepo);
        expect(await runHabitat([`${gitlabName}-cmd`], { dataDir })).toMatchObject({
          exitCode: 0,
          stdout: `${gitlabName} 1.0.0\n`,
        });
      }
    }
  });

  it("handles fresh-root transitive rollback, lockless same-name rollback, concurrent install-vs-link serialization, and dataDir-relative legacy file URLs", async () => {
    // 1. Fresh dataDir rejected install with a transitive dependency leaves zero node_modules/hoisted leftovers
    const freshRollbackDir = await freshDataDir("fresh-transitive-rollback");
    const transitiveDep = await buildPackedFixture({
      name: "@fixture/plain-transitive-dep",
      version: "1.0.0",
      includeOclif: false,
    });
    const transitiveDepPath = path.join(acceptanceRoot, "packages", transitiveDep.filename);
    const plainWithTransitive = await buildPackedFixture({
      name: "@fixture/plain-with-transitive",
      version: "1.0.0",
      includeOclif: false,
      extraDeps: { "@fixture/plain-transitive-dep": `file:${transitiveDepPath}` },
    });
    const plainWithTransitivePath = path.join(
      acceptanceRoot,
      "packages",
      plainWithTransitive.filename
    );

    const freshFailed = await runHabitat(["plugins", "install", plainWithTransitivePath], {
      dataDir: freshRollbackDir,
    });
    expect(freshFailed.exitCode).not.toBe(0);
    expect(freshFailed.stderr).toContain("plugin is invalid");
    expect(existsSync(path.join(freshRollbackDir, "node_modules"))).toBe(false);
    expect(existsSync(path.join(freshRollbackDir, "package.json"))).toBe(false);
    expect(existsSync(path.join(freshRollbackDir, "bun.lock"))).toBe(false);

    // 2. Lockless prior root (package.json + node_modules, NO bun.lock/bun.lockb/package-lock.json):
    //    forced same-name invalid 2.0.0 replacement restores working 1.0.0 completely
    const locklessDir = await freshDataDir("lockless-same-name-rollback");
    const locklessValid100 = await buildPackedFixture({
      name: "@fixture/lockless-ext",
      version: "1.0.0",
      commandName: "lockless-cmd",
      output: "lockless ext 1.0.0",
    });
    const locklessInvalid200 = await buildPackedFixture({
      name: "@fixture/lockless-ext",
      version: "2.0.0",
      includeOclif: false,
    });
    const locklessValidPath = path.join(acceptanceRoot, "packages", locklessValid100.filename);
    const locklessInvalidPath = path.join(acceptanceRoot, "packages", locklessInvalid200.filename);
    const locklessPjson = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/lockless-ext": `file:${locklessValidPath}` },
        oclif: {
          schema: 1,
          plugins: [
            {
              name: "@fixture/lockless-ext",
              type: "user",
              url: pathToFileURL(locklessValidPath).href,
            },
          ],
        },
      },
      null,
      2
    )}\n`;
    await writeFile(path.join(locklessDir, "package.json"), locklessPjson);
    expect(
      (
        await run(bunExecutable, ["install", "--omit=dev", "--ignore-scripts"], {
          cwd: locklessDir,
        })
      ).exitCode
    ).toBe(0);
    // Remove bun.lock so this root is genuinely lockless
    await rm(path.join(locklessDir, "bun.lock"), { force: true });
    expect(await runHabitat(["lockless-cmd"], { dataDir: locklessDir })).toMatchObject({
      exitCode: 0,
      stdout: "lockless ext 1.0.0\n",
    });

    const locklessFailed = await runHabitat(
      ["plugins", "install", locklessInvalidPath, "--force"],
      { dataDir: locklessDir }
    );
    expect(locklessFailed.exitCode).not.toBe(0);
    expect(locklessFailed.stderr).toContain("plugin is invalid");
    expect(existsSync(path.join(locklessDir, "bun.lock"))).toBe(false);
    expect(await readFile(path.join(locklessDir, "package.json"), "utf8")).toBe(locklessPjson);
    expect(await runHabitat(["lockless-cmd"], { dataDir: locklessDir })).toMatchObject({
      exitCode: 0,
      stdout: "lockless ext 1.0.0\n",
    });

    // 3. Deterministic cross-process lock contention (R7): hold the failing non-Oclif install
    //    inside its critical section via an isolated trusted postinstall barrier, wait until the
    //    packaged `plugins:link` command ACTUALLY emits live lock-contention status on stderr,
    //    then release the barrier and assert the invalid install rolls back while link survives.
    const concurrentDir = await freshDataDir("concurrent-install-vs-link");
    const gateDir = path.join(acceptanceRoot, "fixtures/lock-gate");
    await mkdir(gateDir, { recursive: true });
    const enteredGateFile = path.join(gateDir, "entered.txt");
    const releaseGateFile = path.join(gateDir, "release.txt");
    const exitedGateFile = path.join(gateDir, "exited.txt");
    const gatedInvalidPkg = await buildPackedFixture({
      name: "@fixture/gated-invalid-ext",
      version: "1.0.0",
      includeOclif: false,
      postinstallScript: `node -e 'const fs=require("node:fs"); fs.writeFileSync(${JSON.stringify(enteredGateFile)}, String(process.pid)); const end=Date.now()+30000; while(!fs.existsSync(${JSON.stringify(releaseGateFile)}) && Date.now()<end){ Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20); } if(!fs.existsSync(${JSON.stringify(releaseGateFile)})){ process.exit(42); } fs.writeFileSync(${JSON.stringify(exitedGateFile)}, "released");'`,
    });
    const gatedInvalidPath = path.join(acceptanceRoot, "packages", gatedInvalidPkg.filename);
    await writeFile(
      path.join(concurrentDir, "package.json"),
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: ["@fixture/gated-invalid-ext"],
          oclif: { schema: 1, plugins: [] },
        },
        null,
        2
      )}\n`
    );

    const concurrentLinkSrc = path.join(acceptanceRoot, "fixtures/concurrent-link-ext");
    await writeExtensionSource(concurrentLinkSrc, {
      name: "@fixture/concurrent-link-ext",
      version: "1.0.0",
      commandName: "concurrent-link-cmd",
      output: "concurrent link 1.0.0",
    });

    const lockFilePath = path.join(concurrentDir, ".habitat-plugins.lock");
    let installSettled = false;
    const failedInstallPromise = runHabitat(["plugins", "install", gatedInvalidPath], {
      dataDir: concurrentDir,
    }).finally(() => {
      installSettled = true;
    });

    // Deterministically wait for the trusted postinstall gate to enter (NEVER pass if exited/timed out)
    const enterDeadline = Date.now() + 20_000;
    while (!existsSync(enteredGateFile) && !installSettled && Date.now() < enterDeadline) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
    }
    expect(existsSync(enteredGateFile), "gated install must reach postinstall barrier").toBe(true);
    expect(installSettled, "gated install must still be running inside lock").toBe(false);
    expect(existsSync(lockFilePath), "dataDir lock must be held by install").toBe(true);

    // Launch packaged `plugins:link` while the lock is deterministically held and await its live
    // stderr contention observable BEFORE releasing the barrier!
    let linkSettled = false;
    let linkSawContention = false;
    let linkStderrChunks = "";
    const linkPromise = runHabitat(["plugins", "link", concurrentLinkSrc, "--no-install"], {
      dataDir: concurrentDir,
      onStderr: (chunk) => {
        linkStderrChunks += chunk;
        if (linkStderrChunks.includes("Waiting for another habitat plugins operation")) {
          linkSawContention = true;
        }
      },
    }).finally(() => {
      linkSettled = true;
    });

    const contendDeadline = Date.now() + 20_000;
    while (!linkSawContention && !linkSettled && Date.now() < contendDeadline) {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
    }
    expect(
      Date.now() < contendDeadline,
      `contention wait must not hit deadline; stderr=${linkStderrChunks}`
    ).toBe(true);
    expect(
      linkSawContention,
      `link must observe live lock contention; stderr=${linkStderrChunks}`
    ).toBe(true);
    expect(installSettled, "install must still hold the lock when link contends").toBe(false);
    expect(linkSettled, "link must block until lock is released").toBe(false);
    // Pre-release check: link registration MUST NOT exist in dataDir/package.json before release!
    const preReleasePjson = await readFile(path.join(concurrentDir, "package.json"), "utf8");
    expect(preReleasePjson).not.toContain("@fixture/concurrent-link-ext");

    // Release the barrier so install proceeds to Config.valid===false rollback, then link commits!
    await writeFile(releaseGateFile, "go\n");
    const [failedInstallRes, linkRes] = await Promise.all([failedInstallPromise, linkPromise]);
    expect(existsSync(exitedGateFile), "postinstall gate must acknowledge release cleanly").toBe(
      true
    );
    expect(failedInstallRes.exitCode).not.toBe(0);
    expect(failedInstallRes.stderr).toContain("plugin is invalid");
    expect(linkRes, linkRes.stderr || linkRes.stdout).toMatchObject({ exitCode: 0 });
    expect(existsSync(lockFilePath)).toBe(false);
    expect(existsSync(path.join(concurrentDir, "node_modules/@fixture/gated-invalid-ext"))).toBe(
      false
    );
    const afterConcurrentPjson = JSON.parse(
      await readFile(path.join(concurrentDir, "package.json"), "utf8")
    ) as { trustedDependencies?: string[]; oclif?: { plugins?: { name: string; type: string }[] } };
    expect(afterConcurrentPjson.trustedDependencies).toEqual(["@fixture/gated-invalid-ext"]);
    expect(afterConcurrentPjson.oclif?.plugins).toEqual([
      expect.objectContaining({ name: "@fixture/concurrent-link-ext", type: "link" }),
    ]);
    expect(await runHabitat(["concurrent-link-cmd"], { dataDir: concurrentDir })).toMatchObject({
      exitCode: 0,
      stdout: "concurrent link 1.0.0\n",
    });

    // 3b. Nested node_modules untrusted script reporting (R3): hoist @hab17-node_modules/leaf@1.0.0
    //     (no script) at root, then install @hab17-node_modules/parent which depends on script-bearing
    //     @hab17-node_modules/leaf@2.0.0 so ONLY nested
    //     ./node_modules/@hab17-node_modules/parent/node_modules/@hab17-node_modules/leaf
    //     appears in `bun pm untrusted`; assert Habitat names `@hab17-node_modules/leaf` (preserving
    //     the scope containing `node_modules`) and gives explicit `bun pm trust` remediation!
    const nestedUntrustedDir = await freshDataDir("nested-untrusted-leaf");
    const nestedMarkerFile = path.join(acceptanceRoot, "fixtures/nested-leaf-ran.txt");
    const leaf100Plain = await buildPackedFixture({
      name: "@hab17-node_modules/leaf",
      version: "1.0.0",
      commandName: "probe-leaf-cmd",
      output: "probe leaf 1.0.0",
    });
    const leaf200Scripted = await buildPackedFixture({
      name: "@hab17-node_modules/leaf",
      version: "2.0.0",
      includeOclif: false,
      postinstallScript: `node -e 'require("node:fs").writeFileSync(${JSON.stringify(nestedMarkerFile)}, "ran")'`,
    });
    const leaf100Path = path.join(acceptanceRoot, "packages", leaf100Plain.filename);
    const leaf200Path = path.join(acceptanceRoot, "packages", leaf200Scripted.filename);
    const parentExt = await buildPackedFixture({
      name: "@hab17-node_modules/parent",
      version: "1.0.0",
      commandName: "probe-parent-cmd",
      output: "probe parent 1.0.0",
      extraDeps: { "@hab17-node_modules/leaf": `file:${leaf200Path}` },
    });
    const parentExtPath = path.join(acceptanceRoot, "packages", parentExt.filename);

    expect(
      await runHabitat(["plugins", "install", leaf100Path, "--silent"], {
        dataDir: nestedUntrustedDir,
      })
    ).toMatchObject({ exitCode: 0 });
    const nestedInstall = await runHabitat(["plugins", "install", parentExtPath], {
      dataDir: nestedUntrustedDir,
    });
    expect(nestedInstall, nestedInstall.stderr || nestedInstall.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(existsSync(nestedMarkerFile)).toBe(false);
    // Confirm Bun really nested @hab17-node_modules/leaf@2.0.0 inside @hab17-node_modules/parent/node_modules
    expect(
      existsSync(
        path.join(
          nestedUntrustedDir,
          "node_modules/@hab17-node_modules/parent/node_modules/@hab17-node_modules/leaf/package.json"
        )
      )
    ).toBe(true);
    const nestedWarn = unwrapOclifWarn(nestedInstall.stderr);
    expect(nestedWarn).toContain("for: @hab17-node_modules/leaf.");
    expect(nestedWarn).toContain("bun pm trust @hab17-node_modules/leaf");
    expect(nestedWarn).not.toContain("bun pm trust @hab17-node_modules/parent");

    // 4. Legacy saved relative file: URL resolves against dataDir, not operator CWD, on update and
    //    reset --hard --reinstall
    const relParentDir = path.join(acceptanceRoot, "runtime/data/legacy-rel-parent");
    const relDataDir = path.join(relParentDir, "nested-data");
    const relExtDir = path.join(relParentDir, "sibling-rel-ext");
    const unrelatedCwd = path.join(acceptanceRoot, "runtime/workspace");
    await mkdir(relDataDir, { recursive: true });
    await writeExtensionSource(relExtDir, {
      name: "@fixture/legacy-rel-ext",
      version: "1.0.0",
      commandName: "legacy-rel-cmd",
      output: "legacy rel 1.0.0",
    });
    await writeFile(
      path.join(relDataDir, "package.json"),
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { "@fixture/legacy-rel-ext": "file:../sibling-rel-ext" },
          oclif: {
            schema: 1,
            plugins: [
              { name: "@fixture/legacy-rel-ext", type: "user", url: "file:../sibling-rel-ext" },
            ],
          },
        },
        null,
        2
      )}\n`
    );
    expect(
      (await run(bunExecutable, ["install", "--omit=dev", "--ignore-scripts"], { cwd: relDataDir }))
        .exitCode
    ).toBe(0);

    // Bump source to 1.1.0, then update from unrelated CWD
    await writeExtensionSource(relExtDir, {
      name: "@fixture/legacy-rel-ext",
      version: "1.1.0",
      commandName: "legacy-rel-cmd",
      output: "legacy rel 1.1.0",
    });
    const relUpdate = await runHabitat(["plugins", "update"], {
      cwd: unrelatedCwd,
      dataDir: relDataDir,
    });
    expect(relUpdate, relUpdate.stderr || relUpdate.stdout).toMatchObject({ exitCode: 0 });
    expect(
      await runHabitat(["legacy-rel-cmd"], { cwd: unrelatedCwd, dataDir: relDataDir })
    ).toMatchObject({
      exitCode: 0,
      stdout: "legacy rel 1.1.0\n",
    });

    // reset --hard --reinstall from unrelated CWD also resolves saved relative file: against dataDir
    const relResetReinstall = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], {
      cwd: unrelatedCwd,
      dataDir: relDataDir,
    });
    expect(relResetReinstall, relResetReinstall.stderr || relResetReinstall.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(
      await runHabitat(["legacy-rel-cmd"], { cwd: unrelatedCwd, dataDir: relDataDir })
    ).toMatchObject({
      exitCode: 0,
      stdout: "legacy rel 1.1.0\n",
    });
  }, 180_000);

  it("qualifies packaged Git, SSH, SCP, hosted shorthands, and aliases through cold-cache replay", async () => {
    const transportRoot = path.join(acceptanceRoot, "transport-matrix");
    await mkdir(transportRoot, { recursive: true });

    // 1. Build a real Oclif extension Git bare repository served via local file:// rewrite or
    //    synthetic GIT_SSH_COMMAND (zero external network).
    const gitSrc = path.join(transportRoot, "git-src");
    const gitBare = path.join(transportRoot, "example-extension.git");
    await writeExtensionSource(gitSrc, {
      name: "hab17-transport-ext",
      version: "1.0.0",
      commandName: "transport-git-cmd",
      output: "transport git 1.0.0",
    });
    expect((await run("git", ["init", "-q"], { cwd: gitSrc, env: cleanGitEnv() })).exitCode).toBe(
      0
    );
    expect((await run("git", ["add", "."], { cwd: gitSrc, env: cleanGitEnv() })).exitCode).toBe(0);
    expect(
      (await run("git", ["commit", "-q", "-m", "init"], { cwd: gitSrc, env: cleanGitEnv() }))
        .exitCode
    ).toBe(0);
    expect(
      (
        await run("git", ["clone", "--bare", "-q", gitSrc, gitBare], {
          cwd: transportRoot,
          env: cleanGitEnv(),
        })
      ).exitCode
    ).toBe(0);

    const fakeSsh = path.join(transportRoot, "fake-ssh.sh");
    await writeFile(fakeSsh, `#!/bin/sh\nexec git upload-pack ${JSON.stringify(gitBare)}\n`, {
      mode: 0o755,
    });

    // 2. Build a real GitHub-style `<owner>-<repo>-deadbeef/` archive served via loopback GITHUB_API_URL
    const ghCommit = "deadbeef";
    const ghArchiveRoot = `fixture-org-fixture-repo-${ghCommit}`;
    const ghArchiveDir = path.join(transportRoot, ghArchiveRoot);
    const ghTarball = path.join(transportRoot, "gh-archive.tar.gz");
    await writeExtensionSource(ghArchiveDir, {
      name: "hab17-github-ext",
      version: "1.0.0",
      commandName: "transport-gh-cmd",
      output: "transport github 1.0.0",
    });
    expect(
      (
        await run("/usr/bin/tar", ["-czf", ghTarball, ghArchiveRoot], {
          cwd: transportRoot,
        })
      ).exitCode
    ).toBe(0);
    const ghTarballBytes = await readFile(ghTarball);
    const ghRequests: string[] = [];
    const ghServer = createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?", 1)[0] ?? "/";
      ghRequests.push(reqPath);
      res.writeHead(200, {
        "content-type": "application/gzip",
        "content-disposition": `attachment; filename=${ghArchiveRoot}.tar.gz`,
        "content-length": String(ghTarballBytes.length),
      });
      res.end(ghTarballBytes);
    });
    await new Promise<void>((resolve) => ghServer.listen(0, "127.0.0.1", resolve));
    const ghAddress = ghServer.address();
    const ghPort = typeof ghAddress === "object" && ghAddress ? ghAddress.port : 0;
    const ghOrigin = `http://127.0.0.1:${ghPort}`;
    const ghRef = "feature@-next";
    const ghRefRequest = `/repos/fixture-org/fixture-repo/tarball/${ghRef}`;
    const ghCommitRequest = `/repos/fixture-org/fixture-repo/tarball/${ghCommit}`;

    // Also pack a file/HTTP tarball fixture for qualified alias checks
    const aliasTarPkg = await buildPackedFixture({
      name: "@fixture/alias-tar-ext",
      version: "1.0.0",
      commandName: "alias-tar-cmd",
      output: "alias tar 1.0.0",
    });
    const aliasTarPath = path.join(acceptanceRoot, "packages", aliasTarPkg.filename);
    registerPackageVersion("@fixture/alias-tar-ext", aliasTarPkg, { moveLatest: true });
    const aliasTarHttpUrl = `${extRegistryOrigin}/@fixture/alias-tar-ext/-/${aliasTarPkg.filename}`;

    const offlineProxyEnv: NodeJS.ProcessEnv = {
      HTTP_PROXY: "http://127.0.0.1:9",
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1",
      GIT_ALLOW_PROTOCOL: "file",
    };

    try {
      // 3. Parameterized real packaged install + invoke + cold-cache `plugins update` (with
      //    existing bun.lock present) across every proven transport/shorthand/alias class, plus
      //    unchanged `--force` SCP/SSH identity controls and representative `reset --hard --reinstall`.
      const cases: readonly {
        readonly id: string;
        readonly spec: string;
        readonly expectedName: string;
        readonly command: string;
        readonly expectedOut: string;
        readonly env: NodeJS.ProcessEnv;
        readonly checkUnchangedScpIdentity?: boolean;
        readonly checkResetReplay?: boolean;
        readonly checkGitHubFetch?: boolean;
        readonly expectedGitHubRequest?: string;
      }[] = [
        {
          id: "git-https",
          spec: "git+https://fixture.invalid/team/example-extension.git",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: {
            ...offlineProxyEnv,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: `url.file://${gitBare}.insteadOf`,
            GIT_CONFIG_VALUE_0: "https://fixture.invalid/team/example-extension.git",
          },
        },
        {
          id: "gitlab-shorthand",
          spec: "gitlab:team/example-extension",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: {
            ...offlineProxyEnv,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: `url.file://${gitBare}.insteadOf`,
            GIT_CONFIG_VALUE_0: "https://gitlab.com/team/example-extension.git",
          },
          checkResetReplay: true,
        },
        {
          id: "bitbucket-shorthand",
          spec: "bitbucket:team/example-extension",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: {
            ...offlineProxyEnv,
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: `url.file://${gitBare}.insteadOf`,
            GIT_CONFIG_VALUE_0: "https://bitbucket.org/team/example-extension.git",
          },
        },
        {
          id: "git-ssh",
          spec: "git+ssh://git@fixture.invalid/team/example-extension.git",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: { ...offlineProxyEnv, GIT_ALLOW_PROTOCOL: "file:ssh", GIT_SSH_COMMAND: fakeSsh },
        },
        {
          id: "ssh-url",
          spec: "ssh://git@fixture.invalid/team/example-extension.git",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: { ...offlineProxyEnv, GIT_ALLOW_PROTOCOL: "file:ssh", GIT_SSH_COMMAND: fakeSsh },
          checkUnchangedScpIdentity: true,
        },
        {
          id: "scp-single-label",
          spec: "git@fixture:team/example-extension",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: { ...offlineProxyEnv, GIT_ALLOW_PROTOCOL: "file:ssh", GIT_SSH_COMMAND: fakeSsh },
          checkUnchangedScpIdentity: true,
          checkResetReplay: true,
        },
        {
          id: "scp-dotted",
          spec: "git@fixture.invalid:team/example-extension.git",
          expectedName: "hab17-transport-ext",
          command: "transport-git-cmd",
          expectedOut: "transport git 1.0.0\n",
          env: { ...offlineProxyEnv, GIT_ALLOW_PROTOCOL: "file:ssh", GIT_SSH_COMMAND: fakeSsh },
          checkUnchangedScpIdentity: true,
        },
        {
          id: "github-https",
          spec: "https://github.com/fixture-org/fixture-repo",
          expectedName: "hab17-github-ext",
          command: "transport-gh-cmd",
          expectedOut: "transport github 1.0.0\n",
          env: { ...offlineProxyEnv, GITHUB_API_URL: ghOrigin },
          checkGitHubFetch: true,
        },
        {
          id: "github-https-at-ref",
          spec: `https://github.com/fixture-org/fixture-repo#${ghRef}`,
          expectedName: "hab17-github-ext",
          command: "transport-gh-cmd",
          expectedOut: "transport github 1.0.0\n",
          env: { ...offlineProxyEnv, GITHUB_API_URL: ghOrigin },
          expectedGitHubRequest: ghRefRequest,
          checkResetReplay: true,
        },
        {
          id: "github-shorthand",
          spec: "github:fixture-org/fixture-repo",
          expectedName: "hab17-github-ext",
          command: "transport-gh-cmd",
          expectedOut: "transport github 1.0.0\n",
          env: { ...offlineProxyEnv, GITHUB_API_URL: ghOrigin },
          checkGitHubFetch: true,
        },
        {
          id: "github-owner-repo",
          spec: "fixture-org/fixture-repo",
          expectedName: "hab17-github-ext",
          command: "transport-gh-cmd",
          expectedOut: "transport github 1.0.0\n",
          env: { ...offlineProxyEnv, GITHUB_API_URL: ghOrigin },
          checkGitHubFetch: true,
        },
        {
          id: "github-alias-shorthand",
          spec: "hab17-gh-alias@github:fixture-org/fixture-repo",
          expectedName: "hab17-gh-alias",
          command: "transport-gh-cmd",
          expectedOut: "transport github 1.0.0\n",
          env: { ...offlineProxyEnv, GITHUB_API_URL: ghOrigin },
          checkGitHubFetch: true,
          checkResetReplay: true,
        },
        {
          id: "github-alias-https",
          spec: "hab17-gh-url-alias@https://github.com/fixture-org/fixture-repo",
          expectedName: "hab17-gh-url-alias",
          command: "transport-gh-cmd",
          expectedOut: "transport github 1.0.0\n",
          env: { ...offlineProxyEnv, GITHUB_API_URL: ghOrigin },
          checkGitHubFetch: true,
        },
        {
          id: "http-tarball-alias",
          spec: `my-http-alias@${aliasTarHttpUrl}`,
          expectedName: "my-http-alias",
          command: "alias-tar-cmd",
          expectedOut: "alias tar 1.0.0\n",
          env: { ...offlineProxyEnv },
          checkResetReplay: true,
        },
        {
          id: "file-tarball-alias",
          spec: `my-file-alias@file:${aliasTarPath}`,
          expectedName: "my-file-alias",
          command: "alias-tar-cmd",
          expectedOut: "alias tar 1.0.0\n",
          env: { ...offlineProxyEnv },
        },
      ];

      const dummyGitPkg = await buildPackedFixture({
        name: "git",
        version: "1.0.1",
        commandName: "dummy-git-cmd",
        output: "dummy git 1.0.1",
      });
      const dummyGitPath = path.join(acceptanceRoot, "packages", dummyGitPkg.filename);

      for (const tc of cases) {
        const dataDir = await freshDataDir(`transport-${tc.id}`);
        const initialCache = path.join(transportRoot, `cache-init-${tc.id}`);
        const updateCache = path.join(transportRoot, `cache-update-${tc.id}`);

        const ghCallsBeforeInstall = ghRequests.length;
        const installed = await runHabitat(["plugins", "install", tc.spec, "--silent"], {
          dataDir,
          env: { ...tc.env, BUN_INSTALL_CACHE_DIR: initialCache },
        });
        expect(installed, `${tc.id} install: ${installed.stderr}`).toMatchObject({ exitCode: 0 });
        expect(existsSync(path.join(dataDir, "bun.lock")), `${tc.id} bun.lock`).toBe(true);
        expect(await runHabitat([tc.command], { dataDir })).toMatchObject({
          exitCode: 0,
          stdout: tc.expectedOut,
        });
        if (tc.expectedGitHubRequest) {
          const requests = ghRequests.slice(ghCallsBeforeInstall).map(decodeURIComponent);
          expect(requests, `${tc.id} install requested ${requests.join(", ")}`).toContain(
            tc.expectedGitHubRequest
          );
        }

        // Cold-cache `plugins update` with the existing bun.lock still present
        const ghCallsBeforeUpdate = ghRequests.length;
        const updated = await runHabitat(["plugins", "update"], {
          dataDir,
          env: { ...tc.env, BUN_INSTALL_CACHE_DIR: updateCache },
        });
        expect(updated, `${tc.id} cold-cache update: ${updated.stderr}`).toMatchObject({
          exitCode: 0,
        });
        expect(await runHabitat([tc.command], { dataDir })).toMatchObject({
          exitCode: 0,
          stdout: tc.expectedOut,
        });
        if (tc.checkGitHubFetch) {
          expect(
            ghRequests.length,
            `${tc.id} should hit loopback GITHUB_API_URL on cold-cache update`
          ).toBeGreaterThan(ghCallsBeforeUpdate);
        }
        if (tc.expectedGitHubRequest) {
          const requests = ghRequests.slice(ghCallsBeforeUpdate).map(decodeURIComponent);
          expect(requests, `${tc.id} update requested ${requests.join(", ")}`).toContain(
            ghCommitRequest
          );
          const saved = JSON.parse(await readFile(path.join(dataDir, "package.json"), "utf8"));
          expect(saved.oclif.plugins).toEqual([
            { name: tc.expectedName, type: "user", url: tc.spec },
          ]);
        }

        // For SCP & ssh://, prove unchanged `--force` reinstall with an unrelated `git` package
        // installed in dataDir resolves to the real extension and NEVER rewrites `git`.
        if (tc.checkUnchangedScpIdentity) {
          const forceCache = path.join(transportRoot, `cache-force-${tc.id}`);
          expect(
            await runHabitat(["plugins", "install", dummyGitPath, "--silent"], {
              dataDir,
              env: { ...tc.env, BUN_INSTALL_CACHE_DIR: initialCache },
            })
          ).toMatchObject({ exitCode: 0 });
          const forced = await runHabitat(["plugins", "install", tc.spec, "--force", "--silent"], {
            dataDir,
            env: { ...tc.env, BUN_INSTALL_CACHE_DIR: forceCache },
          });
          expect(forced, `${tc.id} force replay: ${forced.stderr}`).toMatchObject({ exitCode: 0 });
          const afterForce = JSON.parse(
            await readFile(path.join(dataDir, "package.json"), "utf8")
          ) as {
            oclif: { plugins: { name: string; url?: string }[] };
          };
          expect(
            afterForce.oclif.plugins.some((entry) => entry.name === tc.expectedName),
            `${tc.id} should register ${tc.expectedName}`
          ).toBe(true);
          const gitReg = afterForce.oclif.plugins.find((entry) => entry.name === "git");
          expect(gitReg?.url, `${tc.id} must not rewrite unrelated git registration`).not.toContain(
            tc.spec
          );
        }

        // Representative cold-cache `reset --hard --reinstall` replay
        if (tc.checkResetReplay) {
          const resetCache = path.join(transportRoot, `cache-reset-${tc.id}`);
          const ghCallsBeforeReset = ghRequests.length;
          const replayed = await runHabitat(["plugins", "reset", "--hard", "--reinstall"], {
            dataDir,
            env: { ...tc.env, BUN_INSTALL_CACHE_DIR: resetCache },
          });
          expect(replayed, `${tc.id} reset replay: ${replayed.stderr}`).toMatchObject({
            exitCode: 0,
          });
          expect(await runHabitat([tc.command], { dataDir })).toMatchObject({
            exitCode: 0,
            stdout: tc.expectedOut,
          });
          if (tc.expectedGitHubRequest) {
            const requests = ghRequests.slice(ghCallsBeforeReset).map(decodeURIComponent);
            expect(requests, `${tc.id} reset requested ${requests.join(", ")}`).toContain(
              tc.expectedGitHubRequest
            );
            const afterReset = JSON.parse(
              await readFile(path.join(dataDir, "package.json"), "utf8")
            );
            expect(afterReset.oclif.plugins).toEqual([
              { name: tc.expectedName, type: "user", url: tc.spec },
            ]);
          }
        }
      }
      expect(ghRequests.some((p) => p.includes("/repos/fixture-org/fixture-repo/tarball"))).toBe(
        true
      );

      // 4. Packaged preflight rejections preserve the dataDir.
      const rejectDir = await freshDataDir("transport-rejections");
      const rejectBefore = await digestDirectory(rejectDir);
      for (const [badInput, expectedMsg] of [
        ["ext@npm:other@git+file:///tmp/repo", "Unsupported plugin specifier (git+file://)"],
        ["ext@npm:git+file:///tmp/repo", "Unsupported plugin specifier (git+file://)"],
        [
          "ext@npm:other@git://example.invalid/org/repo.git",
          "Unsupported plugin specifier (git://)",
        ],
        ["ext@npm:git://example.invalid/org/repo.git", "Unsupported plugin specifier (git://)"],
        [
          "my-alias@git+https://example.invalid/team/repo.git",
          "package-name aliases of Git transport URLs are not supported",
        ],
        [
          "my-alias@gitlab:team/repo",
          "package-name aliases of GitLab or Bitbucket shorthands are not supported",
        ],
        [
          "my-alias@bitbucket:team/repo",
          "package-name aliases of GitLab or Bitbucket shorthands are not supported",
        ],
        [
          "git@127.0.0.1:team/repo",
          "SCP-like SSH specifiers with hosts starting with a digit are ambiguous",
        ],
      ] as const) {
        const res = await runHabitat(["plugins", "install", badInput], {
          dataDir: rejectDir,
          env: offlineProxyEnv,
        });
        expect(res.exitCode, badInput).not.toBe(0);
        expect(unwrapOclifWarn(res.stderr), badInput).toContain(expectedMsg);
        expect(await digestDirectory(rejectDir), badInput).toBe(rejectBefore);
      }

      // 5. Uninstallable legacy saved URL/tag records warn, stay intact, and allow eligible advancement
      const legacyWarnDir = await freshDataDir("transport-legacy-warn-preserve");
      const legacyElig100 = await buildPackedFixture({
        name: "@fixture/legacy-warn-eligible",
        version: "1.0.0",
        commandName: "legacy-warn-cmd",
        output: "legacy warn 1.0.0",
      });
      const legacyElig110 = await buildPackedFixture({
        name: "@fixture/legacy-warn-eligible",
        version: "1.1.0",
        commandName: "legacy-warn-cmd",
        output: "legacy warn 1.1.0",
      });
      registerPackageVersion("@fixture/legacy-warn-eligible", legacyElig100, { moveLatest: true });
      expect(
        await runHabitat(["plugins", "install", "@fixture/legacy-warn-eligible", "--silent"], {
          dataDir: legacyWarnDir,
          registry: extRegistryOrigin,
        })
      ).toMatchObject({ exitCode: 0 });
      const legacyWarnPjson = JSON.parse(
        await readFile(path.join(legacyWarnDir, "package.json"), "utf8")
      ) as { oclif: { plugins: { name: string; type: string; url?: string; tag?: string }[] } };
      const invalidRegistrations = [
        {
          name: "@fixture/saved-git-alias-url",
          type: "user",
          url: "saved@git+https://example.invalid/team/repo.git",
        },
        {
          name: "@fixture/saved-gitlab-alias-tag",
          type: "user",
          tag: "gitlab:team/repo",
        },
        {
          name: "@fixture/saved-nested-npm-tag",
          type: "user",
          tag: "npm:other@git+file:///tmp/repo",
        },
        {
          name: "@fixture/saved-scp-tag",
          type: "user",
          tag: "git@fixture.invalid:team/repo",
        },
        { name: "composite@next", type: "user", tag: "latest" },
        { name: "@fixture/invalid!", type: "user", tag: "latest" },
        { name: "-invalid-name", type: "user", tag: "latest" },
        { name: "@fixture/saved-dash-tag", type: "user", tag: "-next" },
        { name: "@fixture/saved-empty-tag", type: "user", tag: "" },
      ];
      legacyWarnPjson.oclif.plugins.push(...invalidRegistrations);
      await writeFile(
        path.join(legacyWarnDir, "package.json"),
        `${JSON.stringify(legacyWarnPjson, null, 2)}\n`
      );
      registerPackageVersion("@fixture/legacy-warn-eligible", legacyElig110, { moveLatest: true });

      const warnUpdate = await runHabitat(["plugins", "update"], {
        dataDir: legacyWarnDir,
        registry: extRegistryOrigin,
      });
      expect(warnUpdate, warnUpdate.stderr).toMatchObject({ exitCode: 0 });
      const warnText = unwrapOclifWarn(warnUpdate.stderr);
      for (const { name } of invalidRegistrations) {
        expect(warnText).toContain(`Skipping update for ${name}:`);
      }
      expect(warnText).toContain(
        "package-name aliases of SCP-like SSH specifiers are not supported"
      );
      expect(warnText).toContain('Invalid plugin tag: tags must not start with "-".');
      expect(warnText).toContain("Plugin tag must not be empty.");
      expect(await runHabitat(["legacy-warn-cmd"], { dataDir: legacyWarnDir })).toMatchObject({
        exitCode: 0,
        stdout: "legacy warn 1.1.0\n",
      });
      const afterLegacyWarn = JSON.parse(
        await readFile(path.join(legacyWarnDir, "package.json"), "utf8")
      ) as { oclif: { plugins: { name: string; url?: string; tag?: string }[] } };
      expect(afterLegacyWarn.oclif.plugins).toEqual(expect.arrayContaining(invalidRegistrations));
    } finally {
      await new Promise<void>((resolve) => ghServer.close(() => resolve()));
    }
  }, 240_000);

  it("rolls back newly invalid Oclif plugins and renamed unaliased Git sources across update and UPDATE_HOOK", async () => {
    // 1. Newly invalid registry 1.1.0 (missing oclif manifest) rolls back across update & UPDATE_HOOK
    // while preserving exact pins, linked entries, and explicit trustedDependencies tri-state.
    const dataDir = await freshDataDir("update-invalid-rollback");
    const targetName = "@fixture/update-invalid-target";
    const targetCmd = "update-invalid-target-cmd";
    const pinName = "@fixture/update-invalid-pin";
    const pinCmd = "update-invalid-pin-cmd";
    const target100 = await buildPackedFixture({
      name: targetName,
      version: "1.0.0",
      commandName: targetCmd,
    });
    const target110Invalid = await buildPackedFixture({
      name: targetName,
      version: "1.1.0",
      includeOclif: false,
    });
    const pin100 = await buildPackedFixture({
      name: pinName,
      version: "1.0.0",
      commandName: pinCmd,
    });
    registerPackageVersion(targetName, target100, { moveLatest: true });
    registerPackageVersion(pinName, pin100, { moveLatest: true });

    const linkedRoot = path.join(acceptanceRoot, "fixtures/update-invalid-link");
    await writeExtensionSource(linkedRoot, {
      name: "@fixture/update-invalid-link",
      version: "1.0.0",
      commandName: "update-invalid-link-cmd",
    });

    const install = await runHabitat(
      ["plugins", "install", targetName, `${pinName}@1.0.0`, "--silent"],
      { dataDir, registry: extRegistryOrigin }
    );
    expect(install, install.stderr).toMatchObject({ exitCode: 0 });
    const link = await runHabitat(["plugins", "link", linkedRoot, "--no-install"], { dataDir });
    expect(link, link.stderr).toMatchObject({ exitCode: 0 });

    const pjsonPath = path.join(dataDir, "package.json");
    const manifest = JSON.parse(await readFile(pjsonPath, "utf8")) as Record<string, unknown>;
    manifest.trustedDependencies = ["@fixture/trust-sentinel"];
    await writeFile(pjsonPath, `${JSON.stringify(manifest, null, 2)}\n`);

    registerPackageVersion(targetName, target110Invalid, { moveLatest: true });
    const beforeInvalid = await digestDirectory(dataDir);

    const invalidUpdate = await runHabitat(["plugins", "update"], {
      dataDir,
      registry: extRegistryOrigin,
    });
    expect(invalidUpdate.exitCode).not.toBe(0);
    expect(invalidUpdate.stderr).toContain("plugin is invalid");
    expect(await digestDirectory(dataDir)).toBe(beforeInvalid);

    const invalidHook = await runInstalledUpdateHook(dataDir);
    expect(invalidHook.exitCode).not.toBe(0);
    expect(invalidHook.stderr).toContain("plugin is invalid");
    expect(await digestDirectory(dataDir)).toBe(beforeInvalid);

    expect(await runHabitat([targetCmd], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: `${targetName} 1.0.0\n`,
    });
    expect(await runHabitat([pinCmd], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: `${pinName} 1.0.0\n`,
    });
    expect(await runHabitat(["update-invalid-link-cmd"], { dataDir })).toMatchObject({
      exitCode: 0,
      stdout: "@fixture/update-invalid-link 1.0.0\n",
    });

    // 2. Unaliased Git source whose upstream package.json name changes rolls back across update & UPDATE_HOOK
    const gitDataDir = await freshDataDir("update-renamed-git-rollback");
    const gitRepoDir = path.join(acceptanceRoot, "fixtures/update-renamed-git-repo");
    const origName = "@fixture/git-rename-orig";
    const origCmd = "git-rename-orig-cmd";
    const renamedName = "@fixture/git-rename-other";
    const remoteUrl = "https://fixture.invalid/hab17/rename-ext.git";
    const gitSource = `git+${remoteUrl}`;
    await writeExtensionSource(gitRepoDir, {
      name: origName,
      version: "1.0.0",
      commandName: origCmd,
    });
    await commitFixtureRepository(gitRepoDir);

    const gitEnv = {
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(gitRepoDir).href}.insteadOf`,
      GIT_CONFIG_VALUE_0: remoteUrl,
    };
    const gitInstall = await runHabitat(["plugins", "install", gitSource, "--silent"], {
      dataDir: gitDataDir,
      env: gitEnv,
    });
    expect(gitInstall, gitInstall.stderr).toMatchObject({ exitCode: 0 });
    expect(await runHabitat([origCmd], { dataDir: gitDataDir })).toMatchObject({
      exitCode: 0,
      stdout: `${origName} 1.0.0\n`,
    });

    // Rename upstream package.json name on main while remaining a valid Oclif plugin.
    await writeExtensionSource(gitRepoDir, {
      name: renamedName,
      version: "1.1.0",
      commandName: "git-rename-other-cmd",
    });
    const commitEnv = {
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
    };
    for (const argv of [
      ["add", "--all"],
      ["commit", "--quiet", "-m", "rename package"],
    ]) {
      const committed = await run("git", argv, { cwd: gitRepoDir, env: commitEnv });
      expect(committed, committed.stderr).toMatchObject({ exitCode: 0 });
    }
    const rev2Result = await run("git", ["rev-parse", "HEAD"], { cwd: gitRepoDir, env: commitEnv });
    expect(rev2Result, rev2Result.stderr).toMatchObject({ exitCode: 0 });
    const renamedCommit = rev2Result.stdout.trim();

    // Point the saved unaliased URL explicitly at the renamed commit (without removing bun.lock),
    // then prove update and UPDATE_HOOK refuse and roll back to this exact pre-update state.
    const gitPjsonPath = path.join(gitDataDir, "package.json");
    const gitManifest = JSON.parse(await readFile(gitPjsonPath, "utf8")) as {
      oclif: { plugins: { name: string; type: string; url?: string }[] };
    };
    gitManifest.oclif.plugins = gitManifest.oclif.plugins.map((entry) =>
      entry.name === origName ? { ...entry, url: `${gitSource}#${renamedCommit}` } : entry
    );
    await writeFile(gitPjsonPath, `${JSON.stringify(gitManifest, null, 2)}\n`);

    const beforeRename = await digestDirectory(gitDataDir);
    const coldCacheEnv = {
      ...gitEnv,
      BUN_INSTALL_CACHE_DIR: path.join(acceptanceRoot, "runtime/cache/bun-rename-update"),
    };
    const renameUpdate = await runHabitat(["plugins", "update"], {
      dataDir: gitDataDir,
      env: coldCacheEnv,
    });
    expect(renameUpdate.exitCode).not.toBe(0);
    expect(renameUpdate.stderr).toContain(renamedName);
    expect(await digestDirectory(gitDataDir)).toBe(beforeRename);

    const renameHook = await runInstalledUpdateHook(gitDataDir, coldCacheEnv);
    expect(renameHook.exitCode).not.toBe(0);
    expect(renameHook.stderr).toContain(renamedName);
    expect(await digestDirectory(gitDataDir)).toBe(beforeRename);

    expect(await runHabitat([origCmd], { dataDir: gitDataDir })).toMatchObject({
      exitCode: 0,
      stdout: `${origName} 1.0.0\n`,
    });
  }, 120_000);

  it("never invokes PATH npm, npx, or yarn and leaves provider homes untouched", async () => {
    expect(existsSync(guardSpawnLog)).toBe(false);
    expect(await providerState()).toEqual({ claude: "claude\n", codex: "codex\n" });
  });
});

async function freshDataDir(name: string): Promise<string> {
  const dir = path.join(acceptanceRoot, "runtime/data", name);
  await mkdir(dir, { recursive: true });
  return dir;
}

async function commitFixtureRepository(cwd: string): Promise<string> {
  const env = {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  for (const argv of [
    ["init", "--quiet", "--initial-branch=main"],
    ["add", "--all"],
    ["commit", "--quiet", "-m", "fixture"],
  ]) {
    const result = await run("git", argv, { cwd, env });
    expect(result, result.stderr).toMatchObject({ exitCode: 0 });
  }
  const revision = await run("git", ["rev-parse", "HEAD"], { cwd, env });
  expect(revision, revision.stderr).toMatchObject({ exitCode: 0 });
  return revision.stdout.trim();
}

function unwrapOclifWarn(stderr: string): string {
  return stderr.replace(/\s*\n\s*›\s*/gu, " ").replace(/\s+/gu, " ");
}

async function writeExtensionSource(
  dir: string,
  options: {
    readonly name: string;
    readonly version: string;
    readonly commandName?: string;
    readonly output?: string;
    readonly includeOclif?: boolean;
    readonly postinstallScript?: string;
    readonly extraDeps?: Readonly<Record<string, string>>;
  }
): Promise<void> {
  await mkdir(path.join(dir, "dist/commands"), { recursive: true });
  const includeOclif = options.includeOclif ?? true;
  const manifest: Record<string, unknown> = {
    name: options.name,
    version: options.version,
    license: "MIT",
    type: "module",
    files: includeOclif ? ["dist", "package.json"] : ["index.js", "package.json"],
    dependencies: {
      ...(options.extraDeps ?? {}),
    },
    ...(options.postinstallScript ? { scripts: { postinstall: options.postinstallScript } } : {}),
    ...(includeOclif
      ? {
          oclif: {
            commands: "./dist/commands",
            topicSeparator: " ",
          },
        }
      : {}),
  };
  await writeFile(path.join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  if (includeOclif) {
    const cmdName = options.commandName ?? "hello";
    const out = options.output ?? `${options.name} ${options.version}`;
    await writeFile(
      path.join(dir, `dist/commands/${cmdName}.js`),
      `import { Command } from ${JSON.stringify(pathToFileURL(path.join(oclifCoreSource, "lib/index.js")).href)};
export default class FixtureCommand extends Command {
  static description = "Fixture Oclif extension command";
  async run() {
    this.log(${JSON.stringify(out)});
  }
}
`
    );
  } else {
    await writeFile(
      path.join(dir, "index.js"),
      `export const version = ${JSON.stringify(options.version)};\n`
    );
  }
}

async function buildPackedFixture(options: {
  readonly name: string;
  readonly version: string;
  readonly commandName?: string;
  readonly output?: string;
  readonly includeOclif?: boolean;
  readonly postinstallScript?: string;
  readonly extraDeps?: Readonly<Record<string, string>>;
}): Promise<PublishedPackageVersion> {
  const safe = `${options.name.replace(/^@/u, "").replace(/\//gu, "-")}-${options.version}`;
  const srcDir = path.join(
    acceptanceRoot,
    "fixtures",
    `src-${safe}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
  );
  await writeExtensionSource(srcDir, options);
  const filename = `${safe}.tgz`;
  const tarballPath = await packWithBun(srcDir, filename);
  const manifest = JSON.parse(await readFile(path.join(srcDir, "package.json"), "utf8"));
  const tarball = await readFile(tarballPath);
  return { filename, manifest, tarball, version: options.version };
}

async function packWithBun(root: string, expectedFilename: string): Promise<string> {
  const destination = path.join(acceptanceRoot, "packages");
  const packed = await run(
    bunExecutable,
    ["pm", "pack", "--ignore-scripts", "--destination", destination],
    { cwd: root, timeoutMs: 60_000 }
  );
  expect(packed, packed.stderr || packed.stdout).toMatchObject({ exitCode: 0 });
  const tarball = path.join(destination, expectedFilename);
  const stats = await lstat(tarball);
  expect(stats.isFile()).toBe(true);
  return tarball;
}

async function startScopedCliRegistry(
  packages: readonly {
    readonly name: string;
    readonly version: string;
    readonly filename: string;
    readonly manifest: Record<string, unknown>;
    readonly tarball: Buffer;
  }[]
): Promise<{ readonly origin: string; readonly requests: string[]; readonly server: Server }> {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const reqPath = (req.url ?? "/").split("?", 1)[0] ?? "/";
    requests.push(reqPath);
    for (const pkg of packages) {
      const encodedName = pkg.name.replace("/", "%2f");
      const tarballPath = `/${pkg.name}/-/${pkg.filename}`;
      if (reqPath === tarballPath) {
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(pkg.tarball.length),
        });
        res.end(pkg.tarball);
        return;
      }
      if (reqPath === `/${pkg.name}` || reqPath === `/${encodedName}`) {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        const origin = `http://127.0.0.1:${port}`;
        const body = JSON.stringify({
          name: pkg.name,
          "dist-tags": { latest: pkg.version },
          versions: {
            [pkg.version]: {
              ...pkg.manifest,
              dist: {
                tarball: `${origin}${tarballPath}`,
                shasum: createHash("sha1").update(pkg.tarball).digest("hex"),
                integrity: `sha512-${createHash("sha512").update(pkg.tarball).digest("base64")}`,
              },
            },
          },
        });
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        });
        res.end(body);
        return;
      }
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found" }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { origin: `http://127.0.0.1:${port}`, requests, server };
}

async function startExtensionFixtureServer(): Promise<{
  readonly origin: string;
  readonly requests: string[];
  readonly server: Server;
}> {
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    const reqPath = (req.url ?? "/").split("?", 1)[0] ?? "/";
    requests.push(reqPath);

    // Loopback HTTP tarball route
    if (reqPath === "/tarballs/http-ext.tgz") {
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(httpTarballBuffer.length),
      });
      res.end(httpTarballBuffer);
      return;
    }

    // Dumb-HTTP git bare repo route
    if (reqPath.startsWith("/git/git-ext.git/")) {
      const rel = reqPath.slice("/git/git-ext.git/".length);
      const target = path.resolve(gitBareDir, rel);
      if (isWithin(gitBareDir, target) && existsSync(target)) {
        const bytes = await readFile(target);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": String(bytes.length),
        });
        res.end(bytes);
        return;
      }
      res.writeHead(404);
      res.end();
      return;
    }

    // Registry tarball routes: /<name>/-/<filename>
    for (const [name, record] of registryVersions.entries()) {
      for (const entry of record.versions.values()) {
        if (reqPath === `/${name}/-/${entry.filename}`) {
          res.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": String(entry.tarball.length),
          });
          res.end(entry.tarball);
          return;
        }
      }
      const encodedName = name.replace("/", "%2f");
      if (reqPath === `/${name}` || reqPath === `/${encodedName}`) {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        const origin = `http://127.0.0.1:${port}`;
        const versionsObj: Record<string, unknown> = {};
        for (const [ver, entry] of record.versions.entries()) {
          versionsObj[ver] = {
            ...entry.manifest,
            dist: {
              tarball: `${origin}/${name}/-/${entry.filename}`,
              shasum: createHash("sha1").update(entry.tarball).digest("hex"),
              integrity: `sha512-${createHash("sha512").update(entry.tarball).digest("base64")}`,
            },
          };
        }
        const body = JSON.stringify({
          name,
          "dist-tags": record.distTags,
          versions: versionsObj,
        });
        res.writeHead(200, {
          "content-type": "application/json",
          "content-length": String(Buffer.byteLength(body)),
        });
        res.end(body);
        return;
      }
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "Not found", path: reqPath }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { origin: `http://127.0.0.1:${port}`, requests, server };
}

async function digestDirectory(rootDir: string): Promise<string> {
  const hash = createHash("sha256");
  async function walk(currentDir: string): Promise<void> {
    const entries = (await readdir(currentDir)).sort();
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry);
      const relPath = path.relative(rootDir, fullPath);
      const stats = await lstat(fullPath);
      const mode = stats.mode & 0o7777;
      if (stats.isSymbolicLink()) {
        const target = await readlink(fullPath);
        hash.update(`L:${mode}:${relPath}->${target}\n`);
      } else if (stats.isDirectory()) {
        hash.update(`D:${mode}:${relPath}\n`);
        await walk(fullPath);
      } else {
        hash.update(`F:${mode}:${relPath}:`);
        hash.update(await readFile(fullPath));
        hash.update("\n");
      }
    }
  }
  await walk(rootDir);
  return hash.digest("hex");
}

async function packageVersion(packagePath: string): Promise<string> {
  const value: unknown = JSON.parse(await readFile(packagePath, "utf8"));
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    typeof value.version !== "string"
  ) {
    throw new Error(`Package at ${packagePath} has no version.`);
  }
  return value.version;
}

async function runHabitat(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly dataDir?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly onStderr?: (chunk: string) => void;
    readonly registry?: string;
  } = {}
): Promise<CommandResult> {
  return run(habitatExecutable, args, {
    cwd: options.cwd ?? path.join(acceptanceRoot, "runtime/workspace"),
    env: {
      ...(options.dataDir ? { HABITAT_DATA_DIR: options.dataDir } : {}),
      ...(options.registry
        ? { HABITAT_NPM_REGISTRY: options.registry, NPM_CONFIG_REGISTRY: options.registry }
        : {}),
      ...(options.env ?? {}),
    },
    onStderr: options.onStderr,
    timeoutMs: 120_000,
  });
}

async function runInstalledUpdateHook(
  dataDir: string,
  env: NodeJS.ProcessEnv = {}
): Promise<CommandResult> {
  const installedCliRoot = await realpath(
    path.join(isolatedFrozenConsumer, "node_modules/@habitat-ai/cli")
  );
  return run(
    bunExecutable,
    [
      "-e",
      `import { createRequire } from "node:module";
       const { Config } = createRequire(${JSON.stringify(path.join(installedCliRoot, "package.json"))})("@oclif/core");
       const config = await Config.load({ root: ${JSON.stringify(installedCliRoot)} });
       const res = await config.runHook("update", {});
       if (res.failures.length > 0) { console.error(res.failures[0].error); process.exit(1); }
       if (res.successes.length !== 1) { console.error("expected 1 update hook success"); process.exit(1); }`,
    ],
    {
      cwd: isolatedFrozenConsumer,
      env: {
        HABITAT_DATA_DIR: dataDir,
        HABITAT_NPM_REGISTRY: extRegistryOrigin,
        HABITAT_COMMAND_TIMEOUT_MS: "0",
        ...env,
      },
    }
  );
}

async function run(
  executable: string,
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: NodeJS.ProcessEnv;
    readonly onStderr?: (chunk: string) => void;
    readonly timeoutMs?: number;
  } = {}
): Promise<CommandResult> {
  const env = childEnvironment(options.env);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd ?? workspaceRoot,
      env,
      shell: process.platform === "win32",
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      settle(() => reject(new Error(`${executable} exceeded its native Oclif timeout.`)));
    }, options.timeoutMs ?? 30_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdout.push(chunk));
    child.stderr.on("data", (chunk: string) => {
      stderr.push(chunk);
      options.onStderr?.(chunk);
    });
    child.on("error", (error) => settle(() => reject(error)));
    child.on("close", (exitCode) =>
      settle(() =>
        resolve({
          exitCode: exitCode ?? 1,
          stderr: stderr.join(""),
          stdout: stdout.join(""),
        })
      )
    );
  });
}

function childEnvironment(overrides?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const runtimeRoot = path.join(acceptanceRoot, "runtime");
  const env: NodeJS.ProcessEnv = {
    BUN_INSTALL_CACHE_DIR: path.join(runtimeRoot, "cache/bun"),
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
    CLAUDE_CONFIG_DIR: path.join(runtimeRoot, "claude-home"),
    CODEX_HOME: path.join(runtimeRoot, "codex-home"),
    HABITAT_CACHE_DIR: path.join(runtimeRoot, "cache/habitat"),
    HABITAT_CONFIG_DIR: path.join(runtimeRoot, "config/habitat"),
    HABITAT_DATA_DIR: path.join(runtimeRoot, "data/default"),
    HOME: path.join(runtimeRoot, "home"),
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    NODE_ENV: "production",
    NO_COLOR: "1",
    PATH: [guardDir, path.dirname(bunExecutable), path.dirname(process.execPath), process.env.PATH]
      .filter(Boolean)
      .join(path.delimiter),
    PATHEXT: process.env.PATHEXT,
    SystemRoot: process.env.SystemRoot,
    TEMP: path.join(runtimeRoot, "tmp"),
    TMP: path.join(runtimeRoot, "tmp"),
    TMPDIR: path.join(runtimeRoot, "tmp"),
    WINDIR: process.env.WINDIR,
    XDG_CACHE_HOME: path.join(runtimeRoot, "cache"),
    XDG_CONFIG_HOME: path.join(runtimeRoot, "config"),
    XDG_DATA_HOME: path.join(runtimeRoot, "data"),
  };
  for (const name of gitLocalEnvironmentVariables) delete env[name];
  Object.assign(env, overrides);
  delete env.FORCE_COLOR;
  return env;
}

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  for (const name of gitLocalEnvironmentVariables) delete env[name];
  return env;
}

async function providerState() {
  const runtimeRoot = path.join(acceptanceRoot, "runtime");
  return {
    claude: await readFile(path.join(runtimeRoot, "claude-home/sentinel"), "utf8"),
    codex: await readFile(path.join(runtimeRoot, "codex-home/sentinel"), "utf8"),
  };
}

async function removeOwnedFixture(root: string): Promise<void> {
  const stats = await lstat(root);
  const canonical = await realpath(root);
  const basename = path.basename(canonical);
  const suffix = basename.slice(FIXTURE_PREFIX.length);
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    canonical !== root ||
    path.dirname(canonical) !== temporaryParent ||
    !basename.startsWith(FIXTURE_PREFIX) ||
    suffix.length !== 6 ||
    !/^[A-Za-z0-9]+$/u.test(suffix)
  ) {
    throw new Error(`Refusing to remove unexpected native Oclif fixture: ${root}`);
  }
  await rm(canonical, { recursive: true, force: false });
}

function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}
