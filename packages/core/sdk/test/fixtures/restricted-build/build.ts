/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { copyFile, mkdir, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deriveRuntimeArtifacts } from "@habitat-ai/sdk/runtime/derivation";
import { app } from "./app/calendar.app.js";
import { entrypoint as writer } from "./app/dev.js";
import { processes } from "./app/runtime/processes.js";
import { entrypoint as peer } from "./app/server.js";
import { type Approval, target as host } from "./check-release.js";
import { inspect } from "./inspect.js";

const here = import.meta.dirname;
const appRoot = join(here, "app");
const entrypoints = [peer, writer] as const;

export async function prepare() {
  for (const process of Object.values(processes)) {
    assert.equal(entrypoints.filter((entry) => entry.process === process).length, 1, process.id);
  }

  // Validate every root against the complete app before projecting any of them.
  const targets = [];
  for (const entrypoint of entrypoints) {
    const id = entrypoint.process.id;
    assert.equal(entrypoint.app, app);
    assert.equal(entrypoint.process, processes[id]);
    const { graph, portableArtifact } = deriveRuntimeArtifacts({
      entrypoint,
      profileId: entrypoint.profile.id,
    });
    assert.match(id, /^[a-z][a-z0-9-]*$/);
    assert.match(entrypoint.id, /^[a-z][a-z0-9-]*$/);
    const leaf = resolve(appRoot, "runtime", id + ".ts");
    // A replacement with the same ID and a different handler can produce the same plan.
    const members: unknown = (await import(pathToFileURL(leaf).href)).members;
    assert(
      Array.isArray(members) && members.length === graph.plugins.length,
      id + ": wrong member count"
    );
    for (const { plugin } of graph.plugins) {
      const chosen = app.plugins.find(
        (p) => p.id === plugin.pluginId && p.instance === plugin.instance
      );
      assert(chosen && members.includes(chosen), id + ": expected the exact app member");
    }
    targets.push({
      id,
      graph,
      portableArtifact,
      options: {
        root: appRoot,
        entrypoints: [resolve(appRoot, entrypoint.id + ".ts")],
        files: {
          [resolve(appRoot, "runtime/members.ts")]:
            "export { members } from " + JSON.stringify(leaf) + ";",
        },
        target: "bun",
        minify: true,
        splitting: true,
        metafile: true,
        sourcemap: "external",
      } satisfies Bun.BuildConfig,
      schedule: join(here, "assets", id + ".txt"),
    });
  }
  return targets;
}

export async function build(
  { options, schedule }: { options: Bun.BuildConfig; schedule: string },
  outdir: string
) {
  await mkdir(outdir);
  const result = await Bun.build({ ...options, outdir });
  await copyFile(schedule, join(outdir, "schedule.txt"));
  return result;
}

export async function approve(
  result: Bun.BuildOutput,
  dir: string,
  id: (typeof entrypoints)[number]["process"]["id"],
  release: string
) {
  const { problems, entry, files } = await inspect(result, dir, id);
  if (problems.length) throw new Error(id + ": " + problems.join(", "));
  // Inspect source maps with the build, then keep them out of the shipment.
  for (const file of result.outputs) {
    if (file.kind === "sourcemap") await unlink(file.path);
  }
  const approval: Approval = { release, entry, ...host, files };
  await writeFile(dir + ".json", JSON.stringify(approval, null, 2) + "\n", { flag: "wx" });
}

if (import.meta.main) {
  const targets = await prepare();
  const [, , destination, release] = process.argv;
  assert(destination && release, "Pass a new output directory and release");
  await mkdir(destination);
  for (const target of targets) {
    const outdir = resolve(destination, target.id);
    const result = await build(target, outdir);
    await approve(result, outdir, target.id, release);
  }
}
