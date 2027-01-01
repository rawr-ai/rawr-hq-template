// Trust comes from the independently approved record. The delivery supplies only bytes.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";

const entries = [
  "package.json",
  "bin/run.js",
  "dist/src/index.js",
  "dist/cli.js",
  "plain.js",
  "local.js",
];

export async function stage(root, archive, approved) {
  assert.equal(approved.bun, Bun.version, "wrong Bun version");
  assert.equal(approved.platform, process.platform, "wrong platform");
  assert.equal(approved.arch, process.arch, "wrong architecture");
  assert.match(approved.build, /^[0-9a-f]{40}$/);
  const bytes = await Bun.file(archive).bytes();
  assert.equal(Bun.SHA256.hash(bytes, "hex"), approved.archive, "archive mismatch");

  const members = await new Bun.Archive(bytes).files();
  const names = Object.keys(approved.files).sort();
  assert.deepEqual([...members.keys()].sort(), names, "member list mismatch");
  for (const name of entries) assert(members.has(name), "missing " + name);
  const checked = new Map();
  for (const name of names) {
    assert(entries.includes(name) || /^dist\/[\w.-]+\.js$/.test(name), "unexpected path " + name);
    const content = new Uint8Array(await members.get(name).arrayBuffer());
    assert.equal(Bun.SHA256.hash(content, "hex"), approved.files[name], "changed " + name);
    checked.set(name, content);
  }

  // Write only reviewed members into a fresh directory. Never patch the running copy.
  const dir = await mkdtemp(join(root, "release-"));
  for (const [name, content] of checked) {
    const file = join(dir, name);
    await Bun.write(file, content);
    assert.equal(Bun.SHA256.hash(await Bun.file(file).bytes(), "hex"), approved.files[name], name);
  }
  return { dir, build: approved.build };
}
