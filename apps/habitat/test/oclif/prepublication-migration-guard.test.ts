import { spawnSync } from "node:child_process";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { preparePrepublicationMigrationGuardEnvironment } from "../support/prepublication-migration-guard.js";

describe("prepublication migration npm/npx guard", () => {
  it.skipIf(process.platform === "win32")(
    "routes unexpected npm/npx calls to the failure-only guard across bunx, nested bun nx, and direct nx while preserving fixture PATH and NODE_OPTIONS",
    async () => {
      const root = await realpath(await mkdtemp(path.join(tmpdir(), "habitat migration guard ")));
      try {
        const guardDir = path.join(root, "guard");
        const runtimeDir = path.join(root, "runtime with space");
        const projectDir = path.join(root, "single-package-fixture");
        const projectBinDir = path.join(projectDir, "node_modules", ".bin");
        const fixtureBinDir = path.join(root, "consumer", "node_modules", ".bin");
        const guardLog = path.join(guardDir, "calls.log");
        const decoyLog = path.join(projectDir, "decoy.log");
        const observerLog = path.join(root, "observer.log");
        const observerPath = path.join(runtimeDir, "existing-observer.mjs");

        await Promise.all([
          mkdir(guardDir, { recursive: true }),
          mkdir(runtimeDir, { recursive: true }),
          mkdir(projectBinDir, { recursive: true }),
          mkdir(fixtureBinDir, { recursive: true }),
        ]);

        // Safe failure-only guard shims (exit 127, no registry access).
        await writeExecutable(
          path.join(guardDir, "npm"),
          `#!/bin/sh\nprintf 'npm:unexpected\\n' >> '${guardLog}'\nexit 127\n`
        );
        await writeExecutable(
          path.join(guardDir, "npx"),
          `#!/bin/sh\nprintf 'npx:unexpected\\n' >> '${guardLog}'\nexit 127\n`
        );

        // Disposable hoisted decoys in project node_modules/.bin and an inherited fixture bin dir.
        for (const binDir of [projectBinDir, fixtureBinDir]) {
          await writeExecutable(
            path.join(binDir, "npm"),
            `#!/bin/sh\nprintf 'decoy:npm\\n' >> '${decoyLog}'\nexit 0\n`
          );
          await writeExecutable(
            path.join(binDir, "npx"),
            `#!/bin/sh\nprintf 'decoy:npx\\n' >> '${decoyLog}'\nexit 0\n`
          );
        }
        await writeExecutable(path.join(fixtureBinDir, "fixture-tool"), "#!/bin/sh\nexit 0\n");

        await writeFile(
          path.join(projectDir, "package.json"),
          `${JSON.stringify({ name: "single-package-fixture", private: true }, null, 2)}\n`
        );

        // Node CLI double exercising top-level bunx/direct launch plus nested `bun nx` re-exec
        // (matching pinned Nx 23.1.0/23.1.1 runMigrations -> runNxSync -> `bun nx`).
        await writeExecutable(
          path.join(projectBinDir, "nx"),
          [
            "#!/usr/bin/env node",
            'const { spawnSync } = require("node:child_process");',
            'const stage = process.argv[2] ?? "outer";',
            'const npmStatus = spawnSync("npm", ["view", "@habitat-ai/cli@0.9.0", "version"]).status;',
            'const npxStatus = spawnSync("npx", ["nx", "--version"]).status;',
            'const toolStatus = spawnSync("fixture-tool", []).status;',
            "process.stdout.write(`${stage}:npm=${npmStatus},npx=${npxStatus},tool=${toolStatus}\\n`);",
            'if (stage === "migrate") {',
            '  const nested = spawnSync("bun", ["nx", "_migrate"], { cwd: process.cwd(), encoding: "utf8" });',
            "  if (nested.status !== 0) process.exit(nested.status ?? 1);",
            "  process.stdout.write(nested.stdout);",
            "}",
            "",
          ].join("\n")
        );

        await writeFile(
          observerPath,
          [
            'import { appendFileSync } from "node:fs";',
            'import { execFileSync } from "node:child_process";',
            'const npmPath = execFileSync("/bin/sh", ["-c", "command -v npm"], { encoding: "utf8" }).trim();',
            'const npxPath = execFileSync("/bin/sh", ["-c", "command -v npx"], { encoding: "utf8" }).trim();',
            `appendFileSync(${JSON.stringify(observerLog)}, \`\${npmPath}|\${npxPath}\\n\`);`,
            "",
          ].join("\n")
        );

        const baseInheritedPath = `${guardDir}${path.delimiter}${process.env.PATH ?? ""}`;
        const runInheritedPath = `${fixtureBinDir}${path.delimiter}${baseInheritedPath}`;
        const existingNodeOptions = `--import=${pathToFileURL(observerPath).href}`;

        // 1. Unguarded control: bunx puts hoisted project node_modules/.bin ahead of guardDir.
        const unguarded = spawnSync("bunx", ["nx", "migrate"], {
          cwd: projectDir,
          encoding: "utf8",
          env: {
            ...process.env,
            NODE_OPTIONS: undefined,
            PATH: baseInheritedPath,
          },
        });
        expect(unguarded.status, unguarded.stderr).toBe(0);
        expect(unguarded.stdout.trim().split("\n")).toEqual([
          "migrate:npm=0,npx=0,tool=null",
          "_migrate:npm=0,npx=0,tool=null",
        ]);
        expect((await readFile(decoyLog, "utf8")).trim().split("\n")).toEqual([
          "decoy:npm",
          "decoy:npx",
          "decoy:npm",
          "decoy:npx",
        ]);
        await expect(lstat(guardLog)).rejects.toMatchObject({ code: "ENOENT" });

        await rm(decoyLog);

        // 2. Guarded bunx launch + nested `bun nx` re-exec preserving fixtureBinDir and NODE_OPTIONS.
        const guardEnv = await preparePrepublicationMigrationGuardEnvironment({
          guardDir,
          inheritedNodeOptions: existingNodeOptions,
          inheritedPath: runInheritedPath,
          publishedRegistryVersion: undefined,
          runtimeDir,
        });
        const guardedPathEntries = (guardEnv.PATH ?? "").split(path.delimiter);
        expect(guardedPathEntries[0]).toBe(guardDir);
        expect(guardedPathEntries).toContain(fixtureBinDir);
        expect(guardEnv.NODE_OPTIONS).toContain("%20");
        expect(guardEnv.NODE_OPTIONS).toContain(existingNodeOptions);

        const guardedBunx = spawnSync("bunx", ["nx", "migrate"], {
          cwd: projectDir,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: runInheritedPath,
            ...guardEnv,
          },
        });
        expect(guardedBunx.status, guardedBunx.stderr).toBe(0);
        expect(guardedBunx.stdout.trim().split("\n")).toEqual([
          "migrate:npm=127,npx=127,tool=0",
          "_migrate:npm=127,npx=127,tool=0",
        ]);
        await expect(lstat(decoyLog)).rejects.toMatchObject({ code: "ENOENT" });
        expect((await readFile(guardLog, "utf8")).trim().split("\n")).toEqual([
          "npm:unexpected",
          "npx:unexpected",
          "npm:unexpected",
          "npx:unexpected",
        ]);
        const expectedObserverLine = `${path.join(guardDir, "npm")}|${path.join(guardDir, "npx")}`;
        expect((await readFile(observerLog, "utf8")).trim().split("\n")).toEqual([
          expectedObserverLine,
          expectedObserverLine,
        ]);

        // 3. Guarded direct absolute nx launch (current-foundation boundary) + nested `bun nx`.
        await rm(guardLog);
        const guardedDirect = spawnSync(path.join(projectBinDir, "nx"), ["migrate"], {
          cwd: projectDir,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: runInheritedPath,
            ...guardEnv,
          },
        });
        expect(guardedDirect.status, guardedDirect.stderr).toBe(0);
        expect(guardedDirect.stdout.trim().split("\n")).toEqual([
          "migrate:npm=127,npx=127,tool=0",
          "_migrate:npm=127,npx=127,tool=0",
        ]);
        await expect(lstat(decoyLog)).rejects.toMatchObject({ code: "ENOENT" });
        expect((await readFile(guardLog, "utf8")).trim().split("\n")).toEqual([
          "npm:unexpected",
          "npx:unexpected",
          "npm:unexpected",
          "npx:unexpected",
        ]);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
    30_000
  );

  it("no-ops byte-for-byte in unguarded or published runs and rejects a relative guard directory", async () => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), "habitat-guard-noop-")));
    try {
      const runtimeDir = path.join(root, "runtime");
      const guardDir = path.join(root, "guard");
      await mkdir(guardDir, { recursive: true });

      expect(
        await preparePrepublicationMigrationGuardEnvironment({
          guardDir: undefined,
          inheritedNodeOptions: "--max-old-space-size=4096",
          inheritedPath: process.env.PATH ?? "",
          publishedRegistryVersion: undefined,
          runtimeDir,
        })
      ).toEqual({});

      expect(
        await preparePrepublicationMigrationGuardEnvironment({
          guardDir: "   ",
          inheritedNodeOptions: "--max-old-space-size=4096",
          inheritedPath: process.env.PATH ?? "",
          publishedRegistryVersion: undefined,
          runtimeDir,
        })
      ).toEqual({});

      expect(
        await preparePrepublicationMigrationGuardEnvironment({
          guardDir,
          inheritedNodeOptions: "--max-old-space-size=4096",
          inheritedPath: process.env.PATH ?? "",
          publishedRegistryVersion: "0.9.0",
          runtimeDir,
        })
      ).toEqual({});

      await expect(
        preparePrepublicationMigrationGuardEnvironment({
          guardDir: ".",
          inheritedNodeOptions: undefined,
          inheritedPath: process.env.PATH ?? "",
          publishedRegistryVersion: undefined,
          runtimeDir,
        })
      ).rejects.toThrow("must be an absolute directory path");

      await expect(lstat(runtimeDir)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

async function writeExecutable(filePath: string, content: string): Promise<void> {
  await writeFile(filePath, content, "utf8");
  await chmod(filePath, 0o755);
}
