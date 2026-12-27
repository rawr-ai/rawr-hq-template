import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Readable } from "node:stream";

interface ProxyProcess {
  readonly pid: number;
  readonly stdout: Pick<ReadableStream<Uint8Array>, "getReader">;
  readonly exitCode: number | null;
  readonly exited: Promise<number>;
  kill(signal: "SIGTERM"): void;
}

type Launch = (
  argv: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: Record<string, string>;
    readonly stdout: "pipe";
    readonly stderr: "ignore";
  }
) => ProxyProcess;

interface ProxyOptions {
  /** Absolute path to a trusted full tunnel-client binary. */
  readonly executable: string;
  readonly endpoint: URL;
  /** Owns stdin, signal forwarding, escalation and reaping of the supervised command. */
  readonly launch?: Launch;
  readonly signal?: AbortSignal;
  readonly startupTimeoutMs?: number;
}

const launchDirect: Launch = ([command, ...args], { cwd, env }) => {
  const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "ignore"] });
  const exited = new Promise<number>((resolve) => {
    child.once("error", () => resolve(-1));
    child.once("exit", (code) => resolve(code ?? -1));
  });
  if (child.pid === undefined) throw new Error("Proxy failed to start");
  return {
    pid: child.pid,
    stdout: Readable.toWeb(child.stdout),
    get exitCode() {
      return child.exitCode;
    },
    exited,
    kill() {
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      void exited.then(() => clearTimeout(timer));
    },
  };
};

function verifyConnection(value: unknown, id: string, originPort: string): URL {
  if (
    typeof value === "object" &&
    value !== null &&
    "tunnel_id" in value &&
    value.tunnel_id === id &&
    "mcp_transport" in value &&
    value.mcp_transport === "tcp" &&
    "mcp_url" in value &&
    typeof value.mcp_url === "string"
  ) {
    const remote = new URL(value.mcp_url);
    if (
      remote.port &&
      remote.port !== "0" &&
      remote.port !== originPort &&
      value.mcp_url === `http://127.0.0.1:${remote.port}/v1/mcp/${id}`
    )
      return remote;
  }
  throw new Error("Invalid proxy connection");
}

// --print-json writes one pretty-printed object and keeps the pipe open.
async function readConnection(child: ProxyProcess, id: string, port: string): Promise<URL> {
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let text = "";
  let remaining = 16 * 1024;
  try {
    while (remaining > 0) {
      const { value, done } = await reader.read();
      if (done || value.byteLength > remaining) break;
      remaining -= value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (!text.trimEnd().endsWith("}")) continue;
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        continue;
      }
      return verifyConnection(data, id, port);
    }
    throw new Error("Incomplete proxy connection");
  } finally {
    reader.releaseLock();
  }
}

/**
 * Use a temporary OpenAI dev proxy. The callback gets the transport URL and
 * launcher PID. Abort stops the proxy. Pass the same signal to callback I/O.
 */
export async function withOpenAiMcpProxy<T>(
  { executable, endpoint, launch = launchDirect, signal, startupTimeoutMs = 15_000 }: ProxyOptions,
  use: (remote: URL, pid: number) => Promise<T>
): Promise<T> {
  if (
    typeof executable !== "string" ||
    !isAbsolute(executable) ||
    !(endpoint instanceof URL) ||
    !endpoint.port ||
    endpoint.port === "0" ||
    endpoint.href !== `http://127.0.0.1:${endpoint.port}${endpoint.pathname}` ||
    endpoint.pathname.includes(",") ||
    !Number.isSafeInteger(startupTimeoutMs) ||
    startupTimeoutMs < 1 ||
    startupTimeoutMs > 2_147_483_647
  )
    throw new Error(
      "Expected an absolute executable, a loopback HTTP endpoint and a valid timeout"
    );
  const cancelled = () => new Error("MCP proxy cancelled");
  if (signal?.aborted) throw cancelled();
  const id = `tunnel_${randomBytes(16).toString("hex")}`;
  let cwd: string;
  try {
    cwd = mkdtempSync(join(tmpdir(), "habitat-mcp-"));
  } catch {
    throw new Error("Could not create private MCP proxy directory");
  }
  let child: ProxyProcess | undefined;
  let result: T;
  let clean = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    try {
      child = launch(
        Object.freeze([
          executable,
          "dev",
          "proxy",
          "--listen",
          "127.0.0.1:0",
          "--tunnel-id",
          id,
          "--print-json",
          "--mcp-server-url",
          endpoint.href,
        ]),
        {
          cwd,
          env: { HOME: cwd, TMPDIR: cwd, PATH: "/usr/bin:/bin" },
          stdout: "pipe",
          stderr: "ignore",
        }
      );
    } catch {
      throw new Error("Could not launch MCP proxy");
    }
    const interrupted = new Promise<never>((_, reject) => {
      abort = () => reject(cancelled());
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      timer = setTimeout(() => reject(new Error("MCP proxy startup timed out")), startupTimeoutMs);
    });
    const unexpectedExit = () => {
      throw new Error("MCP proxy exited unexpectedly");
    };
    const stopped = child.exited.then(unexpectedExit, unexpectedExit);
    const connection = readConnection(child, id, endpoint.port).catch(() => {
      throw new Error("Invalid MCP proxy readiness data");
    });
    const remote = await Promise.race([interrupted, stopped, connection]);
    clearTimeout(timer);
    if (signal?.aborted) throw cancelled();
    if (child.exitCode !== null) unexpectedExit();
    result = await Promise.race([interrupted, stopped, use(remote, child.pid)]);
    if (signal?.aborted) throw cancelled();
    if (child.exitCode !== null) unexpectedExit();
  } finally {
    clearTimeout(timer);
    if (abort) signal?.removeEventListener("abort", abort);
    try {
      if (child) {
        if (child.exitCode === null) child.kill("SIGTERM");
        clean = (await child.exited) === 0;
      }
    } catch {
      // Keep launcher diagnostics private and preserve the original failure.
    }
    try {
      rmSync(cwd, { force: true, recursive: true });
    } catch {
      clean = false;
    }
  }
  if (!clean) throw new Error("MCP proxy did not stop cleanly");
  return result;
}
