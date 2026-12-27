import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { withOpenAiMcpProxy } from "@habitat-ai/sdk/testing/mcp";
import { expect, test, vi } from "vitest";

const fixture = fileURLToPath(new URL("./fixtures/proxy-child.ts", import.meta.url));
const endpoint = new URL("http://127.0.0.1:32122/mcp");
const executable = process.execPath;
type Launch = NonNullable<Parameters<typeof withOpenAiMcpProxy>[0]["launch"]>;

function supervised(mode: string) {
  let pid = 0;
  let cwd = "";
  const launch: Launch = (argv, options) => {
    cwd = options.cwd;
    const child = spawn(executable, [fixture, mode, ...argv], {
      cwd,
      env: options.env,
      stdio: ["pipe", options.stdout, options.stderr],
    });
    if (!child.pid) throw new Error("Missing fixture PID");
    pid = child.pid;
    return {
      pid,
      stdout: Readable.toWeb(child.stdout),
      get exitCode() {
        return child.exitCode;
      },
      exited: once(child, "exit").then(([code]) => code ?? -1),
      kill: (signal) => child.kill(signal),
    };
  };
  return {
    launch: vi.fn(launch),
    assertClean() {
      expect(pid).toBeGreaterThan(1);
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      expect(existsSync(cwd)).toBe(false);
    },
  };
}

test("passes a private launch without stdin and waits for exit before returning", async () => {
  const proxy = supervised("ready");
  await expect(
    withOpenAiMcpProxy({ executable, endpoint, launch: proxy.launch }, async (url, pid) => {
      const [argv, options] = proxy.launch.mock.calls[0];
      expect(Object.isFrozen(argv)).toBe(true);
      expect(argv).toEqual([
        executable,
        "dev",
        "proxy",
        "--listen",
        "127.0.0.1:0",
        "--tunnel-id",
        expect.stringMatching(/^tunnel_[0-9a-f]{32}$/),
        "--print-json",
        "--mcp-server-url",
        endpoint.href,
      ]);
      expect(options).toEqual({
        cwd: options.cwd,
        env: { HOME: options.cwd, TMPDIR: options.cwd, PATH: "/usr/bin:/bin" },
        stdout: "pipe",
        stderr: "ignore",
      });
      expect(url.href).toBe("http://127.0.0.1:32123/v1/mcp/" + argv[6]);
      expect(pid).toBe(proxy.launch.mock.results[0].value.pid);
      return 42;
    })
  ).resolves.toBe(42);
  proxy.assertClean();
});

test.each([
  "origin",
  "foreign",
  "userinfo",
  "query",
  "fragment",
  "substitution",
  "zero",
  "oversized",
  "exit",
  "timeout",
])("fails closed on %s before use", async (mode) => {
  const proxy = supervised(mode);
  const use = vi.fn(async () => 42);
  const startupTimeoutMs = mode === "timeout" ? 150 : 3_000;
  await expect(
    withOpenAiMcpProxy({ executable, endpoint, launch: proxy.launch, startupTimeoutMs }, use)
  ).rejects.toThrow(
    mode === "timeout"
      ? /^MCP proxy startup timed out$/
      : /^(Invalid MCP proxy readiness data|MCP proxy exited unexpectedly)$/
  );
  expect(use).not.toHaveBeenCalled();
  proxy.assertClean();
});

test("an aborted ready scope reaps only its proxy while a sibling remains usable", async () => {
  const sibling = supervised("ready");
  const proxy = supervised("ready");
  const controller = new AbortController();
  await withOpenAiMcpProxy({ executable, endpoint, launch: sibling.launch }, async (_, pid) => {
    await expect(
      withOpenAiMcpProxy(
        { executable, endpoint, launch: proxy.launch, signal: controller.signal },
        async () => {
          controller.abort("private reason");
          return new Promise<never>(() => {});
        }
      )
    ).rejects.toThrow(/^MCP proxy cancelled$/);
    proxy.assertClean();
    expect(process.kill(pid, 0)).toBe(true);
  });
  sibling.assertClean();
});

test("detects exit during use even with status zero", async () => {
  const proxy = supervised("lost");
  const use = vi.fn(() => new Promise<never>(() => {}));
  await expect(
    withOpenAiMcpProxy({ executable, endpoint, launch: proxy.launch }, use)
  ).rejects.toThrow("exited unexpectedly");
  expect(use).toHaveBeenCalledOnce();
  proxy.assertClean();
});

