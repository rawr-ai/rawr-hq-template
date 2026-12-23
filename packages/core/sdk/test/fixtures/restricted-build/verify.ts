/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build, prepare } from "./build.js";
import { inspect, markers } from "./inspect.js";

const targets = await prepare();
const root = await realpath(await mkdtemp(join(tmpdir(), "calendar-shipment-")));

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
    if (variant === "extra") await writeFile(join(output, "unused.txt"), "unused");
    if (variant === "map") {
      const path = exe + ".map";
      const map = JSON.parse(await readFile(path, "utf8"));
      map.sources.push("../app/runtime/" + other + ".ts");
      map.sourcesContent.push("// unused");
      await writeFile(path, JSON.stringify(map));
    }
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ["--no-env-file", "--no-install", exe, ...args], {
        cwd: output,
        encoding: "utf8",
        timeout: 10000,
        env: { HOME: root, PATH: "/usr/bin:/bin" },
      });
    const launched = run();
    const context = id + " " + variant;
    assert.equal(
      launched.status,
      0,
      context + " " + (launched.error?.message ?? launched.stderr.slice(-800))
    );
    const problems = await inspect(result, output, id);
    console.log(context, problems.join(", ") || "clean");
    if (problem) {
      const expected =
        variant === "full" || variant === "lazy"
          ? [problem, "sibling input", "source map"]
          : [problem];
      assert.deepEqual(problems, expected, context);
      continue;
    }
    assert.deepEqual(problems, [], context);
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
try {
  for (let path = root; ; path = dirname(path)) {
    await assert.rejects(access(join(path, "node_modules")), { code: "ENOENT" });
    if (path === dirname(path)) break;
  }
  for (const target of targets) await verify(target);
} finally {
  await rm(root, { recursive: true, force: true });
}
