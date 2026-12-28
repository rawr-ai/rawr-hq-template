/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "inngest";
import { startDevServer } from "./dev-server";
import { OccupiedPort, spawnDevServer, waitForServer } from "./dev-server-startup";

// On Vitest cancellation allow the normal failure and finally paths to reap
// the native children and delete the roots before this driver exits.
const live = new Set<ReturnType<typeof spawnDevServer>>();
let canceled = false;
process.once("SIGTERM", () => {
  canceled = true;
  for (const child of live) child.kill("SIGTERM");
});

function selected(args: string[], flag: string) {
  const index = args.indexOf(flag);
  assert(index >= 0);
  return Number(args[index + 1]);
}

function decoy(port: number) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    reusePort: false,
    fetch: () => Response.json({ data: { functions: [{ slug: "other-server" }] } }),
  });
}

const conflict = /Competing listener|moved port|address already in use/;
const mismatch = /Dev Server identity or Connect ports did not match this launch/;

// Interpose only after port selection. The real fixture owns every child and
// temporary root, and the test alone owns the competing listeners.
function attempt(setup?: (args: string[], root: string, number: number) => void) {
  const roots: string[] = [];
  const failures: unknown[] = [];
  const children: ReturnType<typeof spawnDevServer>[] = [];
  function reaped() {
    for (const child of children) {
      assert(child.exitCode !== null || child.signalCode !== null, "unreaped child " + child.pid);
      assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
    }
    for (const root of roots) assert(!existsSync(root), "leaked launch directory " + root);
  }
  function retired(outcome: "ready" | "failed" = "ready") {
    reaped();
    assert(roots.length >= 1 && roots.length <= 3);
    const retries = roots.length - 1;
    const expected = outcome === "failed" ? roots.length : retries;
    assert.equal(failures.length, expected, "missing failed attempt");
    // A retry needs a port conflict even when the next child starts successfully.
    for (const failure of failures.slice(0, retries)) {
      assert(failure instanceof OccupiedPort);
      assert.match(failure.message, conflict);
      assert.doesNotMatch(failure.message, mismatch);
    }
  }
  const launch: typeof spawnDevServer = (args, root, env) => {
    reaped();
    assert(!canceled, "native test canceled");
    assert(!roots.includes(root));
    roots.push(root);
    setup?.(args, root, roots.length);
    const child = spawnDevServer(args, root, env);
    live.add(child);
    void child.exited.then(() => live.delete(child));
    children.push(child);
    return child;
  };
  const start = () => startDevServer(version, launch, (error) => failures.push(error));
  return { start, retired, roots, failures };
}

async function mustFail(
  name: string,
  run: ReturnType<typeof attempt>,
  reason: RegExp,
  count: number | "after binding" = 1
) {
  try {
    await assert.rejects(async () => {
      const unexpected = await run.start();
      await unexpected.stop();
    }, reason);
    run.retired("failed");
    if (count !== "after binding") assert.equal(run.roots.length, count);
  } catch (cause) {
    const failures = run.failures.map(String).join(" | ") || "none";
    throw new Error(
      `${name} (${run.roots.length} launches, failures: ${failures}): ${String(cause)}`,
      { cause }
    );
  }
}

async function verifyConflict(flag: string, permanent: boolean) {
  const rivals: ReturnType<typeof decoy>[] = [];
  const run = attempt((args, _, n) => {
    if (n === 1 || permanent) rivals.push(decoy(selected(args, flag)));
  });
  try {
    if (permanent) {
      await mustFail("permanent " + flag, run, conflict, 3);
    } else {
      const server = await run.start();
      try {
        assert(run.roots.length >= 2 && run.roots.length <= 3);
        assert.notEqual(server.base, rivals[0].url.origin);
        assert.deepEqual(await server.query("{functions{slug}}"), { functions: [] });
      } finally {
        await server.stop();
      }
      run.retired();
    }
    for (const rival of rivals) {
      const response = await fetch(rival.url, { signal: AbortSignal.timeout(3000) });
      assert.match(await response.text(), /other-server/);
    }
  } finally {
    for (const rival of rivals) await rival.stop(true);
  }
}

