import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { delimiter, dirname, join } from "node:path";
import { expect } from "vitest";
import { runAgentPluginCommand } from "./agent-plugin-telemetry-matrix.js";

/** Exercise the packed CLI in a directory without a content or release checkout. */
export async function verifyInstalledLocalList(input: {
  cliRoot: string;
  bun: string;
  root: string;
  signal: AbortSignal;
}) {
  await mkdir(input.root, { recursive: true });
  const root = await realpath(input.root);
  const home = join(root, "provider");
  const bin = join(root, "bin");
  const project = join(root, "caller");
  const callerConfig = join(project, ".claude");
  await mkdir(callerConfig, { recursive: true });
  await writeFile(join(project, "package.json"), JSON.stringify({ name: "caller", private: true }));
  await mkdir(home);
  await mkdir(bin);
  // Only the native executable is substituted. The real resource owns child cleanup.
  await writeFile(
    join(bin, "claude"),
    `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const home = join(process.env.HOME, "provider");
if (process.cwd() !== home || process.env.CLAUDE_CONFIG_DIR !== home) process.exit(3);
if (process.argv.slice(2).join(" ") !== "plugin list --json") process.exit(2);
const mode = readFileSync(join(home, "mode"), "utf8");
if (mode === "stall") {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {stdio: "inherit"});
  writeFileSync(join(home, "pids"), JSON.stringify([process.pid, child.pid]));
  setTimeout(() => {}, 20000);
} else {
  const rows = Array.from({ length: mode === "large" ? 4096 : 1 }, (_, i) => ({
    id: String(i).padStart(240, "p") + "@fixture", enabled: false, scope: "user",
    version: mode === "partial" ? "local" : "1.0.0"
  }));
  if (mode === "partial") rows.push({id: "malformed"});
  if (mode === "one") rows.push({id: "calendar@synced", scope: "synced", enabled: true});
  console.log(JSON.stringify(rows));
}
`,
    { mode: 0o700 }
  );
  const run = async (mode: "one" | "partial" | "large" | "stall", json: boolean) => {
    await writeFile(join(home, "mode"), mode);
    const start = performance.now();
    const command = await runAgentPluginCommand({
      // Keep the Node success control. Exercise the shipped Bun launcher for failure and limits.
      executable: mode === "one" ? process.execPath : input.bun,
      cliRoot: input.cliRoot,
      cwd: project,
      env: {
        HOME: root,
        CLAUDE_CONFIG_DIR: callerConfig,
        PATH: [bin, dirname(process.execPath)].join(delimiter),
        NO_COLOR: "1",
        NODE_ENV: "production",
      },
      signal: input.signal,
      args: ["agent", "plugins", "list", "--target", `claude=${home}`, ...(json ? ["--json"] : [])],
      timeoutMs: 15_000,
    });
    const elapsed = performance.now() - start;
    expect(command.code, command.stderr).toBe(mode === "one" ? 0 : 1);
    expect(command.stderr).toBe("");
    expect(command.stdout).not.toContain(home);
    expect(Buffer.byteLength(command.stdout)).toBeLessThanOrEqual(1_048_576);
    return { ...command, elapsed };
  };
  const complete = await run("one", true);
  expect(JSON.parse(complete.stdout)).toMatchObject({
    operation: "providers.listLocal",
    result: {
      schemaVersion: 1,
      provider: "claude",
      scope: "local",
      remote: "not-checked",
      coverage: "complete",
      marketplaces: ["fixture"],
      registrations: [
        { name: "calendar", marketplace: null, origin: "claude-account", scope: "synced" },
        { enabled: false, scope: "user", version: "1.0.0" },
      ],
      issues: [],
    },
  });
  expect(JSON.parse((await run("partial", true)).stdout).result).toMatchObject({
    coverage: "partial",
    registrations: [{ enabled: false, version: "local" }],
    issues: [{ code: "ProtocolFailed" }],
  });
  const large = JSON.parse((await run("large", true)).stdout).result;
  expect(large.coverage).toBe("partial");
  expect(large.issues).toEqual([{ code: "LimitExceeded", name: null, marketplace: null }]);
  expect(large.registrations.length).toBeGreaterThan(0);
  expect(large.registrations.length).toBeLessThan(4096);
  const human = await run("large", false);
  expect(human.stdout).toMatch(/^claude · local partial · remote not checked\n/);
  expect(human.stdout).toContain("@fixture  disabled  scope user");
  expect(human.stdout).toMatch(/note: LimitExceeded\n$/);
  const stalled = await run("stall", true);
  const pids = JSON.parse(await readFile(join(home, "pids"), "utf8"));
  expect(pids).toEqual([expect.any(Number), expect.any(Number)]);
  for (const pid of pids) {
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  }
  expect(JSON.parse(stalled.stdout).result).toMatchObject({
    coverage: "unavailable",
    issues: [{ code: "CommandTimedOut" }],
  });
  console.info(
    `Installed Bun local list finished in ${Math.round(stalled.elapsed)} ms with both native processes gone.`
  );
  expect(stalled.elapsed).toBeLessThan(10_000);
}
