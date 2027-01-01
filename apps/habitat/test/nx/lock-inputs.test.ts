import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BunLockFile } from "bun";
import { expect, it, onTestFinished } from "vitest";
import { lockInputs, patchObservation } from "../../src/nx/lock-inputs";

const json = "{workspaceRoot}/bun.lock";
const raw = { fileset: json };
const pair = [
  { json, excludeFields: ["workspaces"] },
  { json, fields: ["workspaces."] },
];
const patch = { fileset: "{workspaceRoot}/sdk.patch", includeIgnored: true };
const cli = "@habitat-ai/cli";
const sdk = "@habitat-ai/sdk";

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "habitat-lock-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const write = (name: string, value: string) => writeFileSync(join(root, name), value);
  write("bunfig.toml", '[install]\nlinker = "isolated"\n');
  write(".gitignore", "*.patch\n");
  write("sdk.patch", "patch");
  const lock: BunLockFile = {
    lockfileVersion: 1,
    workspaces: { "": { name: "root" }, app: { name: "app" } },
    packages: {
      app: ["app@workspace:app"],
      nx: ["nx@24.2.1", "", {}, "integrity"],
      [cli]: [`${cli}@1.0.0`, "", { dependencies: { [sdk]: "1.0.0" } }, "integrity"],
      [sdk]: [`${sdk}@1.0.0`, "", {}, "integrity"],
    },
    patchedDependencies: { [`${sdk}@1.0.0`]: "sdk.patch" },
  };
  return { root, lock, write, save: () => write("bun.lock", JSON.stringify(lock)) };
}

it.each([1, 2] as const)(
  "keeps root resolution and ignored patch bytes for Bun lock v%i",
  (version) => {
    const { root, lock, save } = workspace();
    lock.lockfileVersion = version;
    lock.overrides = { other: "^1.0.0" };
    save();
    expect(lockInputs(root, {})).toEqual({ inputs: [...pair, patch], cache: true });
    expect(
      lockInputs(root, {
        pluginsConfig: { "@nx/js": { projectsAffectedByDependencyUpdates: "all" } },
      })
    ).toEqual({ inputs: [...pair, patch], cache: true });
  }
);

it("keeps the full lock and patch on the older Bun format", () => {
  const { root, lock, save } = workspace();
  lock.lockfileVersion = 0;
  save();
  expect(lockInputs(root, {})).toEqual({ inputs: [raw, patch], cache: true });
});

it.each([
  { pluginsConfig: { "@nx/js": { projectsAffectedByDependencyUpdates: "auto" } } },
  { pluginsConfig: { "@nx/js": { projectsAffectedByDependencyUpdates: ["app"] } } },
  { pluginsConfig: { "@nx/js": { analyzeLockfile: false } } },
])("keeps the lock and patch on conservative selection %j", (nx) => {
  const { root, save } = workspace();
  save();
  expect(lockInputs(root, nx)).toEqual({ inputs: [raw, patch], cache: true });
});

it.each([{}, { affected: { legacy: true } }])(
  "projects the same-name workspace only with an exact nested registry SDK under %j",
  (nx) => {
    const { root, lock, save } = workspace();
    lock.workspaces.sdk = { name: sdk };
    const nested = `${cli}/${sdk}`;
    lock.packages[nested] = lock.packages[sdk];
    lock.packages[sdk] = [`${sdk}@workspace:sdk`];
    save();
    expect(lockInputs(root, nx)).toEqual({ inputs: [...pair, patch], cache: true });
    lock.packages[nested] = [`${sdk}@1.0.1`, "", {}, "integrity"];
    save();
    expect(lockInputs(root, nx)).toEqual({ inputs: [raw, patch], cache: false });
    lock.packages[cli] = [`${cli}@1.0.1`, "", { dependencies: { [sdk]: "1.0.1" } }, "integrity"];
    lock.patchedDependencies = { [`${sdk}@1.0.1`]: "sdk.patch" };
    save();
    expect(lockInputs(root, nx)).toEqual({ inputs: [...pair, patch], cache: true });
    delete lock.packages[nested];
    save();
    expect(lockInputs(root, nx)).toEqual({ inputs: [raw, patch], cache: false });
  }
);

it.each(["link:local", "file:local", "workspace:app"])(
  "runs fresh for %s resolution",
  (locator) => {
    const { root, lock, save } = workspace();
    lock.packages[sdk] =
      locator === "workspace:app" ? ["app@workspace:app"] : [`${sdk}@${locator}`, {}];
    save();
    expect(lockInputs(root, {}).cache).toBe(false);
  }
);

it("runs fresh on a workspace override even with registry records", () => {
  const { root, lock, save } = workspace();
  lock.overrides = { [sdk]: "workspace:app" };
  save();
  expect(lockInputs(root, {}).cache).toBe(false);
});

it("runs fresh without lock evidence and still selects every deleted patch", () => {
  const { root, lock, save, write } = workspace();
  expect(lockInputs(root, {})).toEqual({ inputs: [raw], cache: false });
  write("bun.lock", "{");
  expect(lockInputs(root, {})).toEqual({ inputs: [raw], cache: false });
  write("a.patch", "before");
  lock.patchedDependencies = { first: "a.patch", second: "sdk.patch" };
  save();
  expect(lockInputs(root, {}).cache).toBe(true);
  rmSync(join(root, "a.patch"));
  expect(lockInputs(root, {})).toEqual({
    inputs: [raw, { fileset: "{workspaceRoot}/a.patch", includeIgnored: true }, patch],
    cache: false,
  });
});

it.each([
  ["../outside.patch", "sdk.patch"],
  ["sdk.patch", "../outside.patch"],
])("preserves the valid patch and runs fresh with %s then %s", (first, second) => {
  const { root, lock, save } = workspace();
  lock.patchedDependencies = { first, second };
  save();
  expect(patchObservation(root)).toBeUndefined();
  expect(lockInputs(root, {})).toEqual({ inputs: [raw, patch], cache: false });
});

it("observes in-place patch edits without a new graph or watcher event", () => {
  const { root, save, write } = workspace();
  save();
  const before = patchObservation(root);
  expect(before).toMatch(/^[a-f0-9]{64}$/);
  expect(patchObservation(root)).toBe(before);
  write("sdk.patch", "other");
  expect(patchObservation(root)).not.toBe(before);
  write("sdk.patch", "patch");
  expect(patchObservation(root)).toBe(before);
  rmSync(join(root, "sdk.patch"));
  expect(patchObservation(root)).toBeUndefined();
});
