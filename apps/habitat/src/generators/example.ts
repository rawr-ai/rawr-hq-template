import { join } from "node:path";
import {
  type GeneratorCallback,
  generateFiles,
  getProjects,
  OverwriteStrategy,
  readJson,
  type Tree,
  updateJson,
} from "@nx/devkit";
import { enableGeneratedEffectProject } from "../nx/effect-projects.js";
import { assertExampleFoundation } from "../nx/repository-preset.js";
import { habitatConsumerBinding } from "../nx-generators.js";
import { cliPackageRoot, installedGeneratorVersions } from "../product-version.js";
import { appendGeneratedPolicy } from "./review-policy.js";
import { assertWorkspaceDestination, stageService } from "./service.js";
import { assertExistingPaths } from "./verified-writes.js";

const service = {
  name: "@example/greeting-service",
  directory: "services/greeting",
  module: "greeting",
  operation: "greet",
};
const packages = [
  service,
  { name: "@example/words", directory: "resources/words" },
  { name: "@example/greeting-topic", directory: "plugins/cli/topics/greeting" },
  { name: "@example/greeting-app", directory: "apps/greeting" },
];
const packageNames = new Set(packages.map(({ name }) => name));
const provider = {
  name: "provider-words-dictionary",
  directory: "resources/words/providers/dictionary",
};

function assertDestinations(tree: Tree): void {
  // The provider lives inside the words package. Its Nx identity is independent.
  for (const { directory } of packages) {
    assertExistingPaths(tree, `${directory}/package.json`);
    if (tree.exists(directory) || tree.children(directory).length > 0) {
      throw new Error(`Cannot generate the greeting example. '${directory}' is occupied.`);
    }
    assertWorkspaceDestination(tree, directory);
  }
  const projects = getProjects(tree);
  // Nx can assign a project name distinct from the package Bun will link.
  const roots = new Set([".", ...[...projects.values()].map((project) => project.root)]);
  for (const root of roots) {
    const file = root === "." ? "package.json" : `${root}/package.json`;
    if (!tree.isFile(file)) continue;
    const { name } = readJson<{ name?: string }>(tree, file);
    if (name && packageNames.has(name)) {
      throw new Error(
        `Cannot generate the greeting example. '${file}' already declares '${name}'.`
      );
    }
  }
  for (const { name, directory } of [...packages, provider]) {
    for (const [owner, project] of projects) {
      if (owner === name || project.root === directory) {
        throw new Error(
          `Cannot generate the greeting example. Nx project '${owner}' at '${project.root}' conflicts with '${name}' at '${directory}'.`
        );
      }
    }
  }
}

/** Generate one runnable greeting through the normal service and application boundaries. */
export default async function createExample(tree: Tree): Promise<GeneratorCallback> {
  assertDestinations(tree);
  const {
    service: dependencies,
    cliVersion,
    effectVersion,
    oclifVersion,
  } = installedGeneratorVersions();
  const orpc = dependencies["@orpc/contract"];
  assertExampleFoundation(tree, habitatConsumerBinding, packageNames, {
    ...dependencies,
    "@habitat-ai/cli": cliVersion,
    "@oclif/core": oclifVersion,
    "@orpc/client": orpc,
    "@orpc/effect": orpc,
    "@orpc/json-schema": orpc,
    "@orpc/openapi": orpc,
    "@orpc/opentelemetry": orpc,
    "@orpc/shared": orpc,
    effect: effectVersion,
  });

  const install = stageService(tree, service);
  const templates = join(cliPackageRoot(), "generators/example");
  generateFiles(
    tree,
    join(templates, "files"),
    ".",
    { cliVersion, sdkVersion: dependencies["@habitat-ai/sdk"], oclifVersion },
    { overwriteStrategy: OverwriteStrategy.ThrowIfExisting }
  );
  // Only customize files just created on this Tree. The destination was empty at entry.
  generateFiles(
    tree,
    join(templates, "service"),
    service.directory,
    {},
    {
      overwriteStrategy: OverwriteStrategy.Overwrite,
    }
  );
  updateJson(tree, `${service.directory}/package.json`, (manifest) => ({
    ...manifest,
    dependencies: {
      ...manifest.dependencies,
      "@example/words": "workspace:*",
      // The managed handle can emit FriendlyClientOptions from this package.
      "@orpc/client": orpc,
      effect: effectVersion,
    },
  }));
  // These packages build through Nx, not through TypeScript project references.
  // Inherited composite builds leave .tsbuildinfo files inside closed owner roots.
  for (const { directory } of packages) {
    updateJson(tree, `${directory}/tsconfig.json`, (config) => ({
      ...config,
      compilerOptions: {
        ...config.compilerOptions,
        composite: false,
        incremental: false,
        declarationMap: false,
        emitDeclarationOnly: false,
      },
    }));
  }
  for (const { directory } of packages.slice(1)) {
    enableGeneratedEffectProject(tree, directory, directory === "resources/words");
  }
  await appendGeneratedPolicy(
    tree,
    packages.map(({ directory }) => directory),
    [provider.directory]
  );
  return install;
}
