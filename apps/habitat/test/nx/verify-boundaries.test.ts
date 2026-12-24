import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createProjectFileMapUsingProjectGraph,
  type ProjectGraph,
  readCachedProjectGraph,
} from "@nx/devkit";
import { afterEach, expect, it, vi } from "vitest";
import { requireBoundaryGraph, verifyBoundaries } from "../../src/nx/verify-boundaries";

vi.mock("@nx/devkit", () => ({
  createProjectFileMapUsingProjectGraph: vi.fn(),
  readCachedProjectGraph: vi.fn(),
}));

const graph: ProjectGraph = {
  nodes: { tool: { type: "lib", name: "tool", data: { root: "tools" } } },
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
    const result = await verifyBoundaries(root, graph, ["tool"]);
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

it("allows empty projects without resolving ESLint", async () => {
  vi.mocked(createProjectFileMapUsingProjectGraph).mockResolvedValue({});
  expect(await verifyBoundaries("/", graph, ["tool"])).toEqual({ errors: [], required: new Set() });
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
