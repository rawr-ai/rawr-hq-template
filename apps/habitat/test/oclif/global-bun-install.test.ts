import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runServer } from "verdaccio";
import { afterAll, describe, expect, it } from "vitest";

type CommandResult = Readonly<{
  exitCode: number;
  stderr: string;
  stdout: string;
}>;

const workspaceRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const publishedRegistryVersion = process.env.HABITAT_ACCEPTANCE_REGISTRY_VERSION?.trim();

let fixtureRoot = "";
let candidateRegistry: Server | undefined;

afterAll(async () => {
  if (candidateRegistry !== undefined && candidateRegistry.listening) {
    await new Promise<void>((resolveClose) => {
      candidateRegistry?.close(() => resolveClose());
      candidateRegistry?.closeAllConnections();
    });
    candidateRegistry = undefined;
  }
  if (fixtureRoot !== "") {
    await rm(fixtureRoot, { recursive: true, force: true });
    fixtureRoot = "";
  }
}, 60_000);

describe("global Bun CLI installation and explicit version check", () => {
  it.skipIf(process.platform === "win32")(
    "installs packed @habitat-ai/cli globally via Bun on a fresh login-like PATH and checks versions explicitly",
    async () => {
      const cliManifest = JSON.parse(
        await readFile(path.join(workspaceRoot, "apps/habitat/package.json"), "utf8")
      ) as { readonly version: string };
      const sdkManifest = JSON.parse(
        await readFile(path.join(workspaceRoot, "packages/core/sdk/package.json"), "utf8")
      ) as { readonly version: string };
      expect(cliManifest.version).toBe(sdkManifest.version);
      const version = publishedRegistryVersion ?? cliManifest.version;

      fixtureRoot = await realpath(await mkdtemp(path.join(tmpdir(), "habitat-global-bun-")));
      const packagesDir = path.join(fixtureRoot, "packages");
      const bunInstall = path.join(fixtureRoot, "bun-home");
      const home = path.join(fixtureRoot, "home");
      const xdgConfig = path.join(fixtureRoot, "xdg-config");
      const xdgCache = path.join(fixtureRoot, "xdg-cache");
      const xdgData = path.join(fixtureRoot, "xdg-data");
      const tmp = path.join(fixtureRoot, "tmp");
      const emptyCwd = path.join(fixtureRoot, "empty-cwd");
      const resolveWorkspace = path.join(fixtureRoot, "resolve-workspace");

      await Promise.all(
        [
          packagesDir,
          bunInstall,
          home,
          xdgConfig,
          xdgCache,
          xdgData,
          tmp,
          emptyCwd,
          resolveWorkspace,
        ].map((dir) => mkdir(dir, { recursive: true }))
      );
      await writeFile(
        path.join(resolveWorkspace, "package.json"),
        `${JSON.stringify({ name: "global-bun-resolve-fixture", private: true }, null, 2)}\n`
      );

      const bunExecutable = execFileSync("sh", ["-c", "command -v bun"], {
        encoding: "utf8",
        env: process.env,
      }).trim();
      const bunBinDir = path.dirname(bunExecutable);
      const globalBinDir = path.join(bunInstall, "bin");
      const loginPath = [globalBinDir, bunBinDir, "/usr/bin", "/bin"].join(path.delimiter);

      const baseEnv: Record<string, string> = {
        BUN_INSTALL: bunInstall,
        BUN_INSTALL_CACHE_DIR: path.join(xdgCache, "bun"),
        HOME: home,
        NO_COLOR: "1",
        PATH: loginPath,
        TERM: "xterm-256color",
        TMPDIR: tmp,
        XDG_CACHE_HOME: xdgCache,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: xdgData,
      };

      let candidateRegistryUrl: string | undefined;
      if (publishedRegistryVersion === undefined) {
        candidateRegistryUrl = await startCandidateRegistry(fixtureRoot);
        for (const packageDir of [
          path.join(workspaceRoot, "packages/core/sdk"),
          path.join(workspaceRoot, "apps/habitat"),
        ]) {
          const packed = await runCommand(
            bunExecutable,
            ["pm", "pack", "--ignore-scripts", "--destination", packagesDir, "--quiet"],
            { cwd: packageDir, env: baseEnv, timeoutMs: 60_000 }
          );
          expect(packed, packed.stderr || packed.stdout).toMatchObject({ exitCode: 0 });
          const tarballPath = packed.stdout.trim().split("\n").at(-1)?.trim();
          expect(tarballPath).toBeTruthy();
          const published = await runCommand(
            bunExecutable,
            ["publish", "--access", "public", "--tag", "latest", tarballPath!],
            {
              cwd: packageDir,
              env: {
                ...baseEnv,
                BUN_CONFIG_REGISTRY: `${candidateRegistryUrl}/`,
                BUN_CONFIG_TOKEN: "habitat-acceptance",
              },
              timeoutMs: 60_000,
            }
          );
          expect(published, published.stderr || published.stdout).toMatchObject({ exitCode: 0 });
        }
      }

      const bunfigPath = path.join(home, ".bunfig.toml");
      const bunfigLines = ["[install]", 'registry = "https://registry.npmjs.org/"', ""];
      if (candidateRegistryUrl !== undefined) {
        bunfigLines.push(
          "[install.scopes]",
          `"@habitat-ai" = { url = "${candidateRegistryUrl}/" }`,
          ""
        );
      }
      await writeFile(bunfigPath, bunfigLines.join("\n"));

      const installSpecifier =
        candidateRegistryUrl !== undefined
          ? "@habitat-ai/cli@latest"
          : `@habitat-ai/cli@${version}`;
      const installed = await runCommand(
        bunExecutable,
        ["add", "--global", `--config=${bunfigPath}`, installSpecifier],
        { cwd: emptyCwd, env: baseEnv, timeoutMs: 120_000 }
      );
      expect(installed, installed.stderr || installed.stdout).toMatchObject({ exitCode: 0 });

      const globalHabitatBin = path.join(globalBinDir, "habitat");
      const resolvedBinTarget = await realpath(globalHabitatBin);
      const resolvedGlobalRoot = await realpath(
        path.join(bunInstall, "install", "global", "node_modules", "@habitat-ai", "cli")
      );
      expect(resolvedBinTarget).toBe(path.join(resolvedGlobalRoot, "bin", "run.js"));
      expect(resolvedGlobalRoot.startsWith(workspaceRoot)).toBe(false);

      const globalCliRequire = createRequire(path.join(resolvedGlobalRoot, "package.json"));
      const resolvedSdkRoot = await realpath(
        path.dirname(globalCliRequire.resolve("@habitat-ai/sdk/package.json"))
      );
      expect(
        resolvedSdkRoot.startsWith(await realpath(path.join(bunInstall, "install", "global")))
      ).toBe(true);
      const installedSdkManifest = JSON.parse(
        await readFile(path.join(resolvedSdkRoot, "package.json"), "utf8")
      ) as { readonly version?: string };
      expect(installedSdkManifest.version).toBe(version);

      // Fresh login-like PATH resolves `habitat` directly to the isolated Bun global bin.
      const resolvedPathCheck = await runCommand("/bin/sh", ["-c", "command -v habitat"], {
        cwd: emptyCwd,
        env: baseEnv,
      });
      expect(resolvedPathCheck).toMatchObject({
        exitCode: 0,
        stdout: `${globalHabitatBin}\n`,
        stderr: "",
      });

      // Isolated public version fixture for explicit `habitat version check`.
      let fixtureMode: "available" | "current" | "prerelease" | "503" = "available";
      let fixtureHits = 0;
      const fixtureServer = createServer((_req, res) => {
        fixtureHits += 1;
        if (fixtureMode === "503") {
          res.writeHead(503, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "Service Unavailable" }));
          return;
        }
        const latest =
          fixtureMode === "available"
            ? "9.9.9"
            : fixtureMode === "prerelease"
              ? "9.9.9-rc.1"
              : version;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            name: "@habitat-ai/cli",
            "dist-tags": { latest, next: "10.0.0-next.1" },
            versions: {
              [version]: { name: "@habitat-ai/cli", version },
              [latest]: { name: "@habitat-ai/cli", version: latest },
              "10.0.0-next.1": { name: "@habitat-ai/cli", version: "10.0.0-next.1" },
            },
          })
        );
      });
      await new Promise<void>((resolveListen, rejectListen) => {
        fixtureServer.once("error", rejectListen);
        fixtureServer.listen(0, "127.0.0.1", () => resolveListen());
      });

      let fixtureRegistryUrl = "";
      try {
        const address = fixtureServer.address();
        if (address === null || typeof address === "string") {
          throw new Error("Version fixture server did not bind a TCP port.");
        }
        fixtureRegistryUrl = `http://127.0.0.1:${address.port}/`;
        const checkEnv: Record<string, string> = {
          ...baseEnv,
          BUN_CONFIG_REGISTRY: fixtureRegistryUrl,
        };

        // Normal commands stay strictly offline and never contact the registry.
        const versionOutput = await runCommand("habitat", ["--version"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(versionOutput, versionOutput.stderr || versionOutput.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(versionOutput.stdout).toContain(`@habitat-ai/cli/${version}`);

        const helpOutput = await runCommand("habitat", ["--help"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(helpOutput, helpOutput.stderr || helpOutput.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(helpOutput.stdout).toContain("USAGE");

        const resolvedOutput = await runCommand("habitat", ["resolve"], {
          cwd: resolveWorkspace,
          env: checkEnv,
        });
        expect(resolvedOutput, resolvedOutput.stderr || resolvedOutput.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(JSON.parse(resolvedOutput.stdout)).toMatchObject({ _tag: "Resolved" });
        expect(fixtureHits).toBe(0);

        // Explicit `habitat version check` from emptyCwd (no package.json!) reports newer stable release.
        fixtureMode = "available";
        const available = await runCommand("habitat", ["version", "check"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(available, available.stderr || available.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(available.stdout).toContain(`Installed: @habitat-ai/cli@${version}`);
        expect(available.stdout).toContain("Latest stable: @habitat-ai/cli@9.9.9");
        expect(available.stdout).toContain("bun add --global @habitat-ai/cli@latest");
        expect(available.stdout).not.toMatch(/\b(npm|pnpm|yarn)\b/u);

        const availableJson = await runCommand("habitat", ["version", "check", "--json"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(availableJson, availableJson.stderr || availableJson.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(JSON.parse(availableJson.stdout)).toEqual({
          status: "available",
          packageName: "@habitat-ai/cli",
          installed: version,
          latest: "9.9.9",
          updateCommand: "bun add --global @habitat-ai/cli@latest",
        });

        // Checking never mutates or reinstalls the global package.
        const installedManifest = JSON.parse(
          await readFile(path.join(resolvedGlobalRoot, "package.json"), "utf8")
        ) as { readonly version?: string };
        expect(installedManifest.version).toBe(version);

        // Current version reports up to date without an update command.
        fixtureMode = "current";
        const current = await runCommand("habitat", ["version", "check"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(current, current.stderr || current.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(current.stdout).toContain("Habitat CLI is up to date.");
        expect(current.stdout).not.toContain("bun add --global");

        // Prerelease tagged `latest` reports that fact without offering a stable update.
        fixtureMode = "prerelease";
        const prerelease = await runCommand("habitat", ["version", "check"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(prerelease, prerelease.stderr || prerelease.stdout).toMatchObject({
          exitCode: 0,
          stderr: "",
        });
        expect(prerelease.stdout).toContain(
          "Latest tag: @habitat-ai/cli@9.9.9-rc.1 (prerelease; stable update offer skipped)"
        );
        expect(prerelease.stdout).not.toContain("bun add --global");

        // HTTP 503 reports deterministic offline status and exits 1.
        fixtureMode = "503";
        const serviceUnavailable = await runCommand("habitat", ["version", "check"], {
          cwd: emptyCwd,
          env: checkEnv,
        });
        expect(serviceUnavailable).toMatchObject({ exitCode: 1, stderr: "" });
        expect(serviceUnavailable.stdout).toContain(`Installed: @habitat-ai/cli@${version}`);
        expect(serviceUnavailable.stdout).toContain("unavailable");
      } finally {
        await new Promise<void>((resolveClose) => {
          fixtureServer.close(() => resolveClose());
          fixtureServer.closeAllConnections();
        });
      }

      // After closing the fixture server (truly offline), `habitat version check` reports offline cleanly.
      const offline = await runCommand("habitat", ["version", "check", "--json"], {
        cwd: emptyCwd,
        env: { ...baseEnv, BUN_CONFIG_REGISTRY: fixtureRegistryUrl },
      });
      expect(offline).toMatchObject({ exitCode: 1, stderr: "" });
      expect(JSON.parse(offline.stdout)).toMatchObject({
        status: "offline",
        packageName: "@habitat-ai/cli",
        installed: version,
        latest: null,
      });
    },
    180_000
  );
});

async function startCandidateRegistry(root: string): Promise<string> {
  const registry = (await runServer(
    {
      configPath: path.join(root, "registry.config.yml"),
      storage: path.join(root, "registry"),
      uplinks: {},
      packages: {
        "@habitat-ai/*": {
          access: "$all",
          publish: "$all",
          unpublish: "$all",
        },
      },
      log: { format: "pretty", level: "warn", type: "stdout" },
      publish: { allow_offline: true },
    },
    { listenArg: "http://127.0.0.1:0" }
  )) as Server;
  candidateRegistry = registry;
  await new Promise<void>((resolveListen, rejectListen) => {
    registry.once("error", rejectListen);
    registry.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = registry.address();
  if (address === null || typeof address === "string") {
    throw new Error("Verdaccio did not bind a local TCP address.");
  }
  return `http://127.0.0.1:${address.port}`;
}

function runCommand(
  executable: string,
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: Record<string, string>;
    readonly timeoutMs?: number;
  }
): Promise<CommandResult> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: string[] = [];
    const stderr: string[] = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      rejectRun(new Error(`${executable} ${args.join(" ")} timed out.`));
    }, options.timeoutMs ?? 30_000);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => stdout.push(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectRun(error);
    });
    child.once("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun({ exitCode: exitCode ?? 1, stdout: stdout.join(""), stderr: stderr.join("") });
    });
  });
}
