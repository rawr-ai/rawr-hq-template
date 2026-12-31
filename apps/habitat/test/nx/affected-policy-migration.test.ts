import { readJson, type Tree, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it, vi } from "vitest";
import migrateAffectedPolicy from "../../src/migrations/0-43-3-affected-policy";

const previous = {
  build: "nx run-many -t build",
  check: "bun scripts/habitat/check.mjs",
  ci: "bun scripts/habitat/check.mjs --ci",
  "ci:affected": "nx affected -t build,check,test",
  format: "nx run habitat:format",
  lint: "nx run habitat:lint",
  test: "nx run-many -t test",
  typecheck: "nx run-many -t typecheck",
};
const updated = "nx affected -t build,check,test,check:policy";

function repository(scripts: Record<string, string>, nx: Record<string, unknown>): Tree {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, "nx.json", { plugins: ["@habitat-ai/cli/nx-plugin"] });
  writeJson(tree, "scripts/habitat/project.json", { name: "habitat" });
  writeJson(tree, "package.json", {
    name: "@fixture/source",
    private: true,
    type: "module",
    packageManager: "bun@1.5.0",
    workspaces: ["apps/*"],
    scripts,
    nx,
    custom: { preserve: true },
  });
  return tree;
}

function expectNoWrite(tree: Tree) {
  const write = vi.spyOn(tree, "write");
  migrateAffectedPolicy(tree);
  expect(write).not.toHaveBeenCalled();
}

describe("0.43.3 affected policy migration", () => {
  it.each([{ includedScripts: [] }, { includedScripts: ["report"] }])(
    "updates only ci:affected once with includedScripts $includedScripts",
    ({ includedScripts }) => {
      const scripts = { ...previous, report: "bun report.ts" };
      const tree = repository(scripts, { includedScripts, tags: ["root"] });
      const before = readJson(tree, "package.json");
      migrateAffectedPolicy(tree);
      expect(readJson(tree, "package.json")).toEqual({
        ...before,
        scripts: { ...scripts, "ci:affected": updated },
      });
      expectNoWrite(tree);
    }
  );

  it.each([
    ["custom", { ...previous, "ci:affected": "nx affected -t build,check,test --parallel=2" }],
    ["reordered", { ...previous, "ci:affected": "nx affected -t check,build,test" }],
    ["current", { ...previous, "ci:affected": updated }],
    ["custom sibling", { ...previous, ci: "bun custom-ci.ts" }],
    ["checks only", { check: previous.check, "ci:affected": previous["ci:affected"] }],
  ] as const)("leaves the %s scheduler untouched", (_, scripts) => {
    expectNoWrite(repository(scripts, { includedScripts: [] }));
  });

  it("does not add an absent affected script", () => {
    const { "ci:affected": _, ...scripts } = previous;
    expectNoWrite(repository(scripts, { includedScripts: [] }));
  });

  it.each([{}, { includedScripts: ["ci:affected"] }, { includedScripts: ["build"] }])(
    "requires explicit exclusion of every scheduler script from Nx (%j)",
    (nx) => {
      expectNoWrite(repository(previous, nx));
    }
  );

  it("requires the adopted preset even when every scheduler script matches", () => {
    const tree = repository(previous, { includedScripts: [] });
    tree.delete("scripts/habitat/project.json");
    expectNoWrite(tree);
  });
});
