/// <reference types="bun-types" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const target = { bun: Bun.version, platform: process.platform, arch: process.arch };
export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export type Approval = typeof target & {
  release: string;
  entry: string;
  files: Record<string, string>;
};

// Run this trusted copy from outside the closed, read-only staging directory.
if (import.meta.main) {
  const [, , record, dir, release, entry] = process.argv;
  assert(record && dir && release && entry, "Pass approval.json, directory, release and entry");
  const approved: Approval = JSON.parse(await readFile(record, "utf8"));
  assert.equal(approved.release, release, "wrong release");
  assert.equal(approved.entry, entry, "wrong entry");
  for (const key of ["bun", "platform", "arch"] as const) {
    assert.equal(approved[key], target[key], "incompatible " + key);
  }

  assert((await lstat(dir)).isDirectory(), "expected a staging directory");
  const expected = new Map(Object.entries(approved.files));
  for (const name of [entry, "schedule.txt"]) {
    assert(expected.has(name), "approval missing " + name);
  }
  for (const file of await readdir(dir, { withFileTypes: true })) {
    const name = file.name;
    assert(file.isFile(), "not a regular file: " + name);
    assert(expected.has(name), "unexpected file: " + name);
    assert.equal(
      digest(await readFile(join(dir, name))),
      expected.get(name),
      "wrong bytes: " + name
    );
    expected.delete(name);
  }
  assert(!expected.size, "missing files: " + [...expected.keys()].join(", "));
  console.log("Verified", release, entry);
}
