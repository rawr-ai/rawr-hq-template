import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { globalChildPath } from "./support/global-child-path.js";

const roots: string[] = [];
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

async function bin(directory: string, name: string, script: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
}

function child(command: string, PATH: string): { status: number; stdout: string } {
  try {
    const stdout = execFileSync("/bin/sh", ["-c", command], { encoding: "utf8", env: { PATH } });
    return { status: 0, stdout };
  } catch (error) {
    const { status, stdout } = error as { status: number; stdout: string };
    return { status, stdout };
  }
}

describe.skipIf(process.platform === "win32")("isolated Bun global child PATH", () => {
  it("keeps the global bin first and the caller's npm guard ahead of real tools", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "habitat global child "));
    roots.push(root);
    const globalBin = path.join(root, "bun global", "bin");
    const guard = path.join(root, "ci guard");
    const workspaceBin = path.join(root, "workspace", "node_modules", ".bin");
    const toolchain = path.join(root, "toolchain", "bin");
    await bin(globalBin, "habitat", "echo fixture-habitat");
    await bin(toolchain, "habitat", "echo stale-habitat");
    for (const tool of ["npm", "npx"]) {
      await bin(guard, tool, "exit 97");
      await bin(workspaceBin, tool, "echo workspace-tool");
      await bin(toolchain, tool, "echo real-tool");
    }
    await bin(workspaceBin, "only-in-workspace", "echo workspace-only");

    const guarded = globalChildPath(
      globalBin,
      [guard, `${workspaceBin}${path.sep}`, toolchain, "/usr/bin", "/bin"].join(path.delimiter)
    );
    expect(guarded.split(path.delimiter)).toEqual([
      globalBin,
      guard,
      toolchain,
      "/usr/bin",
      "/bin",
    ]);
    expect(child("habitat", guarded)).toEqual({ status: 0, stdout: "fixture-habitat\n" });
    expect(child("only-in-workspace", guarded).status).toBe(127);
    for (const tool of ["npm", "npx"]) {
      expect(child(`command -v ${tool}`, guarded).stdout).toBe(`${path.join(guard, tool)}\n`);
      expect(child(tool, guarded)).toEqual({ status: 97, stdout: "" });
    }

    // With npm unavailable to the caller, the child has none either.
    const unavailable = globalChildPath(globalBin, ["/usr/bin", "/bin"].join(path.delimiter));
    for (const tool of ["npm", "npx"]) {
      expect(child(tool, unavailable).status).toBe(127);
    }
  });
});
