import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createProjectFileMapUsingProjectGraph,
  type ProjectGraph,
  readCachedProjectGraph,
} from "@nx/devkit";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { requireBoundaryGraph, verifyBoundaries } from "../../src/nx/verify-boundaries";

vi.mock("@nx/devkit", () => ({
  createProjectFileMapUsingProjectGraph: vi.fn(),
  readCachedProjectGraph: vi.fn(),
}));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, lstatSync: vi.fn(fs.lstatSync) };
});

const graph: ProjectGraph = {
  nodes: {
    repo: { type: "lib", name: "repo", data: { root: "." } },
    tool: { type: "lib", name: "tool", data: { root: "tools" } },
    nested: { type: "lib", name: "nested", data: { root: "tools/nested" } },
  },
  dependencies: {},
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("checks each owner's effective rule using one workspace ESLint instance", async () => {
  const root = mkdtempSync(join(tmpdir(), "boundary-"));
  try {
    mkdirSync(join(root, "node_modules/eslint"), { recursive: true });
    writeFileSync(
      join(root, "node_modules/eslint/index.js"),
      `
      let instances = 0;
      exports.ESLint = class {
        constructor({cwd}) {
          if (++instances > 1 || cwd !== ${JSON.stringify(root)}) throw Error("wrong workspace or repeated setup");
        }
        async calculateConfigForFile(file) {
          if (file.endsWith("ignored.ts")) return undefined;
          if (file.endsWith("good.js")) return { settings: {"habitat/boundary-graph": true}, rules: { "@nx/enforce-module-boundaries": [2, { enforceBuildableLibDependency: true }] } };
          if (file.endsWith("unguarded.cjs")) return {rules:{"@nx/enforce-module-boundaries":[2]}};
          if (file.endsWith("all.mts")) return { rules: { "@nx/enforce-module-boundaries": [2, { allow: [".*"] }] } };
          return { rules: { "@nx/enforce-module-boundaries": [1] } };
        }
      };
    `
    );
    vi.mocked(createProjectFileMapUsingProjectGraph).mockResolvedValue({
      tool: [
        "good.js",
        "ignored.ts",
        "weak.tsx",
        "all.mts",
        "unguarded.cjs",
        "dist/out.js",
        "README.md",
        ".habitat/cache/a.ts",
      ].map((file) => ({ file: `tools/${file}`, hash: "x" })),
      nested: [{ file: "tools/nested/index.ts", hash: "x" }],
    });
    const result = await verifyBoundaries(root, graph, ["tool"], ["tools/good.js"]);
    expect(lstatSync).not.toHaveBeenCalled();
    expect(result.required).toEqual(new Set(["tool"]));
    expect(result.errors).toEqual(
      ["ignored.ts", "weak.tsx", "all.mts", "unguarded.cjs"].map((file) =>
        expect.stringContaining(`tool (tools/${file})`)
      )
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("distinguishes empty placement evidence from missing evidence", async () => {
  vi.mocked(createProjectFileMapUsingProjectGraph).mockResolvedValue({});
  expect(await verifyBoundaries("/", graph, ["tool"], [])).toEqual({
    errors: [],
    required: new Set(),
  });
  expect((await verifyBoundaries("/", graph, ["tool"], undefined)).errors).toEqual([
    expect.stringContaining("no source inventory"),
  ]);
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "boundary-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "tools/nested/test/generated"), { recursive: true });
  vi.mocked(createProjectFileMapUsingProjectGraph).mockResolvedValue({});
  return root;
}

it("checks only the closest reviewed project when its last module disappears from Nx", async () => {
  const root = workspace();
  const file = "tools/nested/index.ts";
  writeFileSync(join(root, file), "");
  const check = (owners: string[]) => verifyBoundaries(root, graph, owners, [file]);
  expect((await check(["tool"])).errors).toEqual([]);
  expect(lstatSync).not.toHaveBeenCalled();
  expect((await check(["tool", "nested"])).errors).toEqual([
    expect.stringContaining(`nested (${file}): Nx omitted this source path`),
  ]);
  rmSync(join(root, file));
  expect((await check(["tool", "nested"])).errors).toEqual([]);
});

it("requires the reviewed child’s own coverage even with a visible sibling and reviewed root", async () => {
  const root = workspace();
  mkdirSync(join(root, "node_modules/eslint"), { recursive: true });
  writeFileSync(
    join(root, "node_modules/eslint/index.js"),
    `exports.ESLint = class {
      async calculateConfigForFile() {
        return { settings: {"habitat/boundary-graph": true}, rules: { "@nx/enforce-module-boundaries": [2] } };
      }
    };`
  );
  const neighbor = "tools/neighbor.ts";
  const file = "tools/nested/test/generated/keep.d.ts";
  writeFileSync(join(root, neighbor), "");
  writeFileSync(join(root, file), "");
  const nested = [{ file: "tools/nested/sibling.js", hash: "x" }];
  const map = vi.mocked(createProjectFileMapUsingProjectGraph);
  map.mockResolvedValue({ nested });
  const check = (paths: string[]) => verifyBoundaries(root, graph, ["repo", "nested"], paths);
  expect((await check([neighbor])).errors).toEqual([]);
  const missing = await check([neighbor, file]);
  expect(missing.required).toEqual(new Set(["nested"]));
  expect(missing.errors).toEqual([
    `nested (${file}): Nx omitted this source path. Check its spelling and case against Git, narrow any matching .gitignore or .nxignore rule and rerun bun run check.`,
  ]);
  const entry = { file, hash: "x" };
  map.mockResolvedValue({ repo: [entry], nested });
  expect((await check([neighbor, file])).errors).toEqual(missing.errors);
  map.mockResolvedValue({ nested: [...nested, entry] });
  expect((await check([neighbor, file])).errors).toEqual([]);
});

it("skips excluded outputs and nonfiles without following link replacements", async () => {
  const root = workspace();
  mkdirSync(join(root, "tools/dist"));
  mkdirSync(join(root, "tools/folder.ts"));
  writeFileSync(join(root, "tools/dist/out.js"), "");
  symlinkSync("dist/out.js", join(root, "tools/link.ts"));
  symlinkSync("dist", join(root, "tools/alias"));
  const result = await verifyBoundaries(
    root,
    graph,
    ["tool"],
    ["tools/dist/out.js", "tools/folder.ts", "tools/link.ts", "tools/alias/out.js"]
  );
  expect(result.errors).toEqual([]);
  expect(vi.mocked(lstatSync).mock.calls.map(([path]) => path)).not.toContain(
    join(root, "tools/alias/out.js")
  );
});

it("reports a failed inspection instead of treating it as a deletion", async () => {
  const root = workspace();
  vi.mocked(lstatSync).mockImplementationOnce(() => {
    throw new Error("EACCES");
  });
  expect((await verifyBoundaries(root, graph, ["tool"], ["tools/test.ts"])).errors).toEqual([
    expect.stringMatching(/tool \(tools\/test\.ts\).*cannot inspect source.*EACCES/),
  ]);
});

it("requires graph availability only inside the actual boundary task", () => {
  vi.stubEnv("NX_CACHE_PROJECT_GRAPH", "false");
  vi.stubEnv("NX_TASK_TARGET_PROJECT", "tool");
  vi.stubEnv("NX_TASK_TARGET_TARGET", "check");
  expect(requireBoundaryGraph().settings).toEqual({ "habitat/boundary-graph": true });
  expect(readCachedProjectGraph).not.toHaveBeenCalled();
  vi.stubEnv("NX_TASK_TARGET_TARGET", "check:boundaries");
  expect(requireBoundaryGraph).toThrow("unset NX_CACHE_PROJECT_GRAPH");
  vi.stubEnv("NX_CACHE_PROJECT_GRAPH", undefined);
  vi.mocked(readCachedProjectGraph).mockImplementationOnce(() => {
    throw new Error("missing graph");
  });
  expect(requireBoundaryGraph).toThrow("NX_WORKSPACE_DATA_DIRECTORY");
  vi.mocked(readCachedProjectGraph).mockReturnValueOnce({ nodes: {}, dependencies: {} });
  expect(requireBoundaryGraph).toThrow("restore Nx project tool");
  vi.mocked(readCachedProjectGraph).mockReturnValue(graph);
  expect(requireBoundaryGraph).not.toThrow();
});