// Model the ordering where procfs denies a scan before Bun reports the exit.
// Only a confirmed exit and the child's own terminal bind error permit a retry.
async function verifyPendingExit() {
  const root = await mkdtemp(join(tmpdir(), "habitat-inngest-exit-"));
  const pid = 1234;
  const denied = { code: "EACCES", syscall: "scandir", path: "/proc/" + pid + "/fd" };
  const bind = "service api errored: listen tcp 127.0.0.1:43100: bind: address already in use";
  async function check(fault: typeof denied, status: number | null, expected?: string) {
    const error = Object.assign(new Error("inspection failed"), fault);
    const exit = Promise.withResolvers<number>();
    const child = { pid, exitCode: null as number | null, signalCode: null, exited: exit.promise };
    const inspect = () => {
      if (status !== null)
        queueMicrotask(() => {
          child.exitCode = status;
          exit.resolve(status);
        });
      throw error;
    };
    await assert.rejects(
      waitForServer(child, root, [43100, 44103, 43102, 43103], performance.now() + 3000, inspect),
      (cause) =>
        expected === undefined
          ? cause === error
          : cause instanceof Error && cause.message === expected
    );
  }
  try {
    await writeFile(join(root, "dev-server.log"), bind);
    await writeFile(join(root, "dev-server-stderr.log"), "terminal marker");
    await check(denied, 1, bind);
    await check(denied, 2, "Dev Server exited 2: " + bind + "\nterminal marker");
    await check(denied, null);
    await check({ ...denied, path: "/proc/1235/fd" }, 1);
    await check({ ...denied, syscall: "readlink" }, 1);
    await check({ ...denied, code: "EIO" }, 1);

    const gatewayApi =
      "service connect-gateway errored: could not listen for connect gateway api: listen tcp :44103: bind: address already in use";
    await writeFile(join(root, "dev-server.log"), gatewayApi);
    await check(denied, 1, gatewayApi);
    await check(denied, 2, "Dev Server exited 2: " + gatewayApi + "\nterminal marker");

    const wrongPort = gatewayApi.replace("44103", "43102");
    await writeFile(join(root, "dev-server.log"), wrongPort);
    await check(denied, 1, "Dev Server exited 1: " + wrongPort + "\nterminal marker");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

await verifyPendingExit();

const one = attempt();
const two = attempt();
const servers = await Promise.allSettled([one.start(), two.start()]);
try {
  const [first, peer] = servers.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  assert.notEqual(first.base, peer.base);
  await peer.stop();
  two.retired();
  for (const flag of [
    "--port",
    "--connect-gateway-port",
    "--connect-gateway-grpc-port",
    "--connect-executor-grpc-port",
  ])
    await verifyConflict(flag, false);
  assert.deepEqual(await first.query("{functions{slug}}"), { functions: [] });
} finally {
  for (const result of servers) if (result.status === "fulfilled") await result.value.stop();
}
one.retired();
two.retired();

await verifyConflict("--port", true);

// Replay the exact observed Linux terminal signature without a timing race.
// The native tests above also cover an occupied socket that stays open.
function replay(exitCode: number, next?: (args: string[], root: string) => void) {
  return attempt((args, root, n) => {
    if (n !== 1) return next?.(args, root);
    const line =
      "service api errored: listen tcp 127.0.0.1:" +
      selected(args, "--port") +
      ": bind: address already in use";
    const code =
      "console.log('a'.repeat(2200)); console.log(" +
      JSON.stringify(line) +
      ");console.log('b'.repeat(2200)); console.error('terminal marker'); await Bun.sleep(240); process.exit(" +
      exitCode +
      ")";
    args.splice(0, args.length, process.execPath, "-e", code);
  });
}
const late = replay(1);
const recovered = await late.start();
try {
  assert(late.roots.length >= 2 && late.roots.length <= 3);
} finally {
  await recovered.stop();
}
late.retired();
await mustFail("bind text with exit 2", replay(2), /exited 2[\s\S]*terminal marker/);

function wrongIdentity(args: string[], root: string) {
  args[args.indexOf("--sqlite-dir") + 1] = join(root, "different-attempt");
}
await mustFail("wrong sqlite directory", attempt(wrongIdentity), mismatch, "after binding");
const interrupted = replay(1, wrongIdentity);
await mustFail("bind conflict then wrong sqlite directory", interrupted, mismatch, "after binding");
const first = interrupted.failures[0];
assert(first instanceof Error);
assert.match(
  first.message,
  /^service api errored: listen tcp 127\.0\.0\.1:\d+: bind: address already in use$/,
  "expected the replayed API bind failure before wrong sqlite directory"
);
await mustFail(
  "swapped gateway and executor gRPC ports",
  attempt((args) => {
    const a = args.indexOf("--connect-gateway-grpc-port") + 1;
    const b = args.indexOf("--connect-executor-grpc-port") + 1;
    [args[a], args[b]] = [args[b], args[a]];
  }),
  mismatch,
  "after binding"
);

const started = performance.now();
await mustFail(
  "invalid option",
  attempt((args) => args.push("--habitat-invalid-option")),
  /habitat-invalid-option/
);
assert(performance.now() - started < 10_000, "a terminal exit consumed the readiness timeout");

await mustFail(
  "missing executable",
  attempt((args, root) => {
    args[0] = join(root, "missing-inngest");
  }),
  /not found|ENOENT|No such file/i
);
