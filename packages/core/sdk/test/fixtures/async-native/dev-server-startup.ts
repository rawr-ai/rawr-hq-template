import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { devServerListeners } from "./dev-server-listeners";

const host = "127.0.0.1";
const stdout = "dev-server.log";
const stderr = "dev-server-stderr.log";

function reserve() {
  return Bun.listen({ hostname: host, port: 0, socket: { data() {} } });
}

export async function freePort() {
  const socket = reserve();
  const port = socket.port;
  socket.stop(true);
  return port;
}

// Keep all four reservations together until selection is complete. Inngest
// cannot inherit them, so only the child’s actual bindings prove startup.
const flags = [
  "--port",
  "--connect-gateway-port",
  "--connect-gateway-grpc-port",
  "--connect-executor-grpc-port",
];

function selectPorts() {
  const sockets: ReturnType<typeof reserve>[] = [];
  try {
    while (sockets.length < flags.length) sockets.push(reserve());
    return sockets.map((socket) => socket.port);
  } finally {
    for (const socket of sockets) socket.stop(true);
  }
}

export function spawnDevServer(args: string[], root: string, env: NodeJS.ProcessEnv) {
  return Bun.spawn(args, {
    cwd: root,
    env,
    stdout: Bun.file(join(root, stdout)),
    stderr: Bun.file(join(root, stderr)),
  });
}

type Child = ReturnType<typeof spawnDevServer>;
export class OccupiedPort extends Error {}

function liveConflict(log: string, ports: number[]) {
  for (const line of log.split("\n")) {
    if (
      !line.includes("Port conflict, using new port") &&
      !line.includes("could not listen for grpc")
    )
      continue;
    let entry: { msg?: string; from?: number; to?: number; svc?: string; err?: string };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (
      entry?.msg === "Port conflict, using new port" &&
      entry.from !== undefined &&
      ports.includes(entry.from) &&
      Number.isInteger(entry.to)
    )
      return new OccupiedPort("Dev Server moved port " + entry.from + " to " + entry.to);
    // This service logs a failed bind and keeps the rest of the process alive.
    if (
      entry?.msg === "could not listen for grpc" &&
      entry.svc === "executor" &&
      entry.err === "listen tcp :" + ports[3] + ": bind: address already in use"
    )
      return new OccupiedPort(entry.err);
  }
}

function excerpt(log: string) {
  return log.length > 4096 ? log.slice(0, 2048) + "\n...\n" + log.slice(-2048) : log;
}

type StartupChild = Pick<Child, "pid" | "exitCode" | "signalCode" | "exited">;

function running(child: StartupChild) {
  return child.exitCode === null && child.signalCode === null;
}

