import "./generated-catalog";
import { logger, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { expect, it, vi } from "vitest";
import reviewPolicy, { appendGeneratedPolicy } from "../../src/generators/review-policy";
import { emptyPolicy, policyFile, readPolicy } from "../../src/nx/required-policy";
import { resolveForWorkspace } from "../../src/nx/workspace";

const root = "services/jobs";
const declaration =
  'id = "jobs"\nownerProject = "jobs"\nblueprint = "service"\nblueprintVersion = 5';
const requiredTargets = [
  { project: "tools", target: "check:effect" },
  { project: "removed", preset: "diagnostics:effect" },
];
const drift = { owner: "prior", root: "services/prior", overlay: "a".repeat(64) };

it("skips a standalone Tree and preserves earlier drift when adopted", async () => {
  const tree = createTreeWithEmptyWorkspace();
  tree.write(root + "/habitat.toml", declaration);
  await appendGeneratedPolicy(tree, [root]);
  expect(resolveForWorkspace).not.toHaveBeenCalled();
  expect(tree.exists(policyFile)).toBe(false);
  writeJson(tree, policyFile, { ...emptyPolicy, owners: [drift], requiredTargets });
  await appendGeneratedPolicy(tree, [root]);
  const staged = tree.read(policyFile, "utf8");
  expect(readPolicy(staged).requiredTargets).toEqual([
    ...requiredTargets,
    { project: "jobs", target: "typecheck" },
  ]);
  expect(readPolicy(staged).owners).toEqual([
    expect.objectContaining({ owner: "jobs", root }),
    drift,
  ]);
  await expect(appendGeneratedPolicy(tree, [root])).rejects.toThrow(/prior selection/);
  expect(tree.read(policyFile, "utf8")).toBe(staged);
});

it("warns on initial adoption, displays removals and converges on the staged Tree", async () => {
  const tree = createTreeWithEmptyWorkspace();
  const warning = vi.spyOn(logger, "warn").mockImplementation(() => {});
  const info = vi.spyOn(logger, "info").mockImplementation(() => {});
  try {
    await reviewPolicy(tree);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("version control"));
    expect(readPolicy(tree.read(policyFile, "utf8"))).toEqual(emptyPolicy);
    writeJson(tree, policyFile, { ...emptyPolicy, owners: [drift], requiredTargets });
    await reviewPolicy(tree);
    expect(info).toHaveBeenCalledWith(expect.stringContaining("- prior services/prior"));
    expect(readPolicy(tree.read(policyFile, "utf8"))).toEqual({ ...emptyPolicy, requiredTargets });
    const before = tree.listChanges();
    await reviewPolicy(tree);
    expect(tree.listChanges()).toEqual(before);
    expect(info).toHaveBeenCalledWith("Habitat policy selections are current.");
  } finally {
    warning.mockRestore();
    info.mockRestore();
  }
});
