import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

import { runAgentPluginCommand } from "../support/agent-plugin-telemetry-matrix";

const cliRoot = fileURLToPath(new URL("../..", import.meta.url));
const refName = "refs/heads/main";
const sourceId = "guide";
const sourcePath = "docs/guide.md";
const destinationPath = "plugins/sample/guide.md";
const skillPath = "plugins/sample/skills/existing/SKILL.md";
const declarationPath = "vendor/sources/guide.json";
const lockPath = "vendor/locks/guide.json";
const provenancePath = "vendor/provenance/guide.json";
const releaseInputPath = ".habitat/release-input.json";
const recordPaths = [declarationPath, provenancePath, lockPath, releaseInputPath];

it.skipIf(process.platform === "win32")(
  "authors the exact reviewed file and refreshes only after the pin advances",
  async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "habitat vendor file-")));
    const upstream = join(root, "upstream");
    const workspace = join(root, "content");
    // Keep the declared locator independent of the encoded temporary path.
    const upstreamUrl = "https://example.invalid/guide.git";
    const workspaceUrl = pathToFileURL(workspace).href;
    const env = {
      PATH: process.env.PATH,
      SYSTEMROOT: process.env.SYSTEMROOT,
      PATHEXT: process.env.PATHEXT,
      HOME: root,
      TMPDIR: root,
      USERPROFILE: root,
      XDG_CONFIG_HOME: root,
      XDG_DATA_HOME: root,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(upstream).href}.insteadOf`,
      GIT_CONFIG_VALUE_0: upstreamUrl,
      GIT_AUTHOR_NAME: "Fixture",
      GIT_AUTHOR_EMAIL: "fixture@example.invalid",
      GIT_COMMITTER_NAME: "Fixture",
      GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      NO_COLOR: "1",
      NODE_ENV: "production",
    };
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
    const command = (args: string[], stdin?: Uint8Array) =>
      runAgentPluginCommand({
        executable: "bun",
        cliRoot,
        cwd: workspace,
        env,
        args: ["agent", "plugins", ...args],
        stdin,
      });
    const write = async (cwd: string, path: string, bytes: string | Uint8Array) => {
      const target = join(cwd, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    };
    const commit = (cwd: string, message: string) => {
      git(cwd, "add", "--all");
      git(cwd, "commit", "--quiet", "-m", message);
    };
    const upstreamIdentity = (mode: "100644" | "100755") => {
      const sourceBlob = git(upstream, "rev-parse", `HEAD:${sourcePath}`);
      return {
        payloadDigest: digest(line([{ blob: sourceBlob, mode, path: sourcePath }])),
        refName,
        repositoryIdentity: upstreamUrl,
        sourceBlob,
        sourceCommit: git(upstream, "rev-parse", "HEAD"),
        sourceTree: git(upstream, "rev-parse", "HEAD^{tree}"),
      };
    };
    const update = async (exit: number) => {
      const result = await command([
        "vendors",
        "update",
        "--json",
        "--content-workspace",
        workspace,
        "--content-authority",
        "vendor-file-fixture",
        "--repository-identity",
        "git:vendor-file-fixture",
        "--remote-url",
        workspaceUrl,
        "--ref",
        refName,
        "--source-commit",
        git(workspace, "rev-parse", "HEAD"),
        "--source-tree",
        git(workspace, "rev-parse", "HEAD^{tree}"),
        "--release-input",
        releaseInputPath,
        "--source",
        sourceId,
      ]);
      expect(result.code, result.stderr || result.stdout).toBe(exit);
      return JSON.parse(result.stdout);
    };
    const bindReleaseInput = async () => {
      const binding = async (id: string, protocol: string) => ({
        id,
        protocol,
        contentDigest: digest(await readFile(join(workspace, id))),
      });
      const record = await command(
        ["check", "--mode", "release-input-record"],
        Buffer.from(
          JSON.stringify({
            schemaVersion: 1,
            contentAuthority: "vendor-file-fixture",
            members: [
              {
                kind: "agent-plugin",
                pluginId: "sample",
                vendor: [
                  await binding(declarationPath, "rawr-vendor-source@v1"),
                  await binding(provenancePath, "rawr-vendor-provenance@v1"),
                ],
                curation: [],
              },
            ],
            ownershipClaims: [],
            locks: [await binding(lockPath, "rawr-vendor-lock@v1")],
            qualityPolicies: [],
          })
        )
      );
      expect(record.code, record.stderr || record.stdout).toBe(0);
      await write(workspace, releaseInputPath, record.stdout);
    };
    const snapshot = (paths = [...recordPaths, destinationPath, skillPath]) =>
      Promise.all(
        paths.map(async (path) => {
          const file = join(workspace, path);
          return {
            bytes: await readFile(file),
            mtime: (await stat(file, { bigint: true })).mtimeNs,
          };
        })
      );
    try {
      for (const directory of [upstream, workspace]) {
        await mkdir(directory);
        git(directory, "init", "--quiet", "--initial-branch=main");
      }
      git(workspace, "remote", "add", "origin", workspaceUrl);
      const original = Buffer.from([0x67, 0xff, 0x0a]);
      await write(upstream, sourcePath, original);
      commit(upstream, "Reviewed guide");
      const initial = upstreamIdentity("100644");
      const declaration = {
        curationRevision: 1,
        destinationPath,
        file: { blob: initial.sourceBlob, commit: initial.sourceCommit },
        lockPath,
        policy: "tracked",
        provenancePath,
        refName,
        repositoryIdentity: upstreamUrl,
        schemaVersion: 1,
        sourceId,
        sourcePath,
        supportedBaseline: "fixture",
      };
      await write(workspace, declarationPath, line(declaration));
      await write(workspace, lockPath, line({ admitted: initial, schemaVersion: 1, sourceId }));
      await write(
        workspace,
        provenancePath,
        line({
          admitted: initial,
          curationRevision: 1,
          disposition: "pending-import",
          importedPayloadDigest: initial.payloadDigest,
          observedAt: "2026-01-01T00:00:00Z",
          observedLatest: initial,
          schemaVersion: 1,
          sourceId,
          supportedBaseline: "fixture",
        })
      );
      await write(workspace, skillPath, "Existing skill\n");
      await bindReleaseInput();
      commit(workspace, "Review the first-import records");

      await write(upstream, sourcePath, "Executable refresh\n");
      git(upstream, "add", sourcePath);
      git(upstream, "update-index", "--chmod=+x", sourcePath);
      await chmod(join(upstream, sourcePath), 0o755);
      git(upstream, "commit", "--quiet", "-m", "Move upstream beyond the reviewed pin");
      const latest = upstreamIdentity("100755");

      await write(workspace, destinationPath, original);
      const occupiedRecords = await snapshot(recordPaths);
      const occupied = await update(1);
      expect(occupied, JSON.stringify(occupied)).toMatchObject({
        result: { kind: "Rejected", issues: [{ code: "LocalDrift" }] },
      });
      expect(await snapshot(recordPaths)).toEqual(occupiedRecords);
      expect(await readFile(join(workspace, destinationPath))).toEqual(original);
      await rm(join(workspace, destinationPath));
      await symlink("absent.md", join(workspace, destinationPath));
      expect(await update(1)).toMatchObject({
        result: { kind: "Rejected", issues: [{ code: "LocalDrift" }] },
      });
      expect(await readlink(join(workspace, destinationPath))).toBe("absent.md");
      await rm(join(workspace, destinationPath));
      expect(await update(0)).toMatchObject({
        result: {
          kind: "AuthoredReviewableChanges",
          changedPaths: [
            releaseInputPath,
            declarationPath,
            destinationPath,
            lockPath,
            provenancePath,
          ].sort(),
        },
      });
      expect(await readFile(join(workspace, destinationPath))).toEqual(original);
      expect(JSON.parse(await readFile(join(workspace, provenancePath), "utf8"))).toMatchObject({
        admitted: initial,
        observedLatest: latest,
        disposition: "review-required",
      });
      const first = await snapshot();
      expect(await update(0)).toMatchObject({ result: { kind: "ReadOnlyConverged" } });
      expect(await snapshot()).toEqual(first);

      const reviewRefresh = async (blob: string) => {
        await write(
          workspace,
          declarationPath,
          line({
            ...declaration,
            curationRevision: 2,
            file: { blob, commit: latest.sourceCommit },
          })
        );
        await bindReleaseInput();
        commit(workspace, "Review the newer file pin");
      };
      await reviewRefresh(initial.sourceBlob);
      const mismatched = await snapshot();
      expect(await update(1)).toMatchObject({
        result: { kind: "Rejected", issues: [{ code: "PayloadMismatch" }] },
      });
      expect(await snapshot()).toEqual(mismatched);
      await reviewRefresh(latest.sourceBlob);
      await write(workspace, destinationPath, "Local edit\n");
      const driftedRecords = await snapshot(recordPaths);
      expect(await update(1)).toMatchObject({
        result: { kind: "Rejected", issues: [{ code: "LocalDrift" }] },
      });
      expect(await snapshot(recordPaths)).toEqual(driftedRecords);
      expect(await readFile(join(workspace, destinationPath), "utf8")).toBe("Local edit\n");
      await rm(join(workspace, destinationPath));
      expect(await update(1)).toMatchObject({
        result: { kind: "Rejected", issues: [{ code: "LocalDrift" }] },
      });
      expect(await snapshot(recordPaths)).toEqual(driftedRecords);
      await expect(stat(join(workspace, destinationPath))).rejects.toMatchObject({
        code: "ENOENT",
      });
      await write(workspace, destinationPath, original);
      expect(await update(0)).toMatchObject({ result: { kind: "AuthoredReviewableChanges" } });
      expect(await readFile(join(workspace, destinationPath), "utf8")).toBe("Executable refresh\n");
      expect((await stat(join(workspace, destinationPath))).mode & 0o111).toBe(0o111);
      expect(JSON.parse(await readFile(join(workspace, lockPath), "utf8"))).toMatchObject({
        admitted: latest,
      });
      expect(await readFile(join(workspace, skillPath), "utf8")).toBe("Existing skill\n");
      const refreshed = await snapshot();
      expect(await update(0)).toMatchObject({ result: { kind: "ReadOnlyConverged" } });
      expect(await snapshot()).toEqual(refreshed);
    } finally {
      await rm(root, { recursive: true });
    }
  },
  60_000
);

function line(value: unknown): string {
  return JSON.stringify(value) + "\n";
}

function digest(value: string | Uint8Array): string {
  return "sha256_" + createHash("sha256").update(value).digest("hex");
}
