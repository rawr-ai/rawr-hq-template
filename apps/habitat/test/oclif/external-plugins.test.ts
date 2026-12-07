import { spawn } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command, type Config } from "@oclif/core";
import { afterEach, describe, expect, it } from "vitest";

import { parseUntrustedPackages } from "../../src/external-plugins/bun-runner";
import {
  ExternalPluginsManager,
  formatBlockedScriptsWarning,
  normaliseUpdateTag,
} from "../../src/external-plugins/manager";
import { parsePluginInput, unsupportedSpecifierReason } from "../../src/external-plugins/specifier";
import {
  applyTrustedDependenciesState,
  buildNormalizedPjson,
  captureDataDirSnapshot,
  normalizePluginRegistrations,
  readTrustedDependenciesState,
  replaceManifestObjectAtomically,
  restoreDataDirSnapshot,
  withDataDirLock,
} from "../../src/external-plugins/state";
import { attachAppNativeCommand } from "../../src/harness/oclif/source-bundle";
import * as hostExports from "../../src/host";
import { sourceBundle } from "../../src/oclif";

const cliRoot = fileURLToPath(new URL("../..", import.meta.url));
const workspaceRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

describe("external CLI plugins specifier and argv mapping", () => {
  it("preserves npm name, tag, range, pin, bare local path, file:, file://, Git, and HTTP(S) tarball forms", async () => {
    const dir = await makeTempDir("habitat-specifier-");
    const existingBare = path.join(dir, "local-ext.tgz");
    await writeFile(existingBare, "fixture");

    await expect(parsePluginInput("my-plugin")).resolves.toEqual({
      type: "npm",
      name: "my-plugin",
      tag: "latest",
      explicitTag: false,
    });
    await expect(parsePluginInput("@scope/ext@^1.0.0")).resolves.toEqual({
      type: "npm",
      name: "@scope/ext",
      tag: "^1.0.0",
      explicitTag: true,
    });
    await expect(parsePluginInput("@scope/ext@1.0.0")).resolves.toEqual({
      type: "npm",
      name: "@scope/ext",
      tag: "1.0.0",
      explicitTag: true,
    });
    await expect(parsePluginInput("git+https://example.invalid/org/ext.git")).resolves.toEqual({
      type: "repo",
      url: "git+https://example.invalid/org/ext.git",
      bunSpecifier: "git+https://example.invalid/org/ext.git",
    });
    await expect(parsePluginInput("git+http://127.0.0.1:9999/ext.git")).resolves.toEqual({
      type: "repo",
      url: "git+http://127.0.0.1:9999/ext.git",
      bunSpecifier: "git+http://127.0.0.1:9999/ext.git",
    });
    await expect(
      parsePluginInput("https://example.invalid/releases/ext-1.0.0.tgz")
    ).resolves.toEqual({
      type: "repo",
      url: "https://example.invalid/releases/ext-1.0.0.tgz",
      bunSpecifier: "https://example.invalid/releases/ext-1.0.0.tgz",
    });
    await expect(
      parsePluginInput("org/ext", { checkLocalPathExists: async () => false })
    ).resolves.toEqual({
      type: "repo",
      url: "https://github.com/org/ext",
      bunSpecifier: "https://github.com/org/ext",
    });
    await expect(parsePluginInput("github:org/ext#v1")).resolves.toEqual({
      type: "repo",
      url: "https://github.com/org/ext#v1",
      bunSpecifier: "https://github.com/org/ext#v1",
    });

    const fileUrl = pathToFileURL(existingBare).href;
    await expect(parsePluginInput(fileUrl)).resolves.toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingBare,
      bunSpecifier: existingBare,
    });
    await expect(parsePluginInput(`file:${existingBare}`)).resolves.toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingBare,
      bunSpecifier: existingBare,
    });

    // Existing bare local path takes precedence over GitHub shorthand
    const bareParsed = await parsePluginInput(path.relative(process.cwd(), existingBare));
    expect(bareParsed).toEqual({
      type: "file",
      url: fileUrl,
      localPath: existingBare,
      bunSpecifier: existingBare,
    });
  });

  it("recognizes existing bare local paths named extension.git or @scope/ext before heuristic classification while keeping explicit URLs and versioned specs decisive", async () => {
    const callerDir = await makeTempDir("habitat-bare-paths-");
    const extGitDir = path.join(callerDir, "extension.git");
    const scopedDir = path.join(callerDir, "@scope/ext");
    const shorthandDir = path.join(callerDir, "org/local-ext");
    await mkdir(extGitDir, { recursive: true });
    await mkdir(scopedDir, { recursive: true });
    await mkdir(shorthandDir, { recursive: true });

    // Existing bare local paths take precedence over heuristic .git, scoped-name, and shorthand
    await expect(parsePluginInput("extension.git", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(extGitDir).href,
      localPath: extGitDir,
      bunSpecifier: extGitDir,
    });
    await expect(parsePluginInput("@scope/ext", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(scopedDir).href,
      localPath: scopedDir,
      bunSpecifier: scopedDir,
    });
    await expect(parsePluginInput("org/local-ext", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(shorthandDir).href,
      localPath: shorthandDir,
      bunSpecifier: shorthandDir,
    });

    // Explicit versioned registry syntax remains decisive even when matching bare paths exist
    await expect(parsePluginInput("@scope/ext@1.0.0", { baseDir: callerDir })).resolves.toEqual({
      type: "npm",
      name: "@scope/ext",
      tag: "1.0.0",
      explicitTag: true,
    });
    await expect(parsePluginInput("extension.git@1.0.0", { baseDir: callerDir })).resolves.toEqual({
      type: "npm",
      name: "extension.git",
      tag: "1.0.0",
      explicitTag: true,
    });

    // Explicit ./ paths resolve locally even before existence checks
    const explicitDot = path.join(callerDir, "nonexistent-local");
    await expect(parsePluginInput("./nonexistent-local", { baseDir: callerDir })).resolves.toEqual({
      type: "file",
      url: pathToFileURL(explicitDot).href,
      localPath: explicitDot,
      bunSpecifier: explicitDot,
    });

    // Non-existent bare paths still fall back to heuristic .git / scoped npm / GitHub shorthand
    await expect(parsePluginInput("missing.git", { baseDir: callerDir })).resolves.toEqual({
      type: "repo",
      url: "missing.git",
      bunSpecifier: "missing.git",
    });
    await expect(parsePluginInput("@scope/missing", { baseDir: callerDir })).resolves.toEqual({
      type: "npm",
      name: "@scope/missing",
      tag: "latest",
      explicitTag: false,
    });

    // Saved relative file: URL resolves against explicit baseDir (dataDir), not caller CWD
    const dataDir = path.join(callerDir, "nested/data");
    const expectedFromDataDir = path.resolve(dataDir, "../sibling-ext.tgz");
    await expect(
      parsePluginInput("file:../sibling-ext.tgz", { baseDir: dataDir })
    ).resolves.toEqual({
      type: "file",
      url: pathToFileURL(expectedFromDataDir).href,
      localPath: expectedFromDataDir,
      bunSpecifier: expectedFromDataDir,
    });
  });

  it("explicitly rejects pinned Bun 1.3.14 failing Git schemes and invalid inputs with CLIError", async () => {
    expect(unsupportedSpecifierReason("git+file:///tmp/repo")).toContain("git+file://");
    expect(unsupportedSpecifierReason("git://example.invalid/org/repo.git")).toContain("git://");
    await expect(parsePluginInput("git+file:///tmp/repo")).rejects.toThrow(
      "Unsupported plugin specifier"
    );
    await expect(parsePluginInput("git://example.invalid/org/repo.git")).rejects.toThrow(
      "Unsupported plugin specifier"
    );
    await expect(parsePluginInput("ftp://example.invalid/ext.tgz")).rejects.toThrow(
      "Unsupported plugin URL scheme"
    );
    await expect(parsePluginInput("   ")).rejects.toThrow("must not be empty");
  });
});

