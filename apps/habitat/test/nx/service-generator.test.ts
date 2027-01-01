import "./generated-catalog";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { addProjectConfiguration, readJson, type Tree, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it } from "vitest";
import createService, { type ServiceGeneratorOptions } from "../../src/generators/service";
import { initializeHabitatBunRepository } from "../../src/nx/repository-preset";
import { habitatConsumerBinding } from "../../src/nx-generators";

const options = {
  name: "jobs-service",
  directory: "services/jobs",
  module: "work-items",
  operation: "list-items",
} as const satisfies ServiceGeneratorOptions;

const cliManifest = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8")
) as {
  readonly version: string;
  readonly dependencies: Readonly<Record<string, string>>;
};

const expectedFiles = [
  "AGENTS.md",
  "habitat.toml",
  "package.json",
  "project.json",
  "src/client.ts",
  "src/service/base.ts",
  "src/service/contract.ts",
  "src/service/impl.ts",
  "src/service/modules/work-items/AGENTS.md",
  "src/service/modules/work-items/contract/index.ts",
  "src/service/modules/work-items/contract/list-items.ts",
  "src/service/modules/work-items/module.ts",
  "src/service/modules/work-items/router.ts",
  "src/service/modules/work-items/router/list-items.ts",
  "src/service/router.ts",
  "tsconfig.build.json",
  "tsconfig.json",
] as const;

