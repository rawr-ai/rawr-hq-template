import { spawn } from "node:child_process";
import path from "node:path";

/** Keep the release task uncached while an installed consumer exercises its own local cache. */
export function consumerNxCache(root: string) {
  return {
    NX_CACHE_DIRECTORY: path.join(root, ".nx/cache"),
    NX_SKIP_REMOTE_CACHE: "true",
    NX_SKIP_NX_CACHE: "false",
    NX_DISABLE_NX_CACHE: "false",
  };
}

export type CommandResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type RunCommandOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** The caller keeps the file open through settlement. stdout is empty in this mode. */
  stdoutFd?: number;
};

export async function runCommand(
  command: string,
  args: string[],
  { cwd, env, timeoutMs = 10_000, signal, stdoutFd }: RunCommandOptions = {}
): Promise<CommandResult> {
  signal?.throwIfAborted();
  const child = spawn(command, args, {
    cwd,
    env: env ?? process.env,
    stdio: ["ignore", stdoutFd ?? "pipe", "pipe"],
  });
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  child.stdout?.on("data", (chunk) => stdoutChunks.push(Buffer.from(chunk)));
  child.stderr?.on("data", (chunk) => stderrChunks.push(Buffer.from(chunk)));

  const exitCode = await new Promise<number>((resolve, reject) => {
    let failure: unknown;
    let force: ReturnType<typeof setTimeout> | undefined;
    function stop(reason: unknown) {
      if (failure !== undefined) return;
      failure = reason;
      // Let Nx stop its own task groups. Allow its 5s grace and 1s stdio drain before escalating.
      child.kill("SIGTERM");
      force = setTimeout(() => child.kill("SIGKILL"), 7_000);
    }
    const abort = () => stop(signal?.reason);
    const timeout = setTimeout(
      () => stop(new Error(`Command timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => {
      if (failure === undefined) failure = error;
    });
    // Even a failed spawn closes. An exit alone can leave inherited pipes open.
    child.once("close", (code) => {
      clearTimeout(timeout);
      clearTimeout(force);
      signal?.removeEventListener("abort", abort);
      if (failure !== undefined) reject(failure);
      else resolve(code ?? 1);
    });
  });
  return {
    exitCode,
    stdout: Buffer.concat(stdoutChunks).toString("utf8"),
    stderr: Buffer.concat(stderrChunks).toString("utf8"),
  };
}
