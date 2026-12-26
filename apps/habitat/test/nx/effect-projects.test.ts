import "./generated-catalog";
import {
  addProjectConfiguration,
  logger,
  readJson,
  type Tree,
  updateJson,
  writeJson,
} from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it, vi } from "vitest";

import createExample from "../../src/generators/example";
import createService from "../../src/generators/service";
import migrateProjectChecks from "../../src/migrations/0-25-0-project-checks";
import migrateGeneratedPins, {
  migrateGeneratedHabitat27Pins,
  migrateGeneratedHabitat28Pins,
  migrateGeneratedHabitatPins,
} from "../../src/migrations/0-26-0-generated-pins";
import { migrateGeneratedEffectProjects } from "../../src/nx/effect-projects";
import { initializeHabitatBunRepository } from "../../src/nx/repository-preset";
import { emptyPolicy, policyFile, readPolicy } from "../../src/nx/required-policy";
import { habitatConsumerBinding } from "../../src/nx-generators";
import { installedGeneratorVersions } from "../../src/product-version";

const formerVersion = "0.24.0";
const priorVersion = "0.25.0";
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
const provider = "resources/words/providers/dictionary";

async function predecessorProjects(version = formerVersion): Promise<Tree> {
  const tree = createTreeWithEmptyWorkspace({ layout: "apps-libs" });
  writeJson(tree, "nx.json", {});
  writeJson(tree, "package.json", {
    name: "@fixture/source",
    private: true,
    devDependencies: { "@habitat-ai/cli": installedGeneratorVersions().cliVersion },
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

  // With the pre-adoption defaults, the generators retain the 0.24.0 project shape.
  await createExample(tree);
  await createService(tree, jobs);
  for (const root of [...exampleProjects, jobs.directory]) {
    updateJson(tree, `${root}/package.json`, (manifest) => {
      manifest.dependencies["@habitat-ai/sdk"] = version;
      if (root === "apps/greeting" || root === jobs.directory) {
        manifest.dependencies["@habitat-ai/cli"] = version;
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

describe("Effect diagnostics project migration", () => {
  it("upgrades the greeting example and a service at a custom destination once", async () => {
    const tree = await predecessorProjects();
    const providerProject = tree.read(`${provider}/project.json`, "utf8");
    const providerConfig = tree.read(`${provider}/tsconfig.json`, "utf8");
    const roots = [...exampleProjects, jobs.directory];
    const original = roots.map((root) => ({
      root,
      project: readJson(tree, `${root}/project.json`),
      editor: readJson(tree, `${root}/tsconfig.json`),
      build: readJson(tree, `${root}/tsconfig.build.json`),
      manifest: readJson(tree, `${root}/package.json`),
    }));
    const { cliVersion } = installedGeneratorVersions();

    expect(migrateGeneratedEffectProjects(tree, true)).toBe(cliVersion !== formerVersion);
    for (const { root, project, editor, build, manifest } of original) {
      expect(readJson(tree, `${root}/project.json`)).toEqual({
        ...project,
        targets: {
          ...project.targets,
          check: { executor: "nx:noop", dependsOn: ["...", "diagnostics:effect"] },
          "diagnostics:effect": root === "resources/words" ? { inputs: ["...", "providers"] } : {},
        },
      });
      expect(readJson(tree, `${root}/tsconfig.json`)).toEqual({
        ...editor,
        compilerOptions: { ...editor.compilerOptions, rootDir: "." },
        include: [...editor.include, "test"],
      });
      expect(readJson(tree, `${root}/tsconfig.build.json`)).toEqual({
        ...build,
        compilerOptions: { ...build.compilerOptions, rootDir: editor.compilerOptions.rootDir },
        include: editor.include,
      });
      expect(readJson(tree, `${root}/package.json`)).toEqual({
        ...manifest,
        dependencies: {
          ...manifest.dependencies,
          "@habitat-ai/sdk": cliVersion,
          ...(root === "apps/greeting" ? { "@habitat-ai/cli": cliVersion } : {}),
        },
      });
    }
    expect(tree.read(`${provider}/project.json`, "utf8")).toBe(providerProject);
    expect(tree.read(`${provider}/tsconfig.json`, "utf8")).toBe(providerConfig);

    const after = tree.listChanges();
    expect(migrateGeneratedEffectProjects(tree, true)).toBe(false);
    expect(tree.listChanges()).toEqual(after);
  });

  it.each([
    { blueprintVersion: 6, sdk: formerVersion },
    { blueprintVersion: 6, sdk: installedGeneratorVersions().cliVersion },
    { blueprintVersion: 7, sdk: formerVersion },
    { blueprintVersion: 7, sdk: installedGeneratorVersions().cliVersion },
  ])(
    "enrolls a service@$blueprintVersion with SDK $sdk without changing its selected blueprint",
    async ({ blueprintVersion, sdk }) => {
      const tree = await predecessorProjects();
      const root = jobs.directory;
      const selection = `${root}/habitat.toml`;
      const candidate = (tree.read(selection, "utf8") ?? "").replace(
        "blueprintVersion = 5",
        `blueprintVersion = ${blueprintVersion}`
      );
      expect(candidate).toContain(`blueprintVersion = ${blueprintVersion}`);
      tree.write(selection, candidate);
      const pkg = `${root}/package.json`;
      updateJson(tree, pkg, (manifest) => ({
        ...manifest,
        dependencies: { ...manifest.dependencies, "@habitat-ai/sdk": sdk },
      }));
      const before = tree.read(pkg, "utf8");
      const { cliVersion } = installedGeneratorVersions();
      migrateGeneratedEffectProjects(tree, true);
      expect(tree.read(selection, "utf8")).toBe(candidate);
      expect(readJson(tree, pkg).dependencies["@habitat-ai/sdk"]).toBe(cliVersion);
      if (sdk === cliVersion) expect(tree.read(pkg, "utf8")).toBe(before);
      expect(readJson(tree, `${root}/project.json`).targets.check.dependsOn).toEqual([
        "...",
        "diagnostics:effect",
      ]);
      expect(readJson(tree, `${root}/tsconfig.json`).include).toEqual(["src", "test"]);
      const after = tree.listChanges();
      expect(migrateGeneratedEffectProjects(tree, true)).toBe(false);
      expect(tree.listChanges()).toEqual(after);
    }
  );

  it("updates generated SDK pins without opting a consumer into a second checker", async () => {
    const tree = await predecessorProjects();
    const root = jobs.directory;
    const files = ["project.json", "tsconfig.json", "tsconfig.build.json"];
    const before = files.map((file) => tree.read(`${root}/${file}`, "utf8"));
    expect(migrateGeneratedEffectProjects(tree, false)).toBe(true);
    expect(readJson(tree, `${root}/package.json`).dependencies).toMatchObject({
      "@habitat-ai/sdk": installedGeneratorVersions().cliVersion,
      "@habitat-ai/cli": formerVersion,
    });
    expect(files.map((file) => tree.read(`${root}/${file}`, "utf8"))).toEqual(before);
    expect(migrateGeneratedEffectProjects(tree, false)).toBe(false);
  });

  it("keeps custom configs, targets, package ranges, and unrelated projects", async () => {
    const tree = await predecessorProjects();
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      const customEditor = `${jobs.directory}/tsconfig.json`;
      const customProject = "apps/greeting/project.json";
      const customManifest = "plugins/cli/topics/greeting/package.json";
      updateJson(tree, customEditor, (config) => ({ ...config, include: ["src", "scripts"] }));
      updateJson(tree, customProject, (project) => ({
        ...project,
        targets: { ...project.targets, "diagnostics:effect": { command: "custom-diagnostics" } },
      }));
      updateJson(tree, customManifest, (manifest) => ({
        ...manifest,
        dependencies: { ...manifest.dependencies, "@habitat-ai/sdk": "^0.24.0" },
      }));
      addProjectConfiguration(tree, "unrelated", {
        root: "packages/unrelated",
        targets: { check: { executor: "nx:noop" } },
      });
      const untouched = [
        customEditor,
        customProject,
        customManifest,
        `${jobs.directory}/project.json`,
        "apps/greeting/tsconfig.json",
        "plugins/cli/topics/greeting/project.json",
        "packages/unrelated/project.json",
      ].map((path) => ({ path, text: tree.read(path, "utf8") }));

      migrateGeneratedEffectProjects(tree, true);
      expect(readJson(tree, `${jobs.directory}/package.json`).dependencies["@habitat-ai/sdk"]).toBe(
        installedGeneratorVersions().cliVersion
      );

      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/@fixture\/jobs-service.*customized TypeScript configuration/)
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/@example\/greeting-app.*customized Nx configuration/)
      );
      for (const { path, text } of untouched) {
        expect(tree.read(path, "utf8")).toBe(text);
      }
    } finally {
      warn.mockRestore();
    }
  });
});

describe("Generated dependency pin migration", () => {
  it("advances exact pins in selected example projects and services without changing checks", async () => {
    const tree = await predecessorProjects(priorVersion);
    const [app, service, topic, resource] = exampleProjects;
    // Explicitly selected successor blueprints remain eligible for pin upgrades.
    const serviceSelections = [
      { root: service, blueprintVersion: 6 },
      { root: jobs.directory, blueprintVersion: 7 },
    ];
    for (const { root, blueprintVersion } of serviceSelections) {
      const selection = `${root}/habitat.toml`;
      const candidate = tree
        .read(selection, "utf8")!
        .replace("blueprintVersion = 5", `blueprintVersion = ${blueprintVersion}`);
      expect(candidate).toContain(`blueprintVersion = ${blueprintVersion}`);
      tree.write(selection, candidate);
    }
    updateJson(tree, `${service}/project.json`, (project) => ({
      ...project,
      targets: { ...project.targets, check: { command: "custom-check" } },
    }));
    updateJson(tree, "package.json", (manifest) => ({
      ...manifest,
      overrides: { "effect@<4.2.1": "4.2.0" },
      resolutions: { "@unrelated/consumer>effect": "4.1.0" },
    }));
    for (const root of [app, service]) {
      updateJson(tree, `${root}/package.json`, (manifest) => {
        manifest.dependencies.effect = priorEffect;
        return manifest;
      });
    }
    updateJson(tree, `${topic}/package.json`, (manifest) => {
      delete manifest.dependencies.effect;
      return { ...manifest, devDependencies: { effect: priorEffect } };
    });
    updateJson(tree, `${resource}/package.json`, (manifest) => {
      manifest.dependencies.effect = "^4.2.1";
      return manifest;
    });
    const untouched = [
      "package.json",
      "nx.json",
      "tsconfig.base.json",
      ...[...exampleProjects, jobs.directory].flatMap((root) =>
        ["project.json", "tsconfig.json", "tsconfig.build.json", "habitat.toml"].map(
          (file) => `${root}/${file}`
        )
      ),
    ].map((path) => [path, tree.read(path, "utf8")] as const);
    const { cliVersion, effectVersion } = installedGeneratorVersions();

    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    for (const root of [...exampleProjects, jobs.directory]) {
      expect(readJson(tree, `${root}/package.json`).dependencies["@habitat-ai/sdk"]).toBe(
        cliVersion
      );
    }
    expect(readJson(tree, `${app}/package.json`).dependencies).toMatchObject({
      "@habitat-ai/cli": cliVersion,
      effect: effectVersion,
    });
    expect(readJson(tree, `${service}/package.json`).dependencies.effect).toBe(effectVersion);
    expect(readJson(tree, `${topic}/package.json`).devDependencies.effect).toBe(effectVersion);
    expect(readJson(tree, `${resource}/package.json`).dependencies.effect).toBe("^4.2.1");
    expect(readJson(tree, `${jobs.directory}/package.json`).dependencies).toHaveProperty(
      ["@habitat-ai/cli"],
      priorVersion
    );
    expect(readJson(tree, `${jobs.directory}/package.json`).dependencies).not.toHaveProperty(
      "effect"
    );
    for (const [path, original] of untouched) expect(tree.read(path, "utf8")).toBe(original);
    const write = vi.spyOn(tree, "write");
    expect(migrateGeneratedPins(tree)).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });

  it("advances remaining exact pins with an already aligned SDK", async () => {
    const { cliVersion, effectVersion } = installedGeneratorVersions();
    const tree = await predecessorProjects(cliVersion);
    const path = "apps/greeting/package.json";
    updateJson(tree, path, (manifest) => {
      manifest.dependencies["@habitat-ai/cli"] = priorVersion;
      manifest.dependencies.effect = priorEffect;
      return manifest;
    });

    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(readJson(tree, path).dependencies).toMatchObject({
      "@habitat-ai/sdk": cliVersion,
      "@habitat-ai/cli": cliVersion,
      effect: effectVersion,
    });
  });

  it("advances Effect after the 0.25 migration aligns a 0.24 workspace with the installed pair", async () => {
    const tree = await predecessorProjects();
    const path = "apps/greeting/package.json";
    updateJson(tree, path, (manifest) => {
      manifest.dependencies.effect = priorEffect;
      return manifest;
    });
    const { cliVersion, effectVersion } = installedGeneratorVersions();
    expect(migrateGeneratedPins(tree)).toBeUndefined();
    migrateProjectChecks(tree);
    expect(readJson(tree, path).dependencies).toMatchObject({
      "@habitat-ai/sdk": cliVersion,
      "@habitat-ai/cli": cliVersion,
      effect: priorEffect,
    });

    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(readJson(tree, path).dependencies.effect).toBe(effectVersion);
    expect(migrateGeneratedPins(tree)).toBeUndefined();
  });

  it("leaves generated packages untouched when the workspace has no adopted preset", async () => {
    const tree = await predecessorProjects(priorVersion);
    tree.delete("scripts/habitat/project.json");
    const write = vi.spyOn(tree, "write");
    expect(migrateGeneratedPins(tree)).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });

  it("retains custom ranges and requires the matching selection and package to advance pins", async () => {
    const tree = await predecessorProjects(priorVersion);
    const [app, service, topic, resource] = exampleProjects;
    updateJson(tree, `${app}/package.json`, (manifest) => {
      manifest.dependencies["@habitat-ai/cli"] = "^0.25.0";
      return manifest;
    });
    updateJson(tree, `${topic}/package.json`, (manifest) => {
      manifest.dependencies["@habitat-ai/sdk"] = "^0.25.0";
      manifest.dependencies.effect = priorEffect;
      return manifest;
    });
    tree.delete(`${resource}/habitat.toml`);
    updateJson(tree, `${service}/package.json`, (manifest) => {
      manifest.dependencies.effect = priorEffect;
      delete manifest.exports["./client"];
      return manifest;
    });
    addProjectConfiguration(tree, "unrelated", { root: "packages/unrelated" });
    writeJson(tree, "packages/unrelated/package.json", {
      name: "unrelated",
      private: true,
      type: "module",
      dependencies: { "@habitat-ai/sdk": priorVersion, effect: priorEffect },
    });
    const untouched = [topic, resource, service, "packages/unrelated"].map((root) => {
      const path = `${root}/package.json`;
      return [path, tree.read(path, "utf8")] as const;
    });

    expect(migrateGeneratedPins(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(readJson(tree, `${app}/package.json`).dependencies["@habitat-ai/cli"]).toBe("^0.25.0");
    for (const [path, original] of untouched) expect(tree.read(path, "utf8")).toBe(original);
  });
});

it.each([
  {
    previous: "0.27.1",
    earlier: migrateGeneratedHabitatPins,
    migrate: migrateGeneratedHabitat27Pins,
  },
  {
    previous: "0.28.2",
    earlier: migrateGeneratedHabitat27Pins,
    migrate: migrateGeneratedHabitat28Pins,
  },
])(
  "upgrades exact $previous pins without enrolling the workspace or touching custom SDK selectors",
  async ({ previous, earlier, migrate }) => {
    const tree = await predecessorProjects(previous);
    const [app, service] = exampleProjects;
    const sdk = "@habitat-ai/sdk";
    const cli = "@habitat-ai/cli";
    const version = installedGeneratorVersions().cliVersion;
    const custom = service + "/package.json";
    updateJson(tree, custom, (manifest) => {
      manifest.dependencies[sdk] = "^" + previous;
      return manifest;
    });
    const retained = [
      "nx.json",
      "scripts/habitat/project.json",
      "scripts/habitat/required-policy.json",
      custom,
    ];
    const before = retained.map((file) => tree.read(file, "utf8"));
    expect(earlier(tree)).toBeUndefined();
    expect(migrate(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(readJson(tree, app + "/package.json").dependencies).toMatchObject({
      [cli]: version,
      [sdk]: version,
    });
    expect(readJson(tree, jobs.directory + "/package.json").dependencies).toMatchObject({
      [cli]: previous,
      [sdk]: version,
    });
    expect(retained.map((file) => tree.read(file, "utf8"))).toEqual(before);
    expect(migrate(tree)).toBeUndefined();
  }
);

describe("Generated Habitat 0.26 pin migration", () => {
  const previous = "0.26.4";

  it("advances generated package pins across 0.26 patches and retains custom checks and Effect pins", async () => {
    const tree = await predecessorProjects(previous);
    const [app, service, topic, resource] = exampleProjects;
    updateJson(tree, `${service}/project.json`, (project) => ({
      ...project,
      targets: { ...project.targets, check: { command: "custom-check" } },
    }));
    updateJson(tree, `${app}/package.json`, (manifest) => ({
      ...manifest,
      dependencies: { ...manifest.dependencies, effect: priorEffect },
      devDependencies: { ...manifest.devDependencies, effect: priorEffect },
    }));
    updateJson(tree, `${resource}/package.json`, (manifest) => ({
      ...manifest,
      dependencies: { ...manifest.dependencies, "@habitat-ai/sdk": "0.26.0" },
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

    expect(migrateGeneratedPins(tree)).toBeUndefined();
    expect(migrateGeneratedHabitatPins(tree)).toEqual([expect.stringContaining("bun install")]);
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
    expect(migrateGeneratedHabitatPins(tree)).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["^0.26.4", "0.26.4-beta.1", "0.26.4+build", "0.25.0", "0.28.0", undefined])(
    "keeps SDK selector %s and its companion CLI pin",
    async (selector) => {
      const tree = await predecessorProjects(previous);
      const pkg = "apps/greeting/package.json";
      updateJson(tree, pkg, (manifest) => {
        if (selector === undefined) delete manifest.dependencies["@habitat-ai/sdk"];
        else manifest.dependencies["@habitat-ai/sdk"] = selector;
        return manifest;
      });
      const before = tree.read(pkg, "utf8");

      migrateGeneratedHabitatPins(tree);
      expect(tree.read(pkg, "utf8")).toBe(before);
    }
  );

  it.each(["^0.26.4", "0.26.3", undefined])(
    "preserves unmatched greeting CLI selector %s",
    async (selector) => {
      const tree = await predecessorProjects(previous);
      const pkg = "apps/greeting/package.json";
      updateJson(tree, pkg, (manifest) => {
        if (selector === undefined) delete manifest.dependencies["@habitat-ai/cli"];
        else manifest.dependencies["@habitat-ai/cli"] = selector;
        return manifest;
      });

      migrateGeneratedHabitatPins(tree);
      const { dependencies } = readJson(tree, pkg);
      expect(dependencies["@habitat-ai/sdk"]).toBe(installedGeneratorVersions().cliVersion);
      expect(dependencies["@habitat-ai/cli"]).toBe(selector);
    }
  );

  it("requires an adopted preset and a recognized package selection", async () => {
    const tree = await predecessorProjects(previous);
    const project = "scripts/habitat/project.json";
    const adopted = tree.read(project, "utf8")!;
    tree.delete(project);
    const before = tree.listChanges();
    expect(migrateGeneratedHabitatPins(tree)).toBeUndefined();
    expect(tree.listChanges()).toEqual(before);
    tree.write(project, adopted);

    const pkg = "resources/words/package.json";
    const original = tree.read(pkg, "utf8");
    tree.delete("resources/words/habitat.toml");
    expect(migrateGeneratedHabitatPins(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(tree.read(pkg, "utf8")).toBe(original);
  });
});
