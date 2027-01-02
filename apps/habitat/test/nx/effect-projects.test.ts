import "./generated-catalog";
import { readJson, type Tree, updateJson, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import createExample from "../../src/generators/example";
import createService from "../../src/generators/service";
import migrateGeneratedPins from "../../src/migrations/0-29-0-generated-pins";
import { initializeHabitatBunRepository } from "../../src/nx/repository-preset";
import { emptyPolicy, policyFile, readPolicy } from "../../src/nx/required-policy";
import { habitatConsumerBinding } from "../../src/nx-generators";
import { installedGeneratorVersions } from "../../src/product-version";

const previous = "0.28.2";
const priorEffect = "4.2.1";
const jobs = {
  name: "@fixture/jobs-service",
  directory: "domains/jobs",
  module: "work",
  operation: "list",
};
const exampleProjects = [
  "apps/greeting",
  "services/greeting",
  "plugins/cli/topics/greeting",
  "resources/words",
];

async function predecessorProjects(): Promise<Tree> {
  const tree = createTreeWithEmptyWorkspace({ layout: "apps-libs" });
  writeJson(tree, "nx.json", {});
  writeJson(tree, "package.json", {
    name: "@fixture/source",
    private: true,
    devDependencies: {
      "@habitat-ai/cli": installedGeneratorVersions().cliVersion,
      "@habitat-ai/sdk": installedGeneratorVersions().cliVersion,
    },
  });
  initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
  const currentNx = readJson(tree, "nx.json");
  updateJson(tree, "nx.json", (nx) => {
    delete nx.targetDefaults["diagnostics:effect"];
    return nx;
  });
  updateJson(tree, "package.json", (manifest) => ({
    ...manifest,
    workspaces: [...manifest.workspaces, "domains/*"],
  }));

  await createExample(tree);
  // Reproduce the app and topic selections shipped by the 0.28.2 example.
  for (const file of ["apps/greeting/habitat.toml", "plugins/cli/topics/greeting/habitat.toml"]) {
    const selection = tree.read(file, "utf8")!;
    tree.write(file, selection.replace("blueprintVersion = 3", "blueprintVersion = 2"));
  }
  await createService(tree, jobs);
  // Reconstruct the predecessor service selection independently of today's generator.
  for (const root of [exampleProjects[1], jobs.directory]) {
    const file = `${root}/habitat.toml`;
    tree.write(
      file,
      tree.read(file, "utf8")!.replace("blueprintVersion = 12", "blueprintVersion = 5")
    );
  }
  for (const root of [...exampleProjects, jobs.directory]) {
    updateJson(tree, `${root}/package.json`, (manifest) => {
      manifest.dependencies["@habitat-ai/sdk"] = previous;
      if (root === "apps/greeting" || root === jobs.directory) {
        manifest.dependencies["@habitat-ai/cli"] = previous;
      }
      return manifest;
    });
  }
  writeJson(tree, "nx.json", currentNx);
  return tree;
}

it("preserves prior task choices and appends only missing service checks", async () => {
  const tree = await predecessorProjects();
  const prior = readPolicy(tree.read(policyFile, "utf8"));
  expect(prior.requiredTargets).toEqual(
    [
      "@example/greeting-service",
      "@example/words",
      "@example/greeting-topic",
      "@example/greeting-app",
      jobs.name,
    ].map((project) => ({ project, target: "typecheck" }))
  );
  const project = "@fixture/new-service";
  const options = { ...jobs, name: project, directory: "domains/new" };
  const requiredTargets = [...(prior.requiredTargets ?? []), { project, target: "typecheck" }];
  writeJson(tree, policyFile, { ...prior, requiredTargets });
  await createService(tree, options);
  expect(readPolicy(tree.read(policyFile, "utf8")).requiredTargets).toEqual([
    ...requiredTargets,
    { project, preset: "diagnostics:effect" },
  ]);
});

it("refuses to replace an authored diagnostics requirement before writing policy", async () => {
  const tree = await predecessorProjects();
  const project = "@fixture/new-service";
  writeJson(tree, policyFile, {
    ...emptyPolicy,
    requiredTargets: [{ project, target: "diagnostics:effect" }],
  });
  const before = tree.read(policyFile, "utf8");
  await expect(
    createService(tree, { ...jobs, name: project, directory: "domains/new" })
  ).rejects.toThrow(/authored diagnostics:effect/);
  expect(tree.read(policyFile, "utf8")).toBe(before);
});

describe("Generated Habitat 0.28.2 pin migration", () => {
  it("reads each root catalog selector in its own dependency section before migrating", async () => {
    vi.stubEnv("npm_config_user_agent", "bun/1.5.0");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const tree = await predecessorProjects();
    const { cliVersion } = installedGeneratorVersions();
    updateJson(tree, "package.json", (manifest) => ({
      ...manifest,
      dependencies: { "@habitat-ai/cli": "catalog:", "@habitat-ai/sdk": "catalog:tools" },
      devDependencies: { ...manifest.devDependencies, "@habitat-ai/sdk": "catalog:old" },
      catalog: { "@habitat-ai/cli": cliVersion },
      catalogs: { tools: { "@habitat-ai/sdk": cliVersion }, old: { "@habitat-ai/sdk": previous } },
    }));
    const before = tree.listChanges();
    expect(() => migrateGeneratedPins(tree)).toThrow(/sdk@catalog:old.*0\.28\.2/);
    expect(tree.listChanges()).toEqual(before);

    updateJson(tree, "package.json", (manifest) => {
      manifest.devDependencies["@habitat-ai/sdk"] = "catalog:tools";
      return manifest;
    });
    const root = tree.read("package.json", "utf8");
    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(tree.read("package.json", "utf8")).toBe(root);
    expect(readJson(tree, "apps/greeting/package.json").dependencies["@habitat-ai/sdk"]).toBe(
      cliVersion
    );
  });

  it("advances generated package pins and retains custom checks and Effect pins", async () => {
    const tree = await predecessorProjects();
    const [app, service, topic] = exampleProjects;
    for (const [root, version] of [
      [service, 6],
      [jobs.directory, 7],
    ] as const) {
      const file = `${root}/habitat.toml`;
      const selection = tree.read(file, "utf8")!;
      tree.write(file, selection.replace("blueprintVersion = 5", `blueprintVersion = ${version}`));
    }
    updateJson(tree, `${service}/project.json`, (project) => ({
      ...project,
      targets: { ...project.targets, check: { command: "custom-check" } },
    }));
    updateJson(tree, `${app}/package.json`, (manifest) => ({
      ...manifest,
      dependencies: { ...manifest.dependencies, effect: priorEffect },
      devDependencies: { ...manifest.devDependencies, effect: priorEffect },
    }));
    updateJson(tree, `${topic}/package.json`, (manifest) => ({
      ...manifest,
      dependencies: { ...manifest.dependencies, effect: "^4.2.1" },
    }));
    const roots = [...exampleProjects, jobs.directory];
    const unchanged = [
      "package.json",
      "nx.json",
      ...roots.flatMap((root) =>
        ["project.json", "tsconfig.json", "tsconfig.build.json", "habitat.toml"].map(
          (file) => `${root}/${file}`
        )
      ),
    ].map((path) => [path, tree.read(path, "utf8")] as const);
    const manifests = roots.map((root) => readJson(tree, `${root}/package.json`));
    const { cliVersion } = installedGeneratorVersions();

    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    for (const [index, root] of roots.entries()) {
      expect(readJson(tree, `${root}/package.json`)).toEqual({
        ...manifests[index],
        dependencies: {
          ...manifests[index].dependencies,
          "@habitat-ai/sdk": cliVersion,
          ...(root === app && { "@habitat-ai/cli": cliVersion }),
        },
      });
    }
    for (const [path, original] of unchanged) expect(tree.read(path, "utf8")).toBe(original);
    const write = vi.spyOn(tree, "write");
    expect(migrateGeneratedPins(tree)).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["^0.28.2", "0.28.2-beta.1", "0.28.2+build", "0.27.1", "0.28.1", undefined])(
    "keeps SDK selector %s and its companion CLI pin",
    async (selector) => {
      const tree = await predecessorProjects();
      const pkg = "apps/greeting/package.json";
      updateJson(tree, pkg, (manifest) => {
        if (selector === undefined) delete manifest.dependencies["@habitat-ai/sdk"];
        else manifest.dependencies["@habitat-ai/sdk"] = selector;
        return manifest;
      });
      const before = tree.read(pkg, "utf8");

      migrateGeneratedPins(tree);
      expect(tree.read(pkg, "utf8")).toBe(before);
    }
  );

  it.each(["^0.28.2", "0.28.1", undefined])(
    "preserves unmatched greeting CLI selector %s",
    async (selector) => {
      const tree = await predecessorProjects();
      const pkg = "apps/greeting/package.json";
      updateJson(tree, pkg, (manifest) => {
        if (selector === undefined) delete manifest.dependencies["@habitat-ai/cli"];
        else manifest.dependencies["@habitat-ai/cli"] = selector;
        return manifest;
      });

      migrateGeneratedPins(tree);
      const { dependencies } = readJson(tree, pkg);
      expect(dependencies["@habitat-ai/sdk"]).toBe(installedGeneratorVersions().cliVersion);
      expect(dependencies["@habitat-ai/cli"]).toBe(selector);
    }
  );

  it.each([
    { packageManager: "bun@1.4.5", error: "bun@1.5.0" },
    { devDependencies: { "bun-types": "1.4.5" }, error: "bun-types" },
    {
      devDependencies: { nx: "24.1.1" },
      error: /migrations\.json.*bunx nx migrate nx@24\.2\.1.*restore/,
    },
    { devDependencies: { "@habitat-ai/cli": previous }, error: "@habitat-ai/cli" },
    { devDependencies: { "@habitat-ai/sdk": previous }, error: "@habitat-ai/sdk" },
    { overrides: { "@habitat-ai/sdk": previous }, error: "overrides" },
    { overrides: { "@habitat-ai/cli": { "@habitat-ai/sdk": previous } }, error: "overrides" },
    { resolutions: { "@example/greeting-app/@habitat-ai/sdk": previous }, error: "resolutions" },
  ])(
    "rejects a root conflict in $error before writing any package",
    async ({ error, ...change }) => {
      const tree = await predecessorProjects();
      updateJson(tree, "package.json", (manifest) => ({
        ...manifest,
        ...change,
        devDependencies: {
          ...manifest.devDependencies,
          ...("devDependencies" in change && change.devDependencies),
        },
      }));
      const write = vi.spyOn(tree, "write");
      expect(() => migrateGeneratedPins(tree)).toThrow(error);
      expect(write).not.toHaveBeenCalled();
    }
  );

  it("checks the adopted root even after the generated pins converge", async () => {
    const tree = await predecessorProjects();
    migrateGeneratedPins(tree);
    updateJson(tree, "package.json", (manifest) => ({ ...manifest, packageManager: "bun@1.4.5" }));
    expect(() => migrateGeneratedPins(tree)).toThrow("bun@1.5.0");
  });

  it("requires an adopted preset and a recognized package selection", async () => {
    const tree = await predecessorProjects();
    const project = "scripts/habitat/project.json";
    const adopted = tree.read(project, "utf8")!;
    tree.delete(project);
    const before = tree.listChanges();
    expect(migrateGeneratedPins(tree)).toBeUndefined();
    expect(tree.listChanges()).toEqual(before);
    tree.write(project, adopted);

    const pkg = "resources/words/package.json";
    const original = tree.read(pkg, "utf8");
    tree.delete("resources/words/habitat.toml");
    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(tree.read(pkg, "utf8")).toBe(original);
  });
});