test("a nonzero exit blocks success and preserves an earlier callback failure", async () => {
  const proxy = supervised("bad-stop");
  const options = { executable, endpoint, launch: proxy.launch };
  await expect(withOpenAiMcpProxy(options, async () => true)).rejects.toThrow(
    "did not stop cleanly"
  );
  proxy.assertClean();
  const failure = new Error("fixture failure");
  await expect(
    withOpenAiMcpProxy(options, async () => {
      throw failure;
    })
  ).rejects.toBe(failure);
  proxy.assertClean();
});

test("rejects unsafe configuration and pre-cancellation before launch", async () => {
  const launch = vi.fn<Launch>();
  const use = async () => true;
  for (const url of [
    "https://127.0.0.1:1234/mcp",
    "http://example.invalid:1234/mcp",
    "http://127.0.0.1:0/mcp",
    "http://127.0.0.1/mcp",
    "http://user:private@127.0.0.1:1234/mcp",
    endpoint.href + "?private",
    endpoint.href + "#private",
    endpoint.href + ",channel=other",
  ]) {
    await expect(
      withOpenAiMcpProxy({ executable, endpoint: new URL(url), launch }, use)
    ).rejects.toThrow(/^Expected an absolute executable/);
  }
  for (const invalid of [
    { executable: "tunnel-client" },
    { startupTimeoutMs: Infinity },
    { startupTimeoutMs: 0 },
  ]) {
    await expect(
      withOpenAiMcpProxy({ executable, endpoint, launch, ...invalid }, use)
    ).rejects.toThrow(/^Expected an absolute executable/);
  }
  await expect(
    withOpenAiMcpProxy({ executable, endpoint, launch, signal: AbortSignal.abort() }, use)
  ).rejects.toThrow("cancelled");
  expect(launch).not.toHaveBeenCalled();
});

test("redacts launch errors and removes scratch even when no process was created", async () => {
  let cwd = "";
  await expect(
    withOpenAiMcpProxy(
      {
        executable,
        endpoint,
        launch: (_, options) => {
          cwd = options.cwd;
          throw new Error("private payload");
        },
      },
      async () => true
    )
  ).rejects.toThrow(/^Could not launch MCP proxy$/);
  expect(cwd).not.toBe("");
  expect(existsSync(cwd)).toBe(false);
  await expect(
    withOpenAiMcpProxy({ executable: "/missing/private-client", endpoint }, async () => true)
  ).rejects.toThrow(
    /^(Could not launch MCP proxy|MCP proxy exited unexpectedly|Invalid MCP proxy readiness data)$/
  );
});

test("the direct launcher keeps the child private and waits for a clean exit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "proxy-fixture-"));
  const binary = join(dir, "proxy.mjs");
  const record = join(dir, "cwd");
  vi.stubEnv("HABITAT_PROXY_PRIVATE", "private");
  try {
    writeFileSync(
      binary,
      `#!${executable}
import { writeFileSync } from "node:fs";
if (process.env.HABITAT_PROXY_PRIVATE || process.env.HOME !== process.env.TMPDIR) process.exit(2);
writeFileSync(${JSON.stringify(record)}, process.cwd());
const id = process.argv[process.argv.indexOf("--tunnel-id") + 1];
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1000);
console.log(JSON.stringify({ tunnel_id: id, mcp_transport: "tcp", mcp_url: "http://127.0.0.1:32123/v1/mcp/" + id }));
`,
      { mode: 0o700 }
    );
    const pid = await withOpenAiMcpProxy({ executable: binary, endpoint }, async (_, pid) => pid);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    const scratch = readFileSync(record, "utf8");
    expect(scratch).toContain("habitat-mcp-");
    expect(existsSync(scratch)).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("abort during startup never enters use", async () => {
  const proxy = supervised("timeout");
  const controller = new AbortController();
  const use = vi.fn(async () => 42);
  const running = withOpenAiMcpProxy(
    { executable, endpoint, signal: controller.signal, launch: proxy.launch },
    use
  );
  controller.abort();
  await expect(running).rejects.toThrow("cancelled");
  expect(use).not.toHaveBeenCalled();
  proxy.assertClean();
});