describe("Habitat service generator", () => {
  it("constructs the exact closed service topology and native implementation lineage", async () => {
    const tree = workspaceTree();
    writeJson(tree, "tsconfig.base.json", {
      compilerOptions: {
        composite: true,
        incremental: true,
        declarationMap: true,
        mapRoot: "maps",
        declarationDir: "shared-types",
        tsBuildInfoFile: "cache/service.tsbuildinfo",
        emitDeclarationOnly: true,
      },
    });
    const original = tree.read("tsconfig.base.json", "utf8");
    const before = tree.listChanges().length;

    expect(await createService(tree, options)).toEqual(expect.any(Function));

    expect(tree.read("tsconfig.base.json", "utf8")).toBe(original);
    expect(
      tree
        .listChanges()
        .slice(before)
        .map((change) => change.path.replace(`${options.directory}/`, ""))
        .sort()
    ).toEqual([...expectedFiles].sort());
    expect(readJson(tree, `${options.directory}/package.json`)).toEqual({
      name: options.name,
      private: true,
      type: "module",
      packageManager: "bun@1.5.0",
      files: ["dist"],
      exports: {
        "./client": {
          types: "./dist/client.d.ts",
          default: "./dist/client.js",
        },
      },
      scripts: {
        build:
          'bun --eval \'await import("node:fs/promises").then(({ rm }) => rm("dist", { recursive: true, force: true }))\' && tsc -p tsconfig.build.json',
        typecheck: "tsc -p tsconfig.json --noEmit",
      },
      dependencies: {
        "@habitat-ai/sdk": cliManifest.version,
        "@orpc/contract": cliManifest.dependencies["@orpc/contract"],
        "@orpc/server": cliManifest.dependencies["@orpc/server"],
        typebox: cliManifest.dependencies.typebox,
      },
      nx: { tags: ["type:service", "role:servicepackage"] },
    });
    expect(readJson(tree, `${options.directory}/project.json`)).toMatchObject({
      name: options.name,
      tags: ["type:service", "role:servicepackage"],
      targets: { check: { executor: "nx:noop" } },
    });
    expect(readJson(tree, `${options.directory}/project.json`).targets).not.toHaveProperty(
      "diagnostics:effect"
    );
    expect(tree.read(`${options.directory}/habitat.toml`, "utf8")).toBe(
      `schemaVersion = 1\nid = "${options.name}"\nownerProject = "${options.name}"\n` +
        `blueprint = "service"\nblueprintVersion = 11\n\n[roots]\n` +
        `project = "${options.directory}"\n\n[selections]\n`
    );
    const expectedConfig = {
      extends: "../../tsconfig.base.json",
      compilerOptions: {
        outDir: "dist",
        rootDir: "src",
        noUnusedLocals: true,
        composite: false,
        incremental: false,
        emitDeclarationOnly: false,
        declaration: false,
        declarationMap: false,
        declarationDir: null,
        mapRoot: null,
      },
      include: ["src"],
    };
    expect(tree.read(`${options.directory}/tsconfig.json`, "utf8")).toBe(
      `${JSON.stringify(expectedConfig, null, 2)}\n`
    );

    const base = tree.read(`${options.directory}/src/service/base.ts`, "utf8");
    expect(base).toContain("export type Context");
    expect(base).not.toContain("@orpc/server");
    expect(base).not.toContain("export const base");
    const client = tree.read(`${options.directory}/src/client.ts`, "utf8");
    expect(client).toContain('import type { Contract } from "./service/contract.js"');
    expect(client).not.toContain("export { type Contract, contract }");
    expect(tree.read(`${options.directory}/AGENTS.md`, "utf8")).toMatch(
      new RegExp(`^# ${options.name} Service Router`, "m")
    );
    expect(tree.read(`${options.directory}/AGENTS.md`, "utf8")).toContain(
      "Native oRPC retains inherited context additively"
    );
    expect(tree.read(`${options.directory}/AGENTS.md`, "utf8")).toMatch(
      /initial operation uses an inline native `\.handler\(\.\.\.\)`/
    );
    expect(tree.read(`${options.directory}/AGENTS.md`, "utf8")).toMatch(
      /import `@habitat-ai\/sdk\/plugins\/server\/effect` once in `src\/service\/impl\.ts`/
    );
    expect(tree.read(`${options.directory}/AGENTS.md`, "utf8")).not.toContain(
      "second Effect terminal"
    );
    expect(tree.read(`${options.directory}/AGENTS.md`, "utf8")).not.toContain(
      "ProcessExecutionRuntime"
    );
  });

  it("adds test diagnostics in an adopted repository and keeps service output at the same path", async () => {
    const tree = createTreeWithEmptyWorkspace({ layout: "apps-libs" });
    writeJson(tree, "nx.json", {});
    writeJson(tree, "package.json", { name: "@fixture/source", private: true });
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });

    await createService(tree, options);

    expect(readJson(tree, `${options.directory}/project.json`).targets).toMatchObject({
      check: { executor: "nx:noop", dependsOn: ["...", "diagnostics:effect"] },
      "diagnostics:effect": {},
    });
    expect(readJson(tree, `${options.directory}/tsconfig.json`)).toMatchObject({
      compilerOptions: {
        rootDir: ".",
        composite: false,
        incremental: false,
        emitDeclarationOnly: false,
        declaration: false,
        declarationMap: false,
        declarationDir: null,
        mapRoot: null,
      },
      include: ["src", "test"],
    });
    expect(readJson(tree, `${options.directory}/tsconfig.build.json`)).toEqual({
      extends: "./tsconfig.json",
      compilerOptions: { declaration: true, noEmit: false, rootDir: "src" },
      include: ["src"],
    });
  });

  it("preserves one scoped name as the project, package, instance, and owner identity", async () => {
    const tree = workspaceTree();
    const scoped = {
      ...options,
      name: "@fixture/jobs-service",
      directory: "domain/jobs-service",
    };

    await createService(tree, scoped);

    expect(readJson(tree, `${scoped.directory}/package.json`)).toMatchObject({
      name: scoped.name,
    });
    expect(readJson(tree, `${scoped.directory}/project.json`)).toMatchObject({
      name: scoped.name,
    });
    expect(tree.read(`${scoped.directory}/habitat.toml`, "utf8")).toContain(
      `id = "${scoped.name}"\nownerProject = "${scoped.name}"`
    );
  });

  it.each(["/services/jobs", "../services/jobs", "services/../jobs", "C:/services/jobs"])(
    "rejects non-relative or traversing directory %s before any write",
    async (directory) => {
      await expectRejectedWithoutWrites({ ...options, directory });
    }
  );

  it.each(["@scope", "@scope/", "Uppercase", "bad package", ".hidden"])(
    "rejects invalid package name %s before any write",
    async (name) => {
      await expectRejectedWithoutWrites({ ...options, name });
    }
  );

  it.each([
    { field: "module", value: "WorkItems" },
    { field: "module", value: "work_items" },
    { field: "operation", value: "ListItems" },
    { field: "operation", value: "list--items" },
  ] as const)("rejects invalid kebab-case $field before any write", async ({ field, value }) => {
    await expectRejectedWithoutWrites({ ...options, [field]: value });
  });

  it.each([
    { field: "module", value: "default" },
    { field: "operation", value: "package" },
    { field: "module", value: "use" },
    { field: "module", value: "middleware" },
    { field: "operation", value: "router" },
    { field: "operation", value: "lazy" },
  ] as const)(
    "rejects strict identifier or oRPC implementer collision $field=$value before any write",
    async ({ field, value }) => {
      await expectRejectedWithoutWrites({ ...options, [field]: value });
    }
  );

  it.each(["config", "deps", "invocation", "provided", "scope"])(
    "rejects reserved service context module %s before any write",
    async (module) => {
      await expectRejectedWithoutWrites({ ...options, module });
    }
  );

  it("rejects a duplicate staged Nx project name before any write", async () => {
    const tree = workspaceTree();
    addProjectConfiguration(tree, options.name, {
      root: "services/existing-jobs",
      targets: {},
    });

    await expectRejectedWithoutWrites(options, tree);
  });

  it("rejects a duplicate staged Nx project root before any write", async () => {
    const tree = workspaceTree();
    addProjectConfiguration(tree, "another-service", {
      root: options.directory,
      targets: {},
    });

    await expectRejectedWithoutWrites({ ...options, name: "unique-jobs-service" }, tree);
  });

  it("rejects an occupied destination before any write", async () => {
    const tree = workspaceTree();
    tree.write(`${options.directory}/README.md`, "occupied\n");

    await expectRejectedWithoutWrites(options, tree);
  });

  it.each(["bun@1.3.14", "bun@1.4.5", "npm@11.0.0"])(
    "rejects unsupported package manager %s before any write",
    async (packageManager) => {
      await expectRejectedWithoutWrites(options, workspaceTree(packageManager));
    }
  );

  it("rejects destinations outside declared workspaces", async () => {
    await expectRejectedWithoutWrites({
      ...options,
      directory: "outside/jobs",
    });
  });
});

function workspaceTree(packageManager = "bun@1.5.0"): Tree {
  const tree = createTreeWithEmptyWorkspace({ layout: "apps-libs" });
  writeJson(tree, "package.json", {
    name: "@proj/source",
    private: true,
    packageManager,
    workspaces: ["apps/*", "domain/*", "services/*"],
    dependencies: {},
    devDependencies: {},
  });
  return tree;
}

async function expectRejectedWithoutWrites(
  rejected: ServiceGeneratorOptions,
  tree = workspaceTree()
): Promise<void> {
  const before = tree.listChanges();

  await expect(createService(tree, rejected)).rejects.toThrow();
  expect(tree.listChanges()).toEqual(before);
}
