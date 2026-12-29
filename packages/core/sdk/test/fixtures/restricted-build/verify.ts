/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  access,
  appendFile,
  copyFile,
  cp,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { approve, build, prepare } from "./build.js";
import { type Approval, digest } from "./check-release.js";
import { inspect, markers } from "./inspect.js";

const targets = await prepare();
const root = await realpath(await mkdtemp(join(tmpdir(), "calendar-shipment-")));

function runBun(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--no-env-file", "--no-install", ...args], {
    cwd,
    encoding: "utf8",
    timeout: 10000,
    env: { HOME: root, PATH: "/usr/bin:/bin" },
  });
}

async function verify(target: (typeof targets)[number]) {
  const { id, options, graph, portableArtifact } = target;
  const other = id === "peer" ? "writer" : "peer";
  const key = markers[id];
  const source = options.entrypoints[0];
  assert(source, id + " is missing an entrypoint");
  const entry = await readFile(source, "utf8");
  const imported = (path: string) => ({
    ...options.files,
    [source]:
      entry +
      '\nif (process.argv.includes("--debug")) console.log(await import(' +
      JSON.stringify(path) +
      "));",
  });
  const checks = [
    ["split", undefined],
    ["unsplit", undefined],
    ["plain", undefined],
    ["full", "entry"],
    ["lazy", "lazy chunk"],
    ["external", "external import"],
    ["workflow", "workflow middleware"],
    ["map", "source map"],
    ["extra", "unexpected file"],
    ["asset", "copied asset"],
    ["whitespace", "copied asset"],
  ] as const;
  for (const [variant, problem] of checks) {
    const output = join(root, id + "-" + variant);
    const bundle: Bun.BuildConfig = { ...options };
    if (variant === "unsplit" || variant === "plain") bundle.splitting = false;
    if (variant === "plain") bundle.minify = false;
    if (variant === "full") bundle.files = {};
    if (variant === "lazy") bundle.files = imported("./runtime/" + other + ".js");
    if (variant === "workflow")
      bundle.files = {
        ...options.files,
        [source]:
          entry +
          '\nif (process.argv.includes("--debug")) console.log("habitat.native-invocation");',
      };
    if (variant === "external") {
      const pkg = "calendar-" + other + "-only";
      bundle.files = imported(pkg);
      bundle.external = [pkg];
    }
    const schedule =
      variant === "asset" ? join(import.meta.dirname, "assets", other + ".txt") : target.schedule;
    const result = await build({ options: bundle, schedule }, output);
    const exe = result.outputs.find((file) => file.kind === "entry-point")?.path;
    assert.equal(exe, join(output, id === "peer" ? "server.js" : "dev.js"), id + " launch path");
    if (variant === "whitespace") await appendFile(join(output, "schedule.txt"), "\n");
    if (variant === "extra") await writeFile(join(output, "unused.txt"), "unused");
    if (variant === "map") {
      const path = exe + ".map";
      const map = JSON.parse(await readFile(path, "utf8"));
      map.sources.push("../app/runtime/" + other + ".ts");
      map.sourcesContent.push("// unused");
      await writeFile(path, JSON.stringify(map));
    }
    // Only these deliberately faulty build controls run despite failing inspection.
    const problems = problem ? (await inspect(result, output, id)).problems : [];
    if (!problem) await approve(result, output, id, variant === "split" ? "B" : variant);
    const run = (...args: string[]) => runBun(output, exe, ...args);
    const launched = run();
    const context = id + " " + variant;
    assert.equal(
      launched.status,
      0,
      context + " " + (launched.error?.message ?? launched.stderr.slice(-800))
    );
    console.log(context, problems.join(", ") || "clean");
    if (problem) {
      const expected =
        variant === "full" || variant === "lazy"
          ? [problem, "sibling input", "source map"]
          : [problem];
      assert.deepEqual(problems, expected, context);
      continue;
    }
    const value =
      id === "peer"
        ? `preview-${key} provider-${key} dependency-${key} ASSET-${key.toUpperCase()}`
        : `draft-${key} provider-${key} ${JSON.stringify({ format: "dependency-" + key, draft: "asset-" + key })}`;
    assert.equal(launched.stdout.trim(), "acquire-" + key + "\n" + value, context);
    const cold = run("plan");
    assert.equal(cold.status, 0, context);
    assert.deepEqual(
      JSON.parse(cold.stdout),
      JSON.parse(JSON.stringify({ graph, portableArtifact })),
      context
    );
    const rejected = run("opposite");
    assert.equal(rejected.status, 1, context);
    assert.equal(rejected.stdout, "", context + " acquired a provider");
    assert(
      rejected.stderr.includes(
        'unresolved process plugin identity ["server.local.calendar","' + other + '"]'
      ),
      context
    );
  }
}