export async function waitForServer(
  child: StartupChild,
  root: string,
  ports: number[],
  deadline: number,
  inspect = devServerListeners
) {
  const base = "http://" + host + ":" + ports[0];
  const remaining = () => Math.max(0, Math.ceil(deadline - performance.now()));
  const active = () => running(child) && remaining() > 0;
  function ownsListeners() {
    const budget = remaining();
    if (!budget) return false;
    const result = inspect(child.pid, ports, Math.min(3000, budget));
    // A busy port cannot explain an unrelated CLI failure before binding.
    if (result.occupied && result.started)
      throw new OccupiedPort("Competing listener on Dev Server port " + result.occupied);
    return result.complete;
  }
  const exit = new AbortController();
  void child.exited.then(() => exit.abort());
  const signal = () =>
    AbortSignal.any([exit.signal, AbortSignal.timeout(Math.min(3000, remaining()))]);
  async function query<T>(
    query: string,
    variables: unknown = {},
    startup?: AbortSignal
  ): Promise<T> {
    const response = await fetch(base + "/v0/gql", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: startup ?? AbortSignal.timeout(3000),
      keepalive: !startup,
      redirect: "error",
    });
    const body = (await response.json()) as { data: T; errors?: unknown };
    if (!response.ok || body.errors) throw new Error(JSON.stringify(body));
    return body.data;
  }
  try {
    while (remaining() > 0) {
      await Promise.race([child.exited, Bun.sleep(Math.min(75, remaining()))]);
      if (!active()) break;
      if (!ownsListeners()) {
        const log = await readFile(join(root, stderr), "utf8");
        if (!active()) break;
        const conflict = liveConflict(log, ports);
        if (conflict) throw conflict;
        continue;
      }
      if (!active()) break;
      // A healthy GraphQL response alone could be a different Dev Server.
      // Persistence is off. The pinned CLI echoes the unique launch directory.
      const response = await fetch(base + "/dev", {
        keepalive: false,
        redirect: "error",
        signal: signal(),
      });
      if (!response.ok) throw new Error("Dev Server identity returned HTTP " + response.status);
      const { startOpts: options } = (await response.json()) as {
        startOpts?: {
          sqlite_dir: string;
          persist: boolean;
          connectGatewayPort: number;
          connectGRPCConfig: { Gateway: { Port: number }; Executor: { Port: number } };
        };
      };
      if (
        options?.sqlite_dir !== root ||
        options.persist !== false ||
        options.connectGatewayPort !== ports[1] ||
        options.connectGRPCConfig?.Gateway?.Port !== ports[2] ||
        options.connectGRPCConfig?.Executor?.Port !== ports[3]
      )
        throw new Error("Dev Server identity or Connect ports did not match this launch");
      if (!active()) break;
      const data = await query<{ functions: unknown[] }>("{functions{slug}}", {}, signal());
      if (!Array.isArray(data?.functions)) throw new Error("Invalid Dev Server GraphQL response");
      if (!active()) break;
      if (!ownsListeners()) throw new Error("Dev Server lost a listener during startup");
      if (active()) return { base, query };
      break;
    }
  } catch (error) {
    // Linux can deny the child's descriptor scan or remove procfs entries
    // before Bun delivers the exit. A live child still fails inspection.
    const errno = error as NodeJS.ErrnoException;
    const denied =
      errno?.code === "EACCES" &&
      errno.syscall === "scandir" &&
      errno.path === "/proc/" + child.pid + "/fd";
    if ((errno?.code === "ENOENT" || denied) && active())
      await Promise.race([child.exited, Bun.sleep(Math.min(75, remaining()))]);
    if (running(child)) throw error;
  }
  const [out, err] = await Promise.all(
    [stdout, stderr].map((name) => readFile(join(root, name), "utf8"))
  );
  if (child.exitCode === 1) {
    // Match the terminal service and its own selected port, before clipping.
    const api =
      "service api errored: listen tcp 127.0.0.1:" + ports[0] + ": bind: address already in use";
    const gatewayApi =
      "service connect-gateway errored: could not listen for connect gateway api: listen tcp :" +
      ports[1] +
      ": bind: address already in use";
    const gatewayGrpc =
      "service connect-gateway errored: could not listen for connect gateway grpc: listen tcp :" +
      ports[2] +
      ": bind: address already in use";
    const conflict = out
      .split(/\r?\n/)
      .find((line) => line === api || line === gatewayApi || line === gatewayGrpc);
    if (conflict) throw new OccupiedPort(conflict);
  }
  const reason = running(child)
    ? "startup timed out"
    : "exited " + (child.signalCode ?? child.exitCode);
  throw new Error("Dev Server " + reason + ": " + excerpt(out) + "\n" + excerpt(err));
}

export async function launchDevServer(
  binary: string,
  env: NodeJS.ProcessEnv,
  spawn = spawnDevServer,
  onFailure?: (error: unknown) => void
) {
  const deadline = performance.now() + 45_000;
  for (let attempt = 1; ; attempt++) {
    const root = await mkdtemp(join(tmpdir(), "habitat-inngest-dev-"));
    let child: Child | undefined;
    let stopping: Promise<void> | undefined;
    const stop = (grace = 5000) =>
      (stopping ??= (async () => {
        try {
          if (!child) return;
          if (!running(child)) {
            await child.exited;
            return;
          }
          child.kill("SIGTERM");
          const escalator = setTimeout(() => {
            if (child && running(child)) child.kill("SIGKILL");
          }, grace);
          try {
            await child.exited;
          } finally {
            clearTimeout(escalator);
          }
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      })());
    try {
      if (performance.now() >= deadline) throw new Error("Dev Server startup timed out");
      const ports = selectPorts();
      child = spawn(
        [
          binary,
          "dev",
          "--host",
          host,
          ...flags.flatMap((flag, index) => [flag, String(ports[index])]),
          "--no-discovery",
          "--no-poll",
          "--retry-interval",
          "1",
          "--sqlite-dir",
          root,
          "--persist=false",
        ],
        root,
        env
      );
      return { ...(await waitForServer(child, root, ports, deadline)), stop: () => stop() };
    } catch (error) {
      await stop(Math.min(5000, Math.max(0, deadline - performance.now())));
      // Observe this attempt before deciding whether another one is allowed.
      onFailure?.(error);
      if (!(error instanceof OccupiedPort) || attempt >= 3 || performance.now() >= deadline)
        throw error;
    }
  }
}