describe("external CLI plugins state, trust tri-state, and warning conditionality", () => {
  it("preserves absent, empty, and populated trustedDependencies without initializing or merging", () => {
    const absentManifest = buildNormalizedPjson("@habitat-ai/cli", {
      name: "@habitat-ai/cli",
      customField: "keep-me",
      oclif: { schema: 1, plugins: ["legacy-string-plugin"] },
    });
    expect(Object.hasOwn(absentManifest, "trustedDependencies")).toBe(false);
    expect(absentManifest.customField).toBe("keep-me");
    expect(absentManifest.oclif?.plugins).toEqual([
      { name: "legacy-string-plugin", tag: "latest", type: "user" },
    ]);

    const emptyManifest = buildNormalizedPjson("@habitat-ai/cli", {
      trustedDependencies: [],
      oclif: { schema: 1, plugins: [] },
    });
    expect(readTrustedDependenciesState(emptyManifest)).toEqual({ kind: "present", values: [] });
    expect(emptyManifest.trustedDependencies).toEqual([]);

    const populatedManifest = buildNormalizedPjson("@habitat-ai/cli", {
      trustedDependencies: ["pkg-a", "pkg-b"],
      oclif: { schema: 1, plugins: [] },
    });
    expect(readTrustedDependenciesState(populatedManifest)).toEqual({
      kind: "present",
      values: ["pkg-a", "pkg-b"],
    });

    const target: Record<string, unknown> = { trustedDependencies: ["old"] };
    applyTrustedDependenciesState(target, { kind: "absent" });
    expect(Object.hasOwn(target, "trustedDependencies")).toBe(false);
  });

  it("deduplicates normalized registrations and restores dataDir snapshots including package-lock.json", async () => {
    expect(
      normalizePluginRegistrations([
        "ext-a",
        { name: "ext-a", tag: "^1.0.0", type: "user" },
        { name: "ext-link", root: "/tmp/ext-link", type: "link" },
      ])
    ).toEqual([
      { name: "ext-a", tag: "^1.0.0", type: "user" },
      { name: "ext-link", root: "/tmp/ext-link", type: "link" },
    ]);

    const dir = await makeTempDir("habitat-snapshot-");
    const pjsonPath = path.join(dir, "package.json");
    const pkgLockPath = path.join(dir, "package-lock.json");
    const bunLockPath = path.join(dir, "bun.lock");
    await writeFile(pjsonPath, '{"name":"@habitat-ai/cli","private":true}\n');
    await writeFile(pkgLockPath, '{"lockfileVersion":3}\n');
    const snap = await captureDataDirSnapshot(dir);

    await writeFile(pjsonPath, '{"mutated":true}\n');
    await writeFile(bunLockPath, "mutated-bun-lock\n");
    await rm(pkgLockPath);
    await restoreDataDirSnapshot(snap);

    expect(await readFile(pjsonPath, "utf8")).toBe('{"name":"@habitat-ai/cli","private":true}\n');
    expect(await readFile(pkgLockPath, "utf8")).toBe('{"lockfileVersion":3}\n');
    await expect(readFile(bunLockPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("emits creation/default-list replacement warning only when the owning manifest lacks trustedDependencies", () => {
    const whenAbsent = formatBlockedScriptsWarning({
      blockedPackages: ["@fixture/scripted"],
      owningDir: "/data/habitat",
      manifestLacksTrustedDependencies: true,
    });
    expect(whenAbsent).toContain("@fixture/scripted");
    expect(whenAbsent).toContain("bun pm trust @fixture/scripted");
    expect(whenAbsent).toContain('will create "trustedDependencies" and replace Bun\'s built-in');

    const whenPresent = formatBlockedScriptsWarning({
      blockedPackages: ["@fixture/scripted"],
      owningDir: "/data/habitat",
      manifestLacksTrustedDependencies: false,
    });
    expect(whenPresent).toContain("@fixture/scripted");
    expect(whenPresent).toContain("bun pm trust @fixture/scripted");
    expect(whenPresent).not.toContain('will create "trustedDependencies"');
  });

  it("parses bun pm untrusted output and preserves exact pins vs tags/ranges on update", () => {
    expect(
      parseUntrustedPackages(
        [
          "bun pm untrusted v1.3.14",
          "./node_modules/@fixture/scripted @1.0.0",
          "plain-pkg@2.1.0",
          "Found 2 untrusted dependencies with scripts.",
        ].join("\n")
      )
    ).toEqual(["@fixture/scripted", "plain-pkg"]);

    const modified: Parameters<typeof normaliseUpdateTag>[1] = [];
    expect(normaliseUpdateTag({}, modified, { name: "ext", tag: "latest", type: "user" })).toBe(
      "ext@latest"
    );
    expect(normaliseUpdateTag({}, modified, { name: "ext", tag: "^1.0.0", type: "user" })).toBe(
      "ext@^1.0.0"
    );
    expect(normaliseUpdateTag({}, modified, { name: "ext", tag: "1.0.0", type: "user" })).toBe(
      "ext@1.0.0"
    );
  });

  it("enforces strict Config.valid === true without any @oclif/plugin-legacy bypass", () => {
    const mockConfig = {
      dataDir: "/tmp/unused",
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      plugins: new Map([["@oclif/plugin-legacy", { name: "@oclif/plugin-legacy" }]]),
    } as unknown as Config;
    const manager = new ExternalPluginsManager({ config: mockConfig });

    expect(manager.assertValidPlugin({ valid: true } as unknown as Config)).toBe(true);
    expect(() =>
      manager.assertValidPlugin({
        valid: false,
        _base: "@oclif/plugin-legacy",
      } as unknown as Config)
    ).toThrow("plugin is invalid");
  });

  it("preserves registration for retry when bun remove fails on a present package, while clearing genuinely stale missing entries", async () => {
    const dataDir = await makeTempDir("habitat-uninstall-retry-");
    const pjsonPath = path.join(dataDir, "package.json");
    const mockConfig = {
      dataDir,
      name: "@habitat-ai/cli",
      pjson: { oclif: {} },
      plugins: new Map(),
      scopedEnvVar: () => undefined,
    } as unknown as Config;

    // 1. Present package where bun remove fails: must throw and keep registration + dependency for retry
    await mkdir(path.join(dataDir, "node_modules/@fixture/present"), { recursive: true });
    await writeFile(
      pjsonPath,
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: { "@fixture/present": "1.0.0" },
          trustedDependencies: ["@fixture/present"],
          oclif: {
            schema: 1,
            plugins: [{ name: "@fixture/present", tag: "latest", type: "user" }],
          },
        },
        null,
        2
      )}\n`
    );
    const manager = new ExternalPluginsManager({ config: mockConfig });
    manager.bun.assertAvailable = () => "/mock/bun";
    manager.bun.remove = async () => {
      throw new Error("simulated bun remove failure");
    };
    await expect(manager.uninstall("@fixture/present")).rejects.toThrow(
      "simulated bun remove failure"
    );
    const afterFailed = JSON.parse(await readFile(pjsonPath, "utf8")) as {
      dependencies: Record<string, string>;
      trustedDependencies: string[];
      oclif: { plugins: { name: string }[] };
    };
    expect(afterFailed.dependencies["@fixture/present"]).toBe("1.0.0");
    expect(afterFailed.trustedDependencies).toEqual(["@fixture/present"]);
    expect(afterFailed.oclif.plugins).toEqual([
      { name: "@fixture/present", tag: "latest", type: "user" },
    ]);

    // 2. Stale registration absent from both dependencies and node_modules: clears cleanly without invoking bun remove
    await writeFile(
      pjsonPath,
      `${JSON.stringify(
        {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: ["keep-me"],
          oclif: {
            schema: 1,
            plugins: [{ name: "@fixture/stale-missing", tag: "latest", type: "user" }],
          },
        },
        null,
        2
      )}\n`
    );
    await expect(manager.uninstall("@fixture/stale-missing")).resolves.toBeUndefined();
    const afterStale = JSON.parse(await readFile(pjsonPath, "utf8")) as {
      trustedDependencies: string[];
      oclif: { plugins: { name: string }[] };
    };
    expect(afterStale.oclif.plugins).toEqual([]);
    expect(afterStale.trustedDependencies).toEqual(["keep-me"]);
  });

  it("retains dataDir package.json and trustedDependencies when hard reset fails removing node_modules and only logs completed removals", async () => {
    const dataDir = await makeTempDir("habitat-hard-reset-order-");
    const lockedParent = path.join(dataDir, "node_modules/locked-dir");
    const lockedChild = path.join(lockedParent, "entry.txt");
    await mkdir(lockedParent, { recursive: true });
    await writeFile(lockedChild, "locked\n");
    const pjsonPath = path.join(dataDir, "package.json");
    const originalManifest = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/ext": "1.0.0" },
        trustedDependencies: ["@fixture/ext"],
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/ext", tag: "latest", type: "user" }],
        },
      },
      null,
      2
    )}\n`;
    await writeFile(pjsonPath, originalManifest);
    await writeFile(path.join(dataDir, "bun.lock"), "{}\n");

    const runResetHard = async () =>
      runChild(
        "bun",
        [
          "-e",
          `import { Config } from "@oclif/core";
           const config = await Config.load({ root: ${JSON.stringify(cliRoot)} });
           await config.runCommand("plugins:reset", ["--hard"]);`,
        ],
        {
          cwd: cliRoot,
          env: {
            ...process.env,
            HABITAT_DATA_DIR: dataDir,
            NO_COLOR: "1",
          },
        }
      );

    // Make lockedParent read-only so removing node_modules fails with EACCES
    await chmod(lockedParent, 0o555);
    try {
      const failed = await runResetHard();
      expect(failed.exitCode).not.toBe(0);
      // package.json and bun.lock must still be intact for retry!
      expect(await readFile(pjsonPath, "utf8")).toBe(originalManifest);
      expect(await readFile(path.join(dataDir, "bun.lock"), "utf8")).toBe("{}\n");
      // Must NOT falsely report removing package.json or node_modules
      expect(failed.stdout).not.toContain("Removed the following files:");
      expect(failed.stdout).not.toContain(pjsonPath);
    } finally {
      await chmod(lockedParent, 0o755);
    }

    // Retry succeeds after permissions are restored and reports only actually existing files removed
    const retried = await runResetHard();
    expect(retried.exitCode, retried.stderr || retried.stdout).toBe(0);
    await expect(readFile(pjsonPath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(retried.stdout).toContain("Removed the following files:");
    expect(retried.stdout).toContain(path.join(dataDir, "node_modules"));
    expect(retried.stdout).toContain(path.join(dataDir, "bun.lock"));
    expect(retried.stdout).toContain(pjsonPath);
    expect(retried.stdout).not.toContain("yarn.lock");
  }, 30_000);

  it("reports abandoned dataDir locks cleanly without unsafe automatic unlink", async () => {
    const dataDir = await makeTempDir("habitat-abandoned-lock-");
    const lockPath = path.join(dataDir, ".habitat-plugins.lock");
    // Use an unreachable dead PID to simulate a crashed writer without auto-unlinking
    await writeFile(lockPath, JSON.stringify({ pid: 999_999, createdAt: Date.now() }), "utf8");

    await expect(withDataDirLock(dataDir, async () => "never")).rejects.toThrow(
      `Found an abandoned habitat plugins lock at ${lockPath}`
    );
    // Lock file must still exist (never auto-unlinked by contending readers)
    expect(await readFile(lockPath, "utf8")).toContain("999999");
  });

  it("preserves prior package.json intact when atomic seed replacement fails during reset --hard --reinstall", async () => {
    const dataDir = await makeTempDir("habitat-atomic-seed-");
    const pjsonPath = path.join(dataDir, "package.json");
    const originalManifest = `${JSON.stringify(
      {
        name: "@habitat-ai/cli",
        private: true,
        trustedDependencies: ["@fixture/ext"],
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/ext", tag: "latest", type: "user" }],
        },
      },
      null,
      2
    )}\n`;
    await writeFile(pjsonPath, originalManifest);

    // Make dataDir read-only so writing the temp seed file fails; original manifest must survive intact
    await chmod(dataDir, 0o555);
    try {
      await expect(
        replaceManifestObjectAtomically(pjsonPath, {
          name: "@habitat-ai/cli",
          private: true,
          dependencies: {},
          trustedDependencies: ["@fixture/ext"],
          oclif: { schema: 1, plugins: [] },
        })
      ).rejects.toThrow();
      expect(await readFile(pjsonPath, "utf8")).toBe(originalManifest);
    } finally {
      await chmod(dataDir, 0o755);
    }

    // Once writable, atomic replacement updates cleanly with preserved trust
    await replaceManifestObjectAtomically(pjsonPath, {
      name: "@habitat-ai/cli",
      private: true,
      dependencies: {},
      trustedDependencies: ["@fixture/ext"],
      oclif: { schema: 1, plugins: [] },
    });
    const replaced = JSON.parse(await readFile(pjsonPath, "utf8")) as {
      trustedDependencies: string[];
      oclif: { plugins: unknown[] };
    };
    expect(replaced.trustedDependencies).toEqual(["@fixture/ext"]);
    expect(replaced.oclif.plugins).toEqual([]);
  });
});

describe("root inventory seam, export closure, same-root class check, and Node host refusal", () => {
  it("keeps @habitat-ai/cli/host export closure sealed and enforces attachAppNativeCommand collisions", () => {
    expect(Object.keys(hostExports).sort()).toEqual([
      "FINALLY_HOOK",
      "createOclifHost",
      "createOclifSourceBundle",
      "writeJsonResult",
    ]);

    class Dummy extends Command {
      async run(): Promise<void> {}
    }
    expect(() => attachAppNativeCommand(sourceBundle, "resolve", Dummy)).toThrow(
      "Selected CLI command IDs collide."
    );
    expect(() => attachAppNativeCommand(sourceBundle, "version:check", Dummy)).toThrow(
      "Selected CLI command IDs collide."
    );
    expect(() => attachAppNativeCommand(sourceBundle, "plugins", Dummy)).toThrow(
      "Selected CLI command IDs collide."
    );
  });

  it("rejects a single swapped root command class from the exact same package root with zero SDK startup", async () => {
    const rootCopy = await makeTempDir("habitat-same-root-control-");
    await cp(path.join(cliRoot, "package.json"), path.join(rootCopy, "package.json"));
    await cp(path.join(cliRoot, "oclif.manifest.json"), path.join(rootCopy, "oclif.manifest.json"));
    await cp(path.join(cliRoot, "dist"), path.join(rootCopy, "dist"), { recursive: true });
    await symlink(
      path.join(workspaceRoot, "node_modules"),
      path.join(rootCopy, "node_modules"),
      "dir"
    );

    const runProbe = async (mode: "control" | "mutated") => {
      const script = `
        import { createOclifHost } from ${JSON.stringify(pathToFileURL(path.join(rootCopy, "dist/host.js")).href)};
        import { sourceBundle } from ${JSON.stringify(pathToFileURL(path.join(rootCopy, "dist/oclif.js")).href)};
        let startup = 0;
        const host = createOclifHost({
          harnessId: "habitat.oclif",
          root: ${JSON.stringify(rootCopy)},
          sourceBundle,
          args: ["plugins", "--json"],
        });
        try {
          const value = await host.run(async () => { startup += 1; throw new Error("SDK_MUST_NOT_START"); });
          console.log(JSON.stringify({ mode: ${JSON.stringify(mode)}, ok: true, startup, isArray: Array.isArray(value) }));
        } catch (error) {
          console.log(JSON.stringify({ mode: ${JSON.stringify(mode)}, ok: false, startup, error: String(error) }));
        }
      `;
      return runChild(process.execPath, ["-e", script], { cwd: rootCopy });
    };

    const control = await runProbe("control");
    expect(control.exitCode, control.stderr).toBe(0);
    expect(JSON.parse(control.stdout.trim().split("\n").at(-1)!)).toEqual({
      mode: "control",
      ok: true,
      startup: 0,
      isArray: true,
    });

    // Mutate only the exported `plugins` class in the exact same root copy
    const oclifEntry = path.join(rootCopy, "dist/oclif.js");
    const original = await readFile(oclifEntry, "utf8");
    const patched = original.replace(/export\s*\{([^}]+)\}/u, (_m, body: string) => {
      const rewritten = body.replace(/\bCOMMANDS\b/u, "__SWAPPED_COMMANDS as COMMANDS");
      return `const __OrigPlugins = COMMANDS.plugins;\nclass __SwappedPlugins extends __OrigPlugins {}\nconst __SWAPPED_COMMANDS = Object.freeze({ ...COMMANDS, plugins: __SwappedPlugins });\nexport {${rewritten}}`;
    });
    expect(patched).not.toBe(original);
    await writeFile(oclifEntry, patched);

    const mutated = await runProbe("mutated");
    expect(mutated.exitCode, mutated.stderr).toBe(0);
    expect(JSON.parse(mutated.stdout.trim().split("\n").at(-1)!)).toEqual({
      mode: "mutated",
      ok: false,
      startup: 0,
      error: "TypeError: Native Oclif discovery loaded a different command source.",
    });
  }, 30_000);

  it("refuses mutating external lifecycle commands and UPDATE_HOOK under Node with zero package-manager spawns", async () => {
    const dataDir = await makeTempDir("habitat-node-refusal-");
    const guardDir = await makeTempDir("habitat-node-guard-");
    const spawnLog = path.join(guardDir, "spawns.log");
    for (const tool of ["bun", "npm", "npx", "yarn"]) {
      const shim = path.join(guardDir, tool);
      await writeFile(shim, `#!/bin/sh\necho "${tool} $*" >> "${spawnLog}"\nexit 99\n`, {
        mode: 0o755,
      });
    }
    const linkedDir = path.join(dataDir, "linked-bun-ext");
    await mkdir(path.join(linkedDir, "dist/commands"), { recursive: true });
    await writeFile(
      path.join(linkedDir, "package.json"),
      JSON.stringify({
        name: "@fixture/node-refusal-linked",
        version: "1.0.0",
        type: "module",
        oclif: { commands: "./dist/commands" },
      })
    );
    await writeFile(path.join(linkedDir, "bun.lock"), "{}\n");
    await writeFile(
      path.join(dataDir, "package.json"),
      JSON.stringify({
        name: "@habitat-ai/cli",
        private: true,
        dependencies: { "@fixture/existing": "1.0.0" },
        oclif: {
          schema: 1,
          plugins: [{ name: "@fixture/existing", tag: "latest", type: "user" }],
        },
      })
    );

    const nodeScript = `
      import { Config } from "@oclif/core";
      const config = await Config.load({ root: ${JSON.stringify(cliRoot)} });
      const outcomes = {};
      for (const [label, fn] of [
        ["install", () => config.runCommand("plugins:install", ["@fixture/other"])],
        ["update", () => config.runCommand("plugins:update", [])],
        ["uninstall", () => config.runCommand("plugins:uninstall", ["@fixture/existing"])],
        ["reset", () => config.runCommand("plugins:reset", [])],
        ["link-install", () => config.runCommand("plugins:link", [${JSON.stringify(linkedDir)}])],
        ["update-hook", async () => {
          const res = await config.runHook("update", {});
          if (res.failures.length > 0) throw res.failures[0].error;
        }],
      ]) {
        try {
          await fn();
          outcomes[label] = "UNEXPECTED_OK";
        } catch (err) {
          outcomes[label] = err instanceof Error ? err.message : String(err);
        }
      }
      // Read-only plugins listing still works under Node
      const listed = await config.runCommand("plugins", ["--json"]);
      outcomes.readOnlyList = Array.isArray(listed);
      console.log(JSON.stringify(outcomes));
      process.exitCode = 0;
    `;

    const result = await runChild("node", ["--input-type=module", "-e", nodeScript], {
      cwd: cliRoot,
      env: {
        ...process.env,
        HABITAT_DATA_DIR: dataDir,
        PATH: `${guardDir}${path.delimiter}${process.env.PATH ?? ""}`,
        NO_COLOR: "1",
      },
    });
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    const parsed = JSON.parse(result.stdout.trim().split("\n").at(-1)!) as Record<string, unknown>;
    for (const label of [
      "install",
      "update",
      "uninstall",
      "reset",
      "link-install",
      "update-hook",
    ]) {
      expect(String(parsed[label]), label).toContain("require the Bun runtime");
    }
    expect(parsed.readOnlyList).toBe(true);
    await expect(readFile(spawnLog, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  }, 30_000);
});

function runChild(
  executable: string,
  args: readonly string[],
  options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv }
): Promise<{ readonly exitCode: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });
}
