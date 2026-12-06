import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Command } from "@oclif/core";
import { afterEach, describe, expect, it } from "vitest";

import { parseUntrustedPackages } from "../../src/external-plugins/bun-runner";
import {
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
  restoreDataDirSnapshot,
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
