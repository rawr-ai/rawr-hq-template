import { readJson, type Tree, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it, vi } from "vitest";
import migrateNestedBoundaries from "../../src/migrations/0-43-6-nested-boundaries";

const target = "check:boundaries";
const habitat = "@habitat-ai/cli/nx-plugin";
const eslint = { plugin: "@nx/eslint/plugin", options: { targetName: target } };
const previous = [
  "...",
  "{workspaceRoot}/bun.lock",
  { env: "NX_CACHE_PROJECT_GRAPH" },
  { env: "NX_WORKSPACE_DATA_DIRECTORY" },
];
const nested = { fileset: "{workspaceRoot}/{projectRoot}/**/*" };

function workspace(overrides: Record<string, unknown> = {}) {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, "package.json", {
    packageManager: "bun@1.5.0",
    workspaces: ["apps/*"],
    scripts: { check: "bun local-check.ts" },
  });
  writeJson(tree, "scripts/habitat/project.json", { name: "habitat" });
  writeJson(tree, "nx.json", {
    plugins: [habitat, eslint, "another-plugin"],
    targetDefaults: { [target]: { inputs: previous } },
    ...overrides,
  });
  return tree;
}

function expectNoWrite(tree: Tree) {
  const write = vi.spyOn(tree, "write");
  migrateNestedBoundaries(tree);
  expect(write).not.toHaveBeenCalled();
}

describe("0.43.6 nested boundary migration", () => {
  it("appends the fileset once to the generated default", () => {
    const tree = workspace();
    migrateNestedBoundaries(tree);
    expect(readJson(tree, "nx.json").targetDefaults[target]).toEqual({
      inputs: [...previous, nested],
    });
    expectNoWrite(tree);
  });

  it.each([
    { label: "empty", executor: {} },
    { label: "unrelated", executor: [{ filter: { plugin: "@nx/vite/plugin" }, cache: false }] },
    { label: "matching", executor: [{ filter: { plugin: eslint.plugin }, inputs: previous }] },
  ])("updates only the named default with the $label executor default", ({ executor }) => {
    const tree = workspace({
      targetDefaults: { [target]: { inputs: previous }, "nx:run-commands": executor },
    });
    const key = '"nx:run-commands"';
    const before = tree.read("nx.json", "utf8")!.replace(key, `/* local */ ${key}`);
    tree.write("nx.json", before);
    migrateNestedBoundaries(tree);
    expect(readJson(tree, "nx.json").targetDefaults[target].inputs).toEqual([...previous, nested]);
    const after = tree.read("nx.json", "utf8")!;
    expect(after.replace("," + JSON.stringify(nested), "")).toBe(before);
    expectNoWrite(tree);
  });

  it("preserves comments, author inputs, cache settings, plugins and custom scripts", () => {
    const inputs = ["local", ...previous, { env: "EXTRA" }];
    const tree = workspace({
      namedInputs: { local: ["{workspaceRoot}/eslint.local.mjs"] },
      targetDefaults: { [target]: { cache: false, inputs }, build: { cache: true } },
    });
    const manifest = tree.read("package.json", "utf8");
    const text = tree.read("nx.json", "utf8")!.replace('"local",', '/* keep */ "local",');
    tree.write("nx.json", text.replaceAll("\n", "\r\n"));
    migrateNestedBoundaries(tree);
    const updated = tree.read("nx.json", "utf8")!;
    expect(updated.replace("," + JSON.stringify(nested), "")).toBe(text.replaceAll("\n", "\r\n"));
    expect(readJson(tree, "nx.json").targetDefaults[target].inputs).toEqual([...inputs, nested]);
    expect(tree.read("package.json", "utf8")).toBe(manifest);
    expectNoWrite(tree);
  });

  it.each([
    { targetDefaults: {} },
    { extends: "./shared.json", targetDefaults: undefined },
    { plugins: [eslint] },
    { plugins: [habitat] },
    { plugins: [habitat, eslint, eslint.plugin] },
    { plugins: [habitat, { ...eslint, include: ["apps/**"] }] },
    { targetDefaults: { [target]: [{ inputs: previous }] } },
    { targetDefaults: { [target]: { inputs: previous, command: "eslint src" } } },
    { targetDefaults: { [target]: { inputs: previous.slice(1) } } },
    { targetDefaults: { [target]: { inputs: previous.slice(0, -1) } } },
    { targetDefaults: { [target]: { inputs: [...previous, "!{projectRoot}/src/**"] } } },
    {
      namedInputs: { "{workspaceRoot}/bun.lock": ["!{projectRoot}/src/**"] },
    },
    {
      namedInputs: { local: [{ fileset: "!{projectRoot}/tests/**" }] },
      targetDefaults: { [target]: { inputs: [...previous, "local"] } },
    },
  ])("skips an unrecognized default or registration (%j)", (overrides) => {
    expectNoWrite(workspace(overrides));
  });

  it("requires an adopted Habitat workspace", () => {
    const tree = workspace();
    tree.delete("scripts/habitat/project.json");
    expectNoWrite(tree);
  });
});
