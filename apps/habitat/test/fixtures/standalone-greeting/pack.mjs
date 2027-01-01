// Run from the clean, built Greeting workspace. Supply a new output directory outside it.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { $ } from "bun";

const out = resolve(process.argv[2]);
const build = (await $`git rev-parse HEAD`.text()).trim();
assert.equal(await $`git status --porcelain`.text(), "", "commit the application first");
process.chdir("apps/greeting");
const files = {
  "package.json": await Bun.file("package.json").bytes(),
  "bin/run.js": new TextEncoder().encode('import "../dist/src/index.js";\n'),
};

// The launcher and Oclif discovery must share one command class.
for (const entrypoints of [
  ["dist/src/index.js", "dist/cli.js"],
  ["dist/src/plain.js"],
  ["dist/src/local.js"],
]) {
  const split = entrypoints.length === 2;
  const result = await Bun.build({
    entrypoints,
    target: "bun",
    splitting: split,
    naming: { chunk: "[name]-[hash].[ext]" },
    external: ["typescript"],
    define: { GREETING_BUILD: JSON.stringify(build), __dirname: "import.meta.dir" },
  });
  for (const output of result.outputs) {
    const path = join(split ? "dist" : ".", output.path);
    assert(!Object.hasOwn(files, path), "duplicate output " + path);
    files[path] = new Uint8Array(await output.arrayBuffer());
  }
}

const tar = await new Bun.Archive(files).bytes();
const record = {
  build,
  bun: Bun.version,
  platform: process.platform,
  arch: process.arch,
  archive: Bun.SHA256.hash(tar, "hex"),
  files: Object.fromEntries(
    Object.keys(files)
      .sort()
      .map((name) => [name, Bun.SHA256.hash(files[name], "hex")])
  ),
};

await mkdir(out);
await Bun.write(join(out, "greeting.tar"), tar);
await Bun.write(join(out, "review.json"), JSON.stringify(record, null, 2) + "\n");
console.log(build, out);
