import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import { confirmWorkspaceCheck } from "../../src/nx/check-run";

const source = JSON.stringify(fileURLToPath(new URL("../../src/nx/check-run.ts", import.meta.url)));

async function fixture(mode: string, ...args: string[]) {
  const cwd = await mkdtemp(path.join(tmpdir(), "check-fixture-"));
  try {
    await mkdir(path.join(cwd, "node_modules/.bin"), { recursive: true });
    await writeFile(
      path.join(cwd, "caller.ts"),
      `
      import { runWorkspaceCheck } from ${source};
      process.exitCode = await runWorkspaceCheck();
    `
    );
    await writeFile(
      path.join(cwd, "node_modules/.bin/nx"),
      `#!/usr/bin/env bun
      import { confirmWorkspaceCheck } from ${source};
      import { appendFileSync } from "node:fs";
      const directory = process.env.HABITAT_WORKSPACE_CHECK_DIR;
      appendFileSync("calls", JSON.stringify({directory, args: process.argv.slice(2)}) + "\\n");
      if (process.env.MODE === "interrupt") {
        process.on("SIGTERM", () => process.exit(0));
        setTimeout(() => process.exit(8), 2000);
        process.kill(process.ppid, "SIGTERM");
      } else if (process.env.MODE !== "missing") {
        await confirmWorkspaceCheck(process.env.MODE === "empty" ? 0 : 1);
        if (process.env.MODE === "failure") process.exitCode = 7;
      }
    `,
      { mode: 0o755 }
    );
    const child = spawn("bun", ["caller.ts", ...args], {
      cwd,
      env: { ...process.env, MODE: mode, HABITAT_WORKSPACE_CHECK_DIR: cwd },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const call = JSON.parse((await readFile(path.join(cwd, "calls"), "utf8")).trim());
    expect(call.args).toEqual(
      args[0] === "--ci"
        ? ["run-many", "-t", "build,check,test", ...args.slice(1)]
        : ["run-many", "-t", "check", ...args]
    );
    if (call.directory) {
      expect(call.directory).not.toBe(cwd);
      expect(existsSync(call.directory)).toBe(false);
    }
    expect(existsSync(path.join(cwd, "success"))).toBe(false);
    return { code, stdout, stderr, directory: call.directory };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

it("requires fresh confirmation for each invocation", async () => {
  expect((await fixture("success", "--parallel=2")).code).toBe(0);
  expect((await fixture("success", "--ci", "--parallel=2")).code).toBe(0);
  const missing = await fixture("missing", "--graph=false");
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("scripts/habitat/project.json");
});

it("reports the reviewed count even when Nx hides successful task logs", async () => {
  const one = await fixture("success", "--output-style=summary");
  expect(one.stdout).toBe("Habitat verified the check graph for 1 reviewed owner.\n");
  const empty = await fixture("empty");
  expect(empty.stdout).toBe("Habitat verified the check graph for 0 reviewed owners.\n");
});

it("preserves Nx failure without reporting success after confirmation", async () => {
  expect(await fixture("failure")).toMatchObject({ code: 7, stdout: "" });
});

it("forwards cancellation and cleans up even if Nx then exits zero", async () => {
  expect((await fixture("interrupt")).code).toBe(143);
});

it.each(["--graph=stdout", "--help"])(
  "passes through %s without requesting verification",
  async (flag) => {
    expect(await fixture("success", flag)).toMatchObject({ code: 0, directory: undefined });
  }
);

it("allows focused execution without the caller", async () => {
  await confirmWorkspaceCheck(0);
});
