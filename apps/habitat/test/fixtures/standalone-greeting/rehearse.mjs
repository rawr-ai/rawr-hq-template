// This is an isolated upgrade exercise. The operator supplies an independent name and approvals.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import { withGreeting } from "./probe.mjs";
import { stage } from "./stage.mjs";

const root = resolve(process.argv[2]);
const name = process.argv[3];
assert(name, "supply the expected name");
const upgradeHabitat = process.argv[4] === "--upgrade-habitat";
assert.deepEqual(process.argv.slice(4), upgradeHabitat ? ["--upgrade-habitat"] : []);
const state = join(root, "state.json");
const config = join(root, "config.json");
const digest = async (file) => Bun.SHA256.hash(await Bun.file(file).bytes(), "hex");
const before = [await digest(state), await digest(config)];
const { language } = await Bun.file(config).json();
assert.equal(language, "ro");
const run = await mkdtemp(join(root, "run-"));
const cwd = await mkdtemp(join(run, "empty-"));
const env = {
  HOME: await mkdtemp(join(run, "home-")),
  TMPDIR: await mkdtemp(join(run, "temp-")),
  PATH: "/usr/bin:/bin",
  NO_COLOR: "1",
  GREETING_LANGUAGE: language,
  GREETING_STATE: state,
  GREETING_TRACE: "1",
};
const launches = new Set();
const archive = (key) => join(root, "received", key + ".tar");
const approval = (key) => Bun.file(join(root, "approved", key + ".json")).json();
const [A, B, C] = await Promise.all(["A", "B", "C"].map(approval));
assert.equal(new Set([A.build, B.build, C.build]).size, 3);
const first = "Bună, " + name;
const next = upgradeHabitat ? first : first + "!";

async function commands(dir, greeting, probe) {
  for (const entry of ["bin/run.js", "plain.js"]) {
    const oclif = entry === "bin/run.js";
    for (const outcome of ["ok", "invalid", "failure"]) {
      const invalid = outcome === "invalid";
      const args = ["hello"];
      if (invalid) args.push("--json");
      const child = Bun.spawn(
        [process.execPath, "--no-env-file", "--no-install", join(dir, entry), ...args],
        {
          cwd,
          timeout: 15_000,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...env,
            GREETING_FAIL: outcome === "failure" ? "1" : "0",
            DEBUG: oclif ? "oclif:@example/greeting-app:hooks:finally" : "",
          },
        }
      );
      const [code, out, err] = await Promise.all([
        child.exited,
        child.stdout.text(),
        child.stderr.text(),
      ]);
      assert.equal(child.signalCode, null);
      assert.equal(code, invalid ? 2 : outcome === "failure" ? 1 : 0, err);
      assert.equal(out.trimEnd(), outcome === "ok" ? greeting : "");
      if (outcome === "failure") assert.match(err, /Dictionary unavailable/);
      const events = err.split(/\r?\n/).filter((line) => line.startsWith("greeting:"));
      assert.deepEqual(
        events,
        invalid ? [] : ["greeting:acquire", "greeting:say", "greeting:release"]
      );
      if (oclif && outcome === "ok") {
        assert(err.includes(join(dir, "dist/cli.js")), err);
        assert.equal(
          err.split("\n").filter((line) => line.includes("hooks:finally done")).length,
          1
        );
      }
      const reply = await probe(greeting);
      console.log(entry, outcome, code, reply.pid, reply.message);
    }
  }
}

async function serve(release, stop, exercise) {
  const result = await withGreeting({ ...release, cwd, env, launches, stop }, exercise);
  if (result.stderr.includes("exceeded its deadline")) console.error(result.stderr);
  console.log("Stopped", result.identity.launch, stop, result.calls, "calls, exit", result.code);
}

// On a failed preflight, show the old process still serves before ending the rehearsal.
async function prepare(key, record, probe, expected) {
  try {
    return await stage(run, archive(key), record);
  } catch (error) {
    const reply = await probe(expected);
    console.error("Refused", key, "still serving", reply.build, reply.pid, reply.message);
    return { error };
  }
}

const a = await stage(run, archive("A"), A);
let b, candidate;
await serve(a, "EOF", async ({ identity, probe }) => {
  console.log("A", identity, (await probe(first)).message);
  await commands(a.dir, first, probe);
  // Exercise the refusal paths with A alone. The actual B delivery may itself be bad.
  await assert.rejects(stage(run, archive("A"), { ...A, archive: "changed" }), /archive mismatch/);
  await assert.rejects(stage(run, archive("A"), { ...A, arch: "other" }), /wrong architecture/);
  console.log("A after refusal", (await probe(first)).message);
  b = await prepare("B", B, probe, first);
});
if (b.error) throw b.error;

await serve(b, "SIGTERM", async ({ identity, probe }) => {
  console.log("B", identity, (await probe(next)).message);
  await commands(b.dir, next, probe);
  candidate = await prepare("C", C, probe, next);
});
if (candidate.error) throw candidate.error;

await serve(candidate, "EOF", async ({ identity, probe }) => {
  // Only this exact unhealthy answer qualifies. Any other failure aborts the exercise.
  await assert.rejects(probe(next), {
    name: "AssertionError",
    actual: "Wrong, " + name + "! (#2)",
    expected: next + " (#2)",
  });
  console.log("Rejected ready C", identity, "Wrong, " + name + "! (#2)");
});

async function restore(key, record, previous, expected) {
  const restored = await stage(run, archive(key), record);
  assert.notEqual(restored.dir, previous.dir);
  await serve(restored, "SIGTERM", async ({ identity, probe }) => {
    console.log("Restored " + key, identity, (await probe(expected)).message);
    await commands(restored.dir, expected, probe);
  });
}

await restore("B", B, b, next);
if (upgradeHabitat) await restore("A", A, a, first);
assert.deepEqual([await digest(state), await digest(config)], before);
console.log("Verified fresh launches and unchanged state and configuration", launches.size);
