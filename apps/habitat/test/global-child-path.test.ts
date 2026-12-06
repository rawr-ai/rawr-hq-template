import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { globalChildPath } from "./support/global-child-path.js";

const join = (...entries: string[]) => entries.join(path.delimiter);

it("puts the global bin first and keeps the caller's PATH without package bins", () => {
  const callerPath = join("/guard", "", "/repo/node_modules/.bin/", "/toolchain", "/usr/bin");
  expect(globalChildPath("/global bin", callerPath).split(path.delimiter)).toEqual([
    "/global bin",
    "/guard",
    "/toolchain",
    "/usr/bin",
  ]);
  expect(globalChildPath("/global bin", undefined)).toBe("/global bin");
});

it.skipIf(process.platform === "win32")(
  "resolves npm only to the caller's guard, never past it",
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), "habitat child path "));
    try {
      const [globalBin, guard, toolchain, empty] = ["global", "guard", "toolchain", "empty"].map(
        (name) => path.join(root, name)
      );
      for (const directory of [guard, toolchain]) {
        await mkdir(directory);
        await writeFile(path.join(directory, "npm"), "#!/bin/sh\nexit 97\n");
        await chmod(path.join(directory, "npm"), 0o755);
      }
      await mkdir(empty);
      // `command -v` only locates; no npm is ever executed.
      const locate = (PATH: string) =>
        spawnSync("/bin/sh", ["-c", "command -v npm"], { encoding: "utf8", env: { PATH } });
      expect(locate(globalChildPath(globalBin, join(guard, toolchain))).stdout).toBe(
        `${path.join(guard, "npm")}\n`
      );
      expect(locate(globalChildPath(globalBin, empty)).status).not.toBe(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
);
