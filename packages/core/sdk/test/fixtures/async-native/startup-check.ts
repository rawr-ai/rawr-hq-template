/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { version } from "inngest";
import { startDevServer } from "./dev-server";
import { spawnDevServer } from "./dev-server-startup";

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

// Interpose only after port selection. The real fixture owns every child and
// temporary root, and the test alone owns the competing listeners.
function attempt(setup?: (args: string[], root: string, number: number) => void) {
  const roots: string[] = [];
  const children: ReturnType<typeof spawnDevServer>[] = [];
  function retired() {
    for (const child of children) {
      assert(child.exitCode !== null || child.signalCode !== null, "unreaped child " + child.pid);
      assert.throws(() => process.kill(child.pid, 0), { code: "ESRCH" });
    }
    for (const root of roots) assert(!existsSync(root), "leaked launch directory " + root);
  }
  const launch: typeof spawnDevServer = (args, root, env) => {
    retired();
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
  return { start: () => startDevServer(version, launch), retired, roots };
}

async function mustFail(run: ReturnType<typeof attempt>, reason: RegExp, count = 1) {
  await assert.rejects(async () => {
    const unexpected = await run.start();
    await unexpected.stop();
  }, reason);
  assert.equal(run.roots.length, count);
  run.retired();
}

async function verifyConflict(flag: string, permanent: boolean) {
  const rivals: ReturnType<typeof decoy>[] = [];
  const run = attempt((args, _, n) => {
    if (n === 1 || permanent) rivals.push(decoy(selected(args, flag)));
  });
  try {
    if (permanent) {
      await mustFail(run, /Competing listener|moved port|address already in use/, 3);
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
function replay(exitCode: number) {
  return attempt((args, _, n) => {
    if (n !== 1) return;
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
  assert.equal(late.roots.length, 2);
} finally {
  await recovered.stop();
}
late.retired();
await mustFail(replay(2), /exited 2[\s\S]*terminal marker/);

await mustFail(
  attempt((args, root) => {
    args[args.indexOf("--sqlite-dir") + 1] = join(root, "different-attempt");
  }),
  /identity/
);
await mustFail(
  attempt((args) => {
    const a = args.indexOf("--connect-gateway-grpc-port") + 1;
    const b = args.indexOf("--connect-executor-grpc-port") + 1;
    [args[a], args[b]] = [args[b], args[a]];
  }),
  /Connect ports/
);

const started = performance.now();
await mustFail(
  attempt((args) => args.push("--habitat-invalid-option")),
  /habitat-invalid-option/
);
assert(performance.now() - started < 10_000, "a terminal exit consumed the readiness timeout");

await mustFail(
  attempt((args, root) => {
    args[0] = join(root, "missing-inngest");
  }),
  /not found|ENOENT|No such file/i
);
