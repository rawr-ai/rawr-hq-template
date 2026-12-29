import { globSync } from "node:fs";
import { join, resolve } from "node:path";
import { createProjectGraphAsync, workspaceRoot } from "@nx/devkit";
// Only this repository test uses the pinned Nx CLI's internal --check functions.
// They share one native hash inspector across tasks. Requalify on Nx upgrades.
import { checkFilesAreInputs, checkFilesAreOutputs } from "nx/src/devkit-internals";
import ts from "typescript";
import { expect, test } from "vitest";

function filesIn(root: string, directory: string) {
  return globSync(`${directory}/**/*`, { cwd: root, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

// Read the compiler's inventory independently of the Nx inputs under test.
function sources(root: string, file = "tsconfig.json") {
  const path = join(root, file);
  const { config } = ts.readConfigFile(path, ts.sys.readFile);
  const { fileNames, projectReferences, errors } = ts.parseJsonConfigFileContent(
    config,
    ts.sys,
    root
  );
  expect(errors, path).toEqual([]);
  return {
    inputs: [path, join(root, "project.json"), join(root, "tsdown.config.ts"), ...fileNames],
    references: projectReferences ?? [],
  };
}

test("Nx covers runtime sources, dependencies and outputs consumed by the SDK", async () => {
  const graph = await createProjectGraphAsync();
  const owners = Object.values(graph.nodes)
    .filter(({ data }) => data.tags?.includes("type:runtime"))
    .map(({ name, data }) => ({
      name,
      data,
      files: filesIn(join(workspaceRoot, data.root), "dist"),
    }));
  const sdkRuntime = graph.dependencies["@habitat-ai/sdk"]
    .map(({ target }) => target)
    .filter((target) => graph.nodes[target]?.data.root.startsWith("packages/core/runtime/"));
  expect(owners.length).toBeGreaterThan(0);
  expect(new Set(owners.map(({ name }) => name))).toEqual(new Set(sdkRuntime));
  const outputs = owners.flatMap(({ files }) => files);
  const tests = owners.flatMap(({ data }) => filesIn(join(workspaceRoot, data.root), "test"));
  // The native file check assumes these executors' standard Nx hasher.
  expect(graph.nodes["@habitat-ai/sdk"].data.targets?.build.executor).toBe("nx:run-script");
  expect(graph.nodes["@habitat-ai/sdk"].data.targets?.test.executor).toBe("nx:run-script");
  const sdkBuild = "@habitat-ai/sdk:build";
  const telemetry = [
    "resources/telemetry/contract.ts",
    "resources/telemetry/providers/opentelemetry-node/enabled.ts",
  ];
  expect((await checkFilesAreInputs(sdkBuild, telemetry)).unmatched, sdkBuild).toEqual([]);
  const proof = "packages/core/sdk/test/runtime-cache.test.ts";
  expect((await checkFilesAreInputs("@habitat-ai/sdk:test", [proof, ...tests])).unmatched).toEqual(
    []
  );
  for (const { name, data, files } of owners) {
    expect(data.targets?.build.executor, name).toBe("nx:run-commands");
    expect(data.targets?.typecheck.executor, name).toBe("nx:run-commands");
    const root = join(workspaceRoot, data.root);
    const required = ["package.json", "bun.lock", "bunfig.toml", "tsconfig.base.json"];
    // Follow transitive project references once, including schema behind compiler.
    const roots = new Set([root]);
    const checked: string[] = [];
    for (const dir of roots) {
      const { inputs, references } = sources(dir);
      required.push(...inputs);
      // Compiler tests import derivation helpers, so ^production alone is insufficient.
      checked.push(...sources(dir, "tsconfig.test.json").inputs);
      for (const reference of references) roots.add(resolve(dir, reference.path));
    }
    for (const task of [`${name}:build`, `${name}:typecheck`, sdkBuild, "@habitat-ai/sdk:test"]) {
      expect((await checkFilesAreInputs(task, required)).unmatched, task).toEqual([]);
    }
    expect((await checkFilesAreInputs(`${name}:typecheck`, checked)).unmatched, name).toEqual([]);
    expect((await checkFilesAreInputs(`${name}:build`, tests)).matched, name).toEqual([]);
    expect(files, name).toContain(join(root, "dist/index.js"));
    expect(files, name).toContain(join(root, "dist/index.d.ts"));
    const build = await checkFilesAreOutputs(`${name}:build`, outputs);
    const typecheck = await checkFilesAreOutputs(`${name}:typecheck`, outputs);
    expect(new Set(build.matched), name).toEqual(new Set(files));
    expect(typecheck.matched, name).toEqual([]);
  }
}, 60_000);
