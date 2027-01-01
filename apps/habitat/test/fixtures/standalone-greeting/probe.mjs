import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";

function checkIdentity(line, identity) {
  for (const key of ["build", "launch", "pid", "language"]) {
    assert.equal(line[key], identity[key], `wrong ${key}`);
  }
}

export function checkReply(reply, identity, id, expectedMessage) {
  assert.equal(reply.kind, "reply");
  checkIdentity(reply, identity);
  assert.equal(reply.id, id, "stale request");
  assert.equal(reply.message, expectedMessage, "wrong greeting");
}

// Share one launches Set across all releases. Await each probe before running another command.
export async function withGreeting(
  { dir, build, cwd, env, launches, stop = "EOF", timeoutMs = 10_000 },
  exercise
) {
  assert(isAbsolute(dir) && isAbsolute(cwd));
  assert.match(build, /^[a-f0-9]{40}$/);
  assert(["en", "ro"].includes(env.GREETING_LANGUAGE));
  assert.equal(env.GREETING_TRACE, "1");
  assert(["EOF", "SIGTERM"].includes(stop));
  assert(launches instanceof Set, "share a launch set across releases");

  async function bounded(phase, run) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Greeting timed out during ${phase}`)), timeoutMs);
    });
    try {
      return await Promise.race([run(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const child = Bun.spawn(
    [process.execPath, "--no-env-file", "--no-install", join(dir, "local.js")],
    {
      cwd,
      env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    }
  );
  try {
    const errors = child.stderr.text();
    const lines = createInterface({ input: Readable.fromWeb(child.stdout) })[
      Symbol.asyncIterator
    ]();
    async function read() {
      const line = await lines.next();
      if (line.done) {
        const code = await child.exited;
        throw Object.assign(new Error("unexpected end of Greeting output"), {
          code,
          signal: child.signalCode,
          stderr: await errors,
        });
      }
      return JSON.parse(line.value);
    }

    const ready = await bounded("startup", read);
    assert.equal(ready.kind, "ready");
    assert.match(ready.launch, /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i);
    const identity = Object.freeze({
      build,
      launch: ready.launch,
      pid: child.pid,
      language: env.GREETING_LANGUAGE,
    });
    checkIdentity(ready, identity);
    assert(!launches.has(identity.launch), "reused launch");
    launches.add(identity.launch);

    // The initial pass consumed call 1. Only the fresh request ID crosses stdin.
    let calls = 1;
    let pending = false;
    async function probe(base) {
      assert(!pending, "await the previous probe");
      assert.equal(child.exitCode, null, "Greeting exited before probe");
      pending = true;
      const id = crypto.randomUUID();
      const reply = await bounded("reply", async () => {
        await child.stdin.write(id + "\n");
        await child.stdin.flush();
        return read();
      });
      assert.equal(child.exitCode, null, "Greeting exited during probe");
      calls++;
      pending = false;
      checkReply(reply, identity, id, `${base} (#${calls})`);
      return reply;
    }

    await exercise({ identity, probe });
    assert(!pending && calls > 1, "expected a completed probe and an idle child");
    assert.equal(child.exitCode, null, "Greeting exited before stop");
    return await bounded("shutdown", async () => {
      if (stop === "EOF") await child.stdin.end();
      else child.kill("SIGTERM");
      const bye = await read();
      assert.equal(bye.kind, "stopped");
      checkIdentity(bye, identity);
      const [code, stderr, tail] = await Promise.all([child.exited, errors, lines.next()]);
      assert.equal(child.signalCode, null);
      assert.equal(code, 0, stderr);
      assert(tail.done, "unexpected output after stopped");
      const events = stderr.split(/\r?\n/).filter((line) => line.startsWith("greeting:"));
      assert.deepEqual(events, [
        "greeting:acquire",
        ...Array(calls).fill("greeting:say"),
        "greeting:release",
      ]);
      return { identity, calls, events, stderr, code };
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
  }
}