// Rehearse the target handoff with only the trusted checker, approvals and staged files.
async function verifyRelease() {
  const checker = join(root, "check-release.ts");
  await copyFile(join(import.meta.dirname, "check-release.ts"), checker);
  // Give A a visibly different handler without editing the app on disk.
  const peer = targets.find(({ id }) => id === "peer");
  assert(peer);
  const plugin = join(import.meta.dirname, "app/runtime/peer.ts");
  const prior = (await readFile(plugin, "utf8")).replace("preview-", "previous-");
  const options = { ...peer.options, files: { ...peer.options.files, [plugin]: prior } };
  const a = join(root, "prior");
  await approve(await build({ options, schedule: peer.schedule }, a), a, "peer", "A");
  const b = join(root, "peer-split");
  const approval: Approval = JSON.parse(await readFile(b + ".json", "utf8"));
  const staged = join(root, "staged");
  const schedule = join(staged, "schedule.txt");
  const entry = "server.js";

  function preview(dir: string, release: string, record: string) {
    const checked = runBun(root, checker, record, dir, release, entry);
    assert.equal(checked.status, 0, checked.stderr);
    const result = runBun(dir, join(dir, entry));
    assert.equal(result.status, 0, result.stderr);
    const label = release === "A" ? "previous" : "preview";
    assert.equal(
      result.stdout.trim(),
      `acquire-aurora-21a5\n${label}-aurora-21a5 provider-aurora-21a5 dependency-aurora-21a5 ASSET-AURORA-21A5`
    );
  }

  async function refuse(reason: string, record = b + ".json", release = "B", launch = entry) {
    const result = runBun(root, checker, record, staged, release, launch);
    assert.equal(result.status, 1, result.stderr);
    assert(result.stderr.includes(reason), result.stderr);
    assert.equal(result.stdout, "");
    preview(a, "A", a + ".json");
    console.log("Refused", reason, "— A still serves the preview");
  }

  await cp(b, staged, { recursive: true });
  await rm(schedule);
  // Even a fresh inventory of everything left in staging cannot replace approval.
  const files: Record<string, string> = {};
  for (const name of await readdir(staged))
    files[name] = digest(await readFile(join(staged, name)));
  const regenerated = join(root, "regenerated.json");
  await writeFile(regenerated, JSON.stringify({ ...approval, files }));
  await refuse("missing files: schedule.txt");
  await refuse("approval missing schedule.txt", regenerated);
  await symlink(join(b, "schedule.txt"), schedule);
  await refuse("not a regular file: schedule.txt");
  await rm(schedule);
  await copyFile(join(b, "schedule.txt"), schedule);
  await appendFile(schedule, "\n");
  await refuse("wrong bytes: schedule.txt");
  await copyFile(join(b, "schedule.txt"), schedule);
  const sibling = join(staged, "dev.js");
  await copyFile(join(root, "writer-unsplit/dev.js"), sibling);
  await refuse("unexpected file: dev.js");
  await rm(sibling);
  await refuse("wrong entry", b + ".json", "B", "dev.js");
  await refuse("wrong release", b + ".json", "A");
  for (const key of ["bun", "platform", "arch"]) {
    const incompatible = join(root, "incompatible.json");
    await writeFile(incompatible, JSON.stringify({ ...approval, [key]: "different" }));
    await refuse("incompatible " + key, incompatible);
  }
  await writeFile(join(staged, entry), 'console.log("must never run")');
  await refuse("wrong bytes: server.js");
  await copyFile(join(b, entry), join(staged, entry));
  preview(staged, "B", b + ".json");
  console.log("Verified B served the preview");
}

try {
  for (let path = root; ; path = dirname(path)) {
    await assert.rejects(access(join(path, "node_modules")), { code: "ENOENT" });
    if (path === dirname(path)) break;
  }
  for (const target of targets) await verify(target);
  await verifyRelease();
} finally {
  await rm(root, { recursive: true, force: true });
}
