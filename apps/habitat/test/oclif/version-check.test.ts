import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkInstalledVersion,
  formatVersionCheckReport,
  isNewerStableRelease,
  queryLatestVersionWithBun,
} from "../../src/lib/version-check";

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("Habitat explicit version check", () => {
  it("compares strict stable versions and ignores build metadata for precedence", () => {
    expect(isNewerStableRelease("0.8.1", "0.8.2")).toBe(true);
    expect(isNewerStableRelease("0.8.1", "0.9.0")).toBe(true);
    expect(isNewerStableRelease("0.8.1", "1.0.0")).toBe(true);
    expect(isNewerStableRelease("0.8.2-rc.1", "0.8.2")).toBe(true);

    expect(isNewerStableRelease("0.8.1", "0.8.1")).toBe(false);
    expect(isNewerStableRelease("0.8.1", "0.8.0")).toBe(false);
    expect(isNewerStableRelease("0.8.1", "0.8.1+build.1")).toBe(false);
    expect(isNewerStableRelease("0.8.1+build.1", "0.8.1")).toBe(false);
    expect(isNewerStableRelease("0.8.1", "0.9.0-rc.1")).toBe(false);
    expect(isNewerStableRelease("0.8.1", "not-semver")).toBe(false);
  });

  it("produces deterministic available, current, prerelease-ignored, and offline reports", async () => {
    const available = await checkInstalledVersion({
      appRoot: "/unused",
      installedVersion: "0.8.1",
      packageName: "@habitat-ai/cli",
      queryLatest: async () => ({ ok: true, version: "0.9.0" }),
    });
    expect(available).toEqual({
      status: "available",
      packageName: "@habitat-ai/cli",
      installed: "0.8.1",
      latest: "0.9.0",
      updateCommand: "bun add --global @habitat-ai/cli@latest",
    });
    const availableText = formatVersionCheckReport(available);
    expect(availableText).toContain("Installed: @habitat-ai/cli@0.8.1");
    expect(availableText).toContain("Latest stable: @habitat-ai/cli@0.9.0");
    expect(availableText).toContain("bun add --global @habitat-ai/cli@latest");
    expect(availableText).not.toMatch(/\b(npm|pnpm|yarn)\b/u);

    const current = await checkInstalledVersion({
      appRoot: "/unused",
      installedVersion: "0.8.1+build.4",
      packageName: "@habitat-ai/cli",
      queryLatest: async () => ({ ok: true, version: "0.8.1" }),
    });
    expect(current).toEqual({
      status: "current",
      packageName: "@habitat-ai/cli",
      installed: "0.8.1+build.4",
      latest: "0.8.1",
    });
    expect(formatVersionCheckReport(current)).toContain("Habitat CLI is up to date.");
    expect(formatVersionCheckReport(current)).not.toContain("bun add --global");

    const prerelease = await checkInstalledVersion({
      appRoot: "/unused",
      installedVersion: "0.8.1",
      packageName: "@habitat-ai/cli",
      queryLatest: async () => ({ ok: true, version: "0.9.0-rc.1" }),
    });
    expect(prerelease).toEqual({
      status: "prerelease",
      packageName: "@habitat-ai/cli",
      installed: "0.8.1",
      latest: null,
      latestTag: "0.9.0-rc.1",
    });
    expect(formatVersionCheckReport(prerelease)).toContain(
      "Latest tag: @habitat-ai/cli@0.9.0-rc.1 (prerelease; stable update offer skipped)"
    );
    expect(formatVersionCheckReport(prerelease)).not.toContain("bun add --global");

    const offline = await checkInstalledVersion({
      appRoot: "/unused",
      installedVersion: "0.8.1",
      packageName: "@habitat-ai/cli",
      queryLatest: async () => ({ ok: false, reason: "ConnectionRefused" }),
    });
    expect(offline).toEqual({
      status: "offline",
      packageName: "@habitat-ai/cli",
      installed: "0.8.1",
      latest: null,
      reason: "ConnectionRefused",
    });
    expect(formatVersionCheckReport(offline)).toContain("unavailable");
  });

  it("queries latest via Bun from appRoot, honors latest over higher next, and handles HTTP 503", async () => {
    const root = await mkdtemp(join(tmpdir(), "habitat-version-check-"));
    tempRoots.push(root);
    const appRoot = join(root, "installed-cli");
    const home = join(root, "home");
    await mkdir(appRoot, { recursive: true });
    await mkdir(home, { recursive: true });
    await writeFile(
      join(appRoot, "package.json"),
      JSON.stringify({ name: "@habitat-ai/cli", version: "0.8.1" })
    );

    let mode: "ok" | "503" = "ok";
    const server = createServer((_req, res) => {
      if (mode === "503") {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "Service Unavailable" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          name: "@habitat-ai/cli",
          "dist-tags": { latest: "0.9.0", next: "2.0.0-next.1" },
          versions: {
            "0.8.1": { name: "@habitat-ai/cli", version: "0.8.1" },
            "0.9.0": { name: "@habitat-ai/cli", version: "0.9.0" },
            "2.0.0-next.1": { name: "@habitat-ai/cli", version: "2.0.0-next.1" },
          },
        })
      );
    });
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(0, "127.0.0.1", () => resolveListen());
    });

    try {
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("Version fixture server did not bind a TCP port.");
      }
      const env = {
        PATH: process.env.PATH,
        HOME: home,
        BUN_CONFIG_REGISTRY: `http://127.0.0.1:${address.port}/`,
      };

      const online = await queryLatestVersionWithBun({
        appRoot,
        env,
        packageName: "@habitat-ai/cli",
      });
      expect(online).toEqual({ ok: true, version: "0.9.0" });

      mode = "503";
      const unavailable = await queryLatestVersionWithBun({
        appRoot,
        env,
        packageName: "@habitat-ai/cli",
      });
      expect(unavailable.ok).toBe(false);
    } finally {
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        server.closeAllConnections();
      });
    }
  }, 30_000);
});
