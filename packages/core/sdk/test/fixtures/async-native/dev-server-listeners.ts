import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";

interface Listener {
  port: number;
  owned: boolean;
  address: "loopback" | "wildcard" | "other";
}

function onDarwin(pid: number, ports: number[], timeout: number): Listener[] {
  // A loopback bind can shadow the child's wildcard on the same port.
  // Request only PID and endpoint fields for these four listening ports.
  const result = spawnSync(
    "/usr/sbin/lsof",
    ["-nP", "-iTCP:" + ports.join(","), "-sTCP:LISTEN", "-Fpn"],
    { encoding: "utf8", timeout, killSignal: "SIGKILL" }
  );
  if (result.error) throw result.error;
  if (result.status !== 0 && (result.status !== 1 || result.stderr))
    throw new Error("Cannot inspect Dev Server listeners: " + result.stderr.slice(-500));
  const listeners: Listener[] = [];
  let owned = false;
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("p")) owned = line === "p" + pid;
    const match = /^n(.+):(\d+)$/.exec(line);
    if (!match || !ports.includes(Number(match[2]))) continue;
    const address = match[1] === "127.0.0.1" ? "loopback" : match[1] === "*" ? "wildcard" : "other";
    listeners.push({ port: Number(match[2]), owned, address });
  }
  return listeners;
}

function onLinux(pid: number, ports: number[]): Listener[] {
  // The TCP tables describe the network namespace, including other processes.
  // Match only selected listening sockets to this child's open descriptors.
  const root = "/proc/" + pid;
  const rows = ["tcp", "tcp6"].flatMap((name) => {
    try {
      return readFileSync(root + "/net/" + name, "ascii")
        .trim()
        .split("\n")
        .slice(1);
    } catch (error) {
      if (name === "tcp6" && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  });
  const owned = new Set<string>();
  for (const fd of readdirSync(root + "/fd")) {
    try {
      const link = readlinkSync(root + "/fd/" + fd);
      if (link.startsWith("socket:[")) owned.add(link);
    } catch (error) {
      // A transient descriptor can close between listing and reading it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const listeners: Listener[] = [];
  for (const row of rows) {
    const fields = row.trim().split(/\s+/);
    if (fields[3] !== "0A") continue; // TCP_LISTEN
    const [ip, hex] = fields[1].split(":");
    const port = parseInt(hex, 16);
    if (!ports.includes(port)) continue;
    const address = ip === "0100007F" ? "loopback" : /^0+$/.test(ip) ? "wildcard" : "other";
    listeners.push({ port, address, owned: owned.has("socket:[" + fields[9] + "]") });
  }
  return listeners;
}

export function devServerListeners(pid: number, ports: number[], timeout: number) {
  const listeners =
    process.platform === "darwin"
      ? onDarwin(pid, ports, timeout)
      : process.platform === "linux"
        ? onLinux(pid, ports)
        : undefined;
  if (!listeners) throw new Error("Native Dev Server listener inspection requires Linux or macOS");
  return classifyListeners(ports, listeners);
}

export function classifyListeners(ports: number[], listeners: Listener[]) {
  // Only the API uses --host on 1.57.0 (inngest/inngest#4988). An embedded
  // Redis loopback socket can shadow a wildcard even under this same PID.
  const expected = ports.filter((port, index) =>
    listeners.some(
      (l) => l.port === port && l.owned && l.address === (index === 0 ? "loopback" : "wildcard")
    )
  );
  const conflict = listeners.find(
    (l) =>
      ports.includes(l.port) &&
      ((l.address === "loopback" && l.port !== ports[0]) || (!l.owned && l.address !== "other"))
  );
  return {
    occupied: conflict?.port,
    complete: expected.length === ports.length && !conflict,
    started: expected.length > 0,
  };
}
