import type { Client as HabitatClient } from "@habitat-ai/catalog-service/client";
import type { CreateNodesFunction, CreateNodesResultArray } from "@nx/devkit";
import { describe, expect, it, vi } from "vitest";
import { createHabitatNxPlugin, type PolicyRuntime } from "../../src/nx/projection";

type ResolveCatalogResult = Awaited<ReturnType<HabitatClient["catalog"]["resolve"]>>;
type FixtureClientForWorkspace = (root: string) =>
  | {
      readonly catalog: Pick<HabitatClient["catalog"], "resolve">;
    }
  | Promise<{ readonly catalog: Pick<HabitatClient["catalog"], "resolve"> }>;
type ResolvedCatalog = Extract<ResolveCatalogResult, { _tag: "Resolved" }>["catalog"];
type ResolvedApplication = ResolvedCatalog["applications"][number];
type ResolvedGritApplication = ResolvedApplication & {
  readonly runner: Extract<ResolvedApplication["runner"], { name: "grit" }>;
};
type ResolvedInstance = ResolvedCatalog["instances"][number];
type CompatibilityCatalog = ResolvedCatalog["compatibility"];
type CompatibilityRule = CompatibilityCatalog["rules"][number];

const provenance: ResolvedApplication["provenance"] = {
  kind: "local",
  authorityRoot: "/workspace/.habitat",
  relativePath: ".habitat/blueprints/service/blueprint.toml",
};

const serviceInstance: ResolvedInstance = {
  id: "service-a",
  ownerProject: "service-a",
  blueprint: "service",
  blueprintVersion: 1,
  manifestPath: "services/a/habitat.toml",
  roots: [{ id: "project", required: true, kind: "directory", path: "services/a" }],
  selections: [],
};

const pluginInstance: ResolvedInstance = {
  id: "@scope/plugin-b",
  ownerProject: "plugin-b",
  blueprint: "plugin",
  blueprintVersion: 1,
  manifestPath: "plugins/b/habitat.toml",
  roots: [{ id: "project", required: true, kind: "directory", path: "plugins/b" }],
  selections: [],
};

const gritApplication: ResolvedGritApplication = {
  ownerProject: "service-a",
  instanceId: "service-a",
  blueprint: "service",
  blueprintVersion: 1,
  ruleId: "source-law",
  manifestPath: "services/a/habitat.toml",
  lane: "enforced",
  message: "Service source must satisfy its law.",
  remediate: null,
  provenance,
  runner: {
    name: "grit",
    pattern: {
      provenance,
      relativePath: ".habitat/blueprints/service/source-law/pattern.md",
      absolutePath: "/workspace/.habitat/blueprints/service/source-law/pattern.md",
    },
    patternName: "source_law",
    acquisition: {
      kind: "check",
      entries: [
        {
          source: { kind: "root-role", id: "project" },
          kind: "directory",
          path: "services/a/src",
        },
      ],
    },
  },
};

const successorProvenance: ResolvedApplication["provenance"] = {
  ...provenance,
  relativePath: ".habitat/blueprints/service/versions/2/blueprint.toml",
};

const successorInstance: ResolvedInstance = {
  id: "service-v2",
  ownerProject: "service-v2",
  blueprint: "service",
  blueprintVersion: 2,
  manifestPath: "services/v2/habitat.toml",
  roots: [{ id: "project", required: true, kind: "directory", path: "services/v2" }],
  selections: [],
};

const successorApplication: ResolvedGritApplication = {
  ...gritApplication,
  ownerProject: "service-v2",
  instanceId: "service-v2",
  blueprintVersion: 2,
  ruleId: "source-law-v2",
  manifestPath: "services/v2/habitat.toml",
  provenance: successorProvenance,
  runner: {
    ...gritApplication.runner,
    pattern: {
      provenance: successorProvenance,
      relativePath: ".habitat/blueprints/service/versions/2/source-law/pattern.md",
      absolutePath: "/workspace/.habitat/blueprints/service/versions/2/source-law/pattern.md",
    },
    patternName: "source_law_v2",
    acquisition: {
      kind: "check",
      entries: [
        {
          source: { kind: "root-role", id: "project" },
          kind: "directory",
          path: "services/v2/src",
        },
      ],
    },
  },
};

const rootPatternApplication: ResolvedGritApplication = {
  ...gritApplication,
  ruleId: "root-pattern-law",
  runner: {
    ...gritApplication.runner,
    acquisition: {
      kind: "check",
      entries: [
        {
          source: { kind: "root-pattern", id: "project", pattern: "package.json" },
          kind: "file",
          path: "services/a/package.json",
        },
        {
          source: { kind: "root-pattern", id: "project", pattern: "src/**/*.ts" },
          kind: "file",
          path: "services/a/src/**/*.ts",
        },
      ],
    },
  },
};

const structureApplication: ResolvedApplication = {
  ownerProject: "plugin-b",
  instanceId: "@scope/plugin-b",
  blueprint: "plugin",
  blueprintVersion: 1,
  ruleId: "plugin-structure",
  manifestPath: "plugins/b/habitat.toml",
  lane: "enforced",
  message: "Plugin structure must remain closed.",
  remediate: "Restore the plugin structure.",
  provenance: { ...provenance, relativePath: ".habitat/blueprints/plugin/blueprint.toml" },
  runner: {
    name: "habitat",
    mode: "structure",
    structure: {
      provenance,
      relativePath: ".habitat/blueprints/plugin/structure.toml",
      absolutePath: "/workspace/.habitat/blueprints/plugin/structure.toml",
    },
    rootBindings: [
      {
        rootRole: "project",
        required: true,
        kind: "directory",
        path: "plugins/b",
      },
      {
        rootRole: "manifest",
        required: true,
        kind: "file",
        path: "plugins/b/habitat.toml",
      },
    ],
  },
};

const policyPackProvenance: Extract<ResolvedApplication["provenance"], { kind: "policy-pack" }> = {
  kind: "policy-pack",
  packageName: "@habitat-ai/sdk",
  packageVersion: "0.5.0",
  packageRoot: "/workspace/node_modules/@habitat-ai/sdk",
  packageRelativePath: "dist/blueprints/package/blueprint.toml",
};

const packagedInstance: ResolvedInstance = {
  id: "installed-package",
  ownerProject: "@fixture/package",
  blueprint: "package",
  blueprintVersion: 1,
  manifestPath: "packages/example/habitat.toml",
  roots: [{ id: "project", required: true, kind: "directory", path: "packages/example" }],
  selections: [],
};

const packagedStructureApplication: ResolvedApplication = {
  ownerProject: "@fixture/package",
  instanceId: "installed-package",
  blueprint: "package",
  blueprintVersion: 1,
  ruleId: "package_v1_structure",
  manifestPath: "packages/example/habitat.toml",
  lane: "enforced",
  message: "Package projects must preserve the closed reusable-support shell.",
  remediate: "Restore the package project shell.",
  provenance: policyPackProvenance,
  runner: {
    name: "habitat",
    mode: "structure",
    structure: {
      provenance: {
        ...policyPackProvenance,
        packageRelativePath: "dist/blueprints/package/structure.toml",
      },
      relativePath: "dist/blueprints/package/structure.toml",
      absolutePath:
        "/workspace/node_modules/@habitat-ai/sdk/dist/blueprints/package/structure.toml",
    },
    rootBindings: [
      {
        rootRole: "project",
        required: true,
        kind: "directory",
        path: "packages/example",
      },
    ],
  },
};

const compatibilityProvenance: CompatibilityRule["provenance"] = {
  kind: "local",
  authorityRoot: "/workspace",
  relativePath: ".habitat/blueprints/legacy/source-compat/rule.json",
};

const gritCompatibilityRule: CompatibilityRule = {
  ruleId: "source-compat",
  ownerProject: "service-a",
  manifestPath: ".habitat/blueprints/legacy/source-compat/rule.json",
  lane: "enforced",
  message: "Legacy service source must satisfy its law.",
  remediate: "Restore the legacy source law.",
  provenance: compatibilityProvenance,
  coveragePatterns: ["services/a/src/**/*.ts", "services/a/package.json"],
  baseline: {
    provenance: compatibilityProvenance,
    relativePath: ".habitat/blueprints/legacy/source-compat/baseline.json",
    absolutePath: "/workspace/.habitat/blueprints/legacy/source-compat/baseline.json",
  },
  runner: {
    name: "grit",
    pattern: {
      provenance: compatibilityProvenance,
      relativePath: ".habitat/blueprints/legacy/source-compat/pattern.md",
      absolutePath: "/workspace/.habitat/blueprints/legacy/source-compat/pattern.md",
    },
    patternName: "source_compat",
    acquisition: {
      kind: "check",
      entries: [{ kind: "directory", path: "services/a" }],
    },
  },
};

const structureCompatibilityRule: CompatibilityRule = {
  ruleId: "plugin-compat",
  ownerProject: "plugin-b",
  manifestPath: ".habitat/blueprints/legacy/(plugin-compat)/rule.json",
  lane: "enforced",
  message: "Legacy plugin structure must remain closed.",
  remediate: "Restore the legacy plugin structure.",
  provenance: {
    ...compatibilityProvenance,
    relativePath: ".habitat/blueprints/legacy/(plugin-compat)/rule.json",
  },
  coveragePatterns: ["plugins/b/**/*.ts"],
  baseline: {
    provenance: compatibilityProvenance,
    relativePath: ".habitat/blueprints/legacy/plugin-compat/baseline.json",
    absolutePath: "/workspace/.habitat/blueprints/legacy/plugin-compat/baseline.json",
  },
  runner: {
    name: "habitat",
    mode: "structure",
    structure: {
      provenance: compatibilityProvenance,
      relativePath: ".habitat/blueprints/legacy/plugin-compat/structure.toml",
      absolutePath: "/workspace/.habitat/blueprints/legacy/plugin-compat/structure.toml",
    },
  },
};

const compatibilityConfigFiles = [
  ".habitat/index.json",
  gritCompatibilityRule.manifestPath,
  structureCompatibilityRule.manifestPath,
];

function compatibilityCatalog(
  rules: CompatibilityRule[] = [gritCompatibilityRule, structureCompatibilityRule],
  ownerRoots: CompatibilityCatalog["ownerRoots"] = {
    "plugin-b": "plugins/b",
    "service-a": "services/a",
  }
): CompatibilityCatalog {
  return { schemaVersion: 2, ownerRoots, rules };
}

const configFiles = [
  ".habitat/blueprints/plugin/blueprint.toml",
  ".habitat/blueprints/service/blueprint.toml",
  "plugins/b/habitat.toml",
  "services/a/habitat.toml",
];

function resolvedCatalog(
  applications: ResolvedApplication[] = [gritApplication, structureApplication],
  instances: ResolvedInstance[] = [serviceInstance, pluginInstance],
  compatibility: CompatibilityCatalog = compatibilityCatalog([], {})
): ResolveCatalogResult {
  return {
    _tag: "Resolved",
    catalog: {
      schemaVersion: 3,
      policyPack: {
        name: "@habitat-ai/sdk",
        version: "0.3.1",
        protocolVersion: 2,
        blueprints: [],
      },
      blueprints: [],
      instances,
      applications,
      compatibility,
    },
  };
}

const configuredInputs: PolicyRuntime["inputs"] = [
  { externalDependencies: ["@habitat-ai/cli"] },
  "{workspaceRoot}/bun.lock",
  "{workspaceRoot}/package.json",
  { env: "HABITAT_COMMAND_TIMEOUT_MS" },
  { env: "NX_WORKSPACE_ROOT_PATH" },
];
const guard = { runtime: expect.stringContaining("HABITAT_NX_BATCH_") };
const runtimeInputs = [guard, ...configuredInputs];
function fileset(path: string) {
  return { fileset: `{workspaceRoot}/${path}` };
}

function policyInputs(...paths: string[]) {
  return [
    "**/habitat.toml",
    ".habitat/**/rule.json",
    ".habitat/blueprints/*/blueprint.toml",
    ".habitat/blueprints/*/versions/*/blueprint.toml",
    ".habitat/index.json",
    ...paths,
  ]
    .sort()
    .map(fileset);
}

const gritInput = { env: "HABITAT/grit" };
function localFile(path: string) {
  return { fileset: `{workspaceRoot}/${path}`, includeIgnored: true };
}

function subjectInput(selection: object) {
  const token = Buffer.from(JSON.stringify(selection)).toString("hex");
  return { env: `HABITAT/subject/${token}` };
}

function createHandler(
  clientForWorkspace: FixtureClientForWorkspace
): CreateNodesFunction<undefined> {
  const plugin = createHabitatNxPlugin({
    resolveForWorkspace: async (root) => (await clientForWorkspace(root)).catalog.resolve({}),
    runtimeInputs: () => ({ inputs: configuredInputs, cache: true }),
  });
  expect("name" in plugin).toBe(false);
  expect(plugin.createNodes[0]).toBe(
    "{.habitat/blueprints/*/blueprint.toml,.habitat/blueprints/*/versions/*/blueprint.toml,.habitat/index.json,.habitat/**/rule.json,**/habitat.toml,scripts/habitat/required-policy.json}"
  );
  return plugin.createNodes[1];
}

function projectMap(result: CreateNodesResultArray) {
  return Object.fromEntries(
    result.flatMap(([, projected]) => Object.entries(projected.projects ?? {}))
  );
}

describe("Habitat Nx projection", () => {
  it.each([true, false])(
    "keeps declared lock readers separate from runtime inputs (cache %s)",
    async (cache) => {
      const json = "{workspaceRoot}/bun.lock";
      const projected = { json, excludeFields: ["workspaces"] };
      const importer = { json, fields: ["workspaces."] };
      const patch = localFile("sdk.patch");
      const rule = { ...structureCompatibilityRule, coveragePatterns: ["bun.lock"] };
      const runtimeInputs = vi.fn(
        (): PolicyRuntime => ({ inputs: [projected, importer, patch], cache })
      );
      const [, createNodes] = createHabitatNxPlugin({
        resolveForWorkspace: () =>
          resolvedCatalog([], [], compatibilityCatalog([rule, gritCompatibilityRule])),
        runtimeInputs,
      }).createNodes;
      const projects = projectMap(
        await createNodes(compatibilityConfigFiles, undefined, {
          workspaceRoot: "/workspace",
          nxJsonConfiguration: {},
        })
      );
      expect(runtimeInputs).toHaveBeenCalledExactlyOnceWith("/workspace", {});
      for (const [root, leaf] of [
        ["plugins/b", "habitat:rule:plugin-compat"],
        ["services/a", `habitat:rule:${gritCompatibilityRule.ruleId}`],
      ] as const) {
        for (const name of [leaf, "check:policy"]) {
          const target = projects[root]?.targets?.[name];
          expect(target?.cache).toBe(cache);
          expect(target?.inputs).toEqual(expect.arrayContaining([projected, importer, patch]));
          if (root === "plugins/b") expect(target?.inputs).toContainEqual(fileset("bun.lock"));
          else expect(target?.inputs).not.toContainEqual(fileset("bun.lock"));
        }
      }
    }
  );

  it("limits fresh execution to direct Grit directories and their owners", async () => {
    const resolve = vi.fn(async () => resolvedCatalog());
    const clientForWorkspace = vi.fn(() => ({ catalog: { resolve } }));
    const createNodes = createHandler(clientForWorkspace);

    const first = await createNodes([...configFiles].reverse(), undefined, {
      workspaceRoot: "/first/workspace",
      nxJsonConfiguration: {},
    });
    const second = await createNodes(configFiles, undefined, {
      workspaceRoot: "/second/workspace",
      nxJsonConfiguration: {},
    });

    expect(first).toEqual(second);
    expect(JSON.stringify(first)).not.toContain("/workspace");
    expect(first.map(([source]) => source)).toEqual([
      "plugins/b/habitat.toml",
      "services/a/habitat.toml",
    ]);
    expect(clientForWorkspace.mock.calls).toEqual([["/first/workspace"], ["/second/workspace"]]);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve).toHaveBeenNthCalledWith(1, {});
    expect(resolve).toHaveBeenNthCalledWith(2, {});

    const projects = projectMap(first);
    expect(projects["services/a"]?.name).toBeUndefined();
    const serviceTargets = projects["services/a"]?.targets;
    expect(Object.keys(serviceTargets ?? {})).toEqual([
      "check:policy",
      "habitat:application:service-a:source-law",
    ]);
    const serviceLeaf = serviceTargets?.["habitat:application:service-a:source-law"];
    expect(serviceLeaf).toMatchObject({
      command: "habitat check --instance service-a --rule source-law",
      cache: false,
      parallelism: false,
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
    });
    expect(serviceLeaf?.command).not.toContain("nx");
    expect(serviceLeaf?.inputs).toEqual([
      guard,
      { externalDependencies: ["@habitat-ai/cli"] },
      "{workspaceRoot}/bun.lock",
      "{workspaceRoot}/package.json",
      { env: "HABITAT_COMMAND_TIMEOUT_MS" },
      { env: "NX_WORKSPACE_ROOT_PATH" },
      gritInput,
      ...policyInputs("services/a/src", "services/a/src/**/*"),
      localFile(".habitat/blueprints/service/blueprint.toml"),
      localFile(".habitat/blueprints/service/source-law/pattern.md"),
    ]);
    expect(serviceLeaf?.inputs).not.toContainEqual(
      localFile(".habitat/blueprints/plugin/structure.toml")
    );
    expect(serviceTargets?.["check:policy"]).toEqual({
      command: "habitat check --owner service-a",
      cache: false,
      parallelism: false,
      inputs: serviceLeaf?.inputs,
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
      metadata: { description: "Check resolved Habitat applications owned by service-a" },
    });

    const pluginTargets = projects["plugins/b"]?.targets;
    const structureLeaf = pluginTargets?.["habitat:application:@scope/plugin-b:plugin-structure"];
    expect(structureLeaf?.inputs).toEqual([
      guard,
      { externalDependencies: ["@habitat-ai/cli"] },
      "{workspaceRoot}/bun.lock",
      "{workspaceRoot}/package.json",
      { env: "HABITAT_COMMAND_TIMEOUT_MS" },
      { env: "NX_WORKSPACE_ROOT_PATH" },
      ...policyInputs("plugins/b", "plugins/b/**/*", "plugins/b/habitat.toml"),
      localFile(".habitat/blueprints/plugin/blueprint.toml"),
      localFile(".habitat/blueprints/plugin/structure.toml"),
      subjectInput({ instance: "@scope/plugin-b", rule: "plugin-structure" }),
    ]);
    expect(pluginTargets?.["check:policy"]).toMatchObject({
      cache: true,
      inputs: [...(structureLeaf?.inputs ?? []).slice(0, -1), subjectInput({ owner: "plugin-b" })],
    });
  });

  it("hashes a successor definition locator and its exact local runner asset", async () => {
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () => resolvedCatalog([successorApplication], [successorInstance]),
      },
    }));

    const result = await createNodes(
      [".habitat/blueprints/service/versions/2/blueprint.toml", successorInstance.manifestPath],
      undefined,
      { workspaceRoot: "/workspace", nxJsonConfiguration: {} }
    );
    const inputs =
      projectMap(result)["services/v2"]?.targets?.["habitat:application:service-v2:source-law-v2"]
        ?.inputs;

    expect(inputs).toEqual([
      ...runtimeInputs,
      gritInput,
      ...policyInputs("services/v2/src", "services/v2/src/**/*"),
      localFile(".habitat/blueprints/service/versions/2/blueprint.toml"),
      localFile(".habitat/blueprints/service/versions/2/source-law/pattern.md"),
    ]);
  });

  it("hashes package authority through public dependencies without projecting package assets", async () => {
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog(
            [gritApplication, packagedStructureApplication],
            [serviceInstance, packagedInstance]
          ),
      },
    }));

    const result = await createNodes(
      [
        ".habitat/blueprints/service/blueprint.toml",
        serviceInstance.manifestPath,
        packagedInstance.manifestPath,
      ],
      undefined,
      { workspaceRoot: "/workspace", nxJsonConfiguration: {} }
    );
    const projects = projectMap(result);
    const localInputs =
      projects["services/a"]?.targets?.["habitat:application:service-a:source-law"]?.inputs;
    const packageInputs =
      projects["packages/example"]?.targets?.[
        "habitat:application:installed-package:package_v1_structure"
      ]?.inputs;

    expect(localInputs).toContainEqual(
      localFile(".habitat/blueprints/service/source-law/pattern.md")
    );
    expect(packageInputs).toEqual([
      ...runtimeInputs,
      ...policyInputs("packages/example", "packages/example/**/*"),
      subjectInput({ instance: "installed-package", rule: "package_v1_structure" }),
    ]);
    expect(packageInputs).not.toContainEqual(localFile("dist/blueprints/package/structure.toml"));
    expect(JSON.stringify(projects["packages/example"])).not.toContain(
      policyPackProvenance.packageRoot
    );
  });

  it("escapes direct Grit directories and structure bindings on the rule and owner", async () => {
    if (structureApplication.runner.name !== "habitat") throw new Error("Expected structure.");
    const directory = "apps/(a)";
    const direct: ResolvedGritApplication = {
      ...gritApplication,
      runner: {
        ...gritApplication.runner,
        acquisition: {
          kind: "check",
          entries: [
            { source: { kind: "root-role", id: "project" }, kind: "directory", path: directory },
          ],
        },
      },
    };
    const structure: ResolvedApplication = {
      ...structureApplication,
      runner: {
        ...structureApplication.runner,
        rootBindings: [
          { rootRole: "project", required: true, kind: "directory", path: directory },
          { rootRole: "manifest", required: true, kind: "file", path: "apps/(a)/habitat.toml" },
        ],
      },
    };
    const createNodes = createHandler(() => ({
      catalog: { resolve: async () => resolvedCatalog([direct, structure]) },
    }));
    const projects = projectMap(
      await createNodes(configFiles, undefined, {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {},
      })
    );
    for (const [root, application] of [
      ["services/a", direct],
      ["plugins/b", structure],
    ] as const) {
      const targets = projects[root]?.targets;
      for (const name of [
        `habitat:application:${application.instanceId}:${application.ruleId}`,
        "check:policy",
      ]) {
        const inputs = targets?.[name]?.inputs;
        expect(inputs).toContainEqual(fileset("apps/\\(a\\)"));
        expect(inputs).toContainEqual(fileset("apps/\\(a\\)/**/*"));
        if (application === structure)
          expect(inputs).toContainEqual(fileset("apps/\\(a\\)/habitat.toml"));
      }
    }
  });

  it("projects automatically bound root patterns exactly without manifest member configuration", async () => {
    expect(serviceInstance.selections).toEqual([]);
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () => resolvedCatalog([rootPatternApplication], [serviceInstance]),
      },
    }));

    const result = await createNodes(configFiles, undefined, {
      workspaceRoot: "/workspace",
      nxJsonConfiguration: {},
    });
    const targets = projectMap(result)["services/a"]?.targets;
    const leaf = targets?.["habitat:application:service-a:root-pattern-law"];

    expect(leaf).toMatchObject({
      command: "habitat check --instance service-a --rule root-pattern-law",
      cache: true,
      parallelism: false,
    });
    expect(leaf?.inputs).toEqual([
      ...runtimeInputs,
      gritInput,
      ...policyInputs("services/a/package.json", "services/a/src/**/*.ts"),
      localFile(".habitat/blueprints/service/blueprint.toml"),
      localFile(".habitat/blueprints/service/source-law/pattern.md"),
      subjectInput({ instance: "service-a", rule: "root-pattern-law" }),
    ]);
    expect(leaf?.inputs).not.toContainEqual(fileset("services/a"));
    expect(leaf?.inputs).not.toContainEqual(fileset("services/a/**/*"));
    expect(leaf?.inputs).not.toContainEqual(fileset("**/*"));
    expect(targets?.["check:policy"]?.inputs).toEqual([
      ...(leaf?.inputs ?? []).slice(0, -1),
      subjectInput({ owner: "service-a" }),
    ]);
    expect(targets?.["check:policy"]?.parallelism).toBe(false);
  });

  it.each([
    [
      "a direct file",
      true,
      [
        {
          source: { kind: "root-role", id: "manifest" },
          kind: "file",
          path: "services/a/package.json",
        },
      ],
    ],
    [
      "a root pattern alongside a direct directory",
      false,
      [
        ...rootPatternApplication.runner.acquisition.entries,
        ...gritApplication.runner.acquisition.entries,
      ],
    ],
  ] as const)("keys the rule and owner on Grit for %s", async (_case, cache, entries) => {
    const application: ResolvedGritApplication = {
      ...gritApplication,
      runner: {
        ...gritApplication.runner,
        acquisition: { kind: "check", entries: [...entries] },
      },
    };
    const createNodes = createHandler(() => ({
      catalog: { resolve: async () => resolvedCatalog([application], [serviceInstance]) },
    }));
    const result = await createNodes(configFiles, undefined, {
      workspaceRoot: "/workspace",
      nxJsonConfiguration: {},
    });
    const targets = projectMap(result)["services/a"]?.targets;
    for (const name of ["habitat:application:service-a:source-law", "check:policy"]) {
      expect(targets?.[name]?.cache).toBe(cache);
      if (cache)
        expect(targets?.[name]?.inputs).toContainEqual(localFile("services/a/package.json"));
      expect(targets?.[name]?.inputs).toContainEqual(gritInput);
      expect(
        targets?.[name]?.inputs?.filter((input) => typeof input === "object" && "runtime" in input)
      ).toEqual([guard]);
      const selection =
        name === "check:policy"
          ? { owner: "service-a" }
          : { instance: "service-a", rule: "source-law" };
      expect(
        targets?.[name]?.inputs?.filter(
          (input) =>
            typeof input === "object" && "env" in input && input.env.startsWith("HABITAT/subject/")
        )
      ).toEqual(cache ? [subjectInput(selection)] : []);
    }
  });

  it("observes a direct workspace file even when the SDK supplies the Grit pattern", async () => {
    const manifest = "packages/example/package.json";
    const instance: ResolvedInstance = {
      ...packagedInstance,
      roots: [
        ...packagedInstance.roots,
        { id: "manifest", required: true, kind: "file", path: manifest },
      ],
    };
    const pattern = "dist/blueprints/package/pattern.md";
    const application: ResolvedGritApplication = {
      ...packagedStructureApplication,
      ruleId: "package_source",
      runner: {
        name: "grit",
        patternName: "package_source",
        pattern: {
          provenance: { ...policyPackProvenance, packageRelativePath: pattern },
          relativePath: pattern,
          absolutePath: `${policyPackProvenance.packageRoot}/${pattern}`,
        },
        acquisition: {
          kind: "check",
          entries: [
            {
              source: { kind: "root-role", id: "manifest" },
              kind: "file",
              path: manifest,
            },
          ],
        },
      },
    };
    const createNodes = createHandler(() => ({
      catalog: { resolve: async () => resolvedCatalog([application], [instance]) },
    }));
    const result = await createNodes([instance.manifestPath], undefined, {
      workspaceRoot: "/workspace",
      nxJsonConfiguration: {},
    });
    const targets = projectMap(result)["packages/example"]?.targets;
    const inputs = [
      ...runtimeInputs,
      gritInput,
      ...policyInputs(),
      localFile("packages/example/package.json"),
    ];
    expect(targets?.["habitat:application:installed-package:package_source"]).toMatchObject({
      cache: true,
      inputs: [...inputs, subjectInput({ instance: "installed-package", rule: "package_source" })],
    });
    expect(targets?.["check:policy"]).toMatchObject({
      cache: true,
      inputs: [...inputs, subjectInput({ owner: "@fixture/package" })],
    });
  });

  it("projects compatibility-only Grit and structure leaves on exact owner roots", async () => {
    const resolve = vi.fn(async () => resolvedCatalog([], [], compatibilityCatalog()));
    const createNodes = createHandler(() => ({ catalog: { resolve } }));

    const first = await createNodes([...compatibilityConfigFiles].reverse(), undefined, {
      workspaceRoot: "/first/workspace",
      nxJsonConfiguration: {},
    });
    const second = await createNodes(compatibilityConfigFiles, undefined, {
      workspaceRoot: "/second/workspace",
      nxJsonConfiguration: {},
    });

    expect(first).toEqual(second);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(first.map(([source]) => source)).toEqual([
      structureCompatibilityRule.manifestPath,
      gritCompatibilityRule.manifestPath,
    ]);

    const projects = projectMap(first);
    expect(Object.keys(projects)).toEqual(["plugins/b", "services/a"]);
    expect(projects["services/a"]?.name).toBeUndefined();

    const gritTargets = projects["services/a"]?.targets;
    expect(Object.keys(gritTargets ?? {})).toEqual(["check:policy", "habitat:rule:source-compat"]);
    const gritLeaf = gritTargets?.["habitat:rule:source-compat"];
    expect(gritLeaf).toMatchObject({
      command: "habitat check --rule source-compat",
      cache: true,
      parallelism: false,
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
    });
    expect(gritLeaf?.command).not.toContain("--instance");
    expect(gritLeaf?.inputs).toEqual([
      guard,
      { externalDependencies: ["@habitat-ai/cli"] },
      "{workspaceRoot}/bun.lock",
      "{workspaceRoot}/package.json",
      { env: "HABITAT_COMMAND_TIMEOUT_MS" },
      { env: "NX_WORKSPACE_ROOT_PATH" },
      gritInput,
      ...policyInputs(
        ".habitat/blueprints/legacy/source-compat/rule.json",
        "services/a",
        "services/a/**/*"
      ),
      localFile(".habitat/blueprints/legacy/source-compat/baseline.json"),
      localFile(".habitat/blueprints/legacy/source-compat/pattern.md"),
      subjectInput({ rule: "source-compat" }),
    ]);
    expect(gritTargets?.["check:policy"]).toMatchObject({
      command: "habitat check --owner service-a",
      cache: true,
      parallelism: false,
      inputs: [...(gritLeaf?.inputs ?? []).slice(0, -1), subjectInput({ owner: "service-a" })],
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
    });
    expect(gritTargets?.["check:policy"]?.dependsOn).toBeUndefined();

    const structureTargets = projects["plugins/b"]?.targets;
    expect(Object.keys(structureTargets ?? {})).toEqual([
      "check:policy",
      "habitat:rule:plugin-compat",
    ]);
    const structureLeaf = structureTargets?.["habitat:rule:plugin-compat"];
    expect(structureLeaf).toMatchObject({
      command: "habitat check --rule plugin-compat",
      cache: true,
      parallelism: false,
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
    });
    expect(structureLeaf?.inputs).toEqual([
      guard,
      { externalDependencies: ["@habitat-ai/cli"] },
      "{workspaceRoot}/bun.lock",
      "{workspaceRoot}/package.json",
      { env: "HABITAT_COMMAND_TIMEOUT_MS" },
      { env: "NX_WORKSPACE_ROOT_PATH" },
      ...policyInputs(
        "plugins/b/**/*.ts",
        ".habitat/blueprints/legacy/\\(plugin-compat\\)/rule.json"
      ),
      localFile(".habitat/blueprints/legacy/plugin-compat/baseline.json"),
      localFile(".habitat/blueprints/legacy/plugin-compat/structure.toml"),
      subjectInput({ rule: "plugin-compat" }),
    ]);
    expect(structureTargets?.["check:policy"]).toMatchObject({
      command: "habitat check --owner plugin-b",
      cache: true,
      parallelism: false,
      inputs: [...(structureLeaf?.inputs ?? []).slice(0, -1), subjectInput({ owner: "plugin-b" })],
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
    });
    expect(structureTargets?.["check:policy"]?.dependsOn).toBeUndefined();
  });

  it.each([
    {
      scope: "literal directories",
      literalInputPaths: ["apps/draft!", "packages/b/test", "tools/shared"],
      expected: ["packages/b/test", "apps/draft\\!"],
    },
    {
      scope: "required and forbidden children of an open directory",
      literalInputPaths: ["packages/b/test/fixtures", "packages/b/test/undesired"],
      expected: ["packages/b/test/fixtures", "packages/b/test/undesired"],
    },
    { scope: "an open workspace", literalInputPaths: ["AGENTS.md"], expected: ["AGENTS.md"] },
    { scope: "a closed workspace", literalInputPaths: ["."], expected: ["**/*"] },
  ])(
    "combines $scope with authored selectors once on the structure rule and owner",
    async ({ literalInputPaths, expected }) => {
      const runner = structureCompatibilityRule.runner;
      if (runner.name !== "habitat") throw new Error("Expected structure.");
      const selectors = ["packages/*/ops", "packages/*/ops/**", "tools/shared"];
      const rule: CompatibilityRule = {
        ...structureCompatibilityRule,
        coveragePatterns: selectors,
        runner: { ...runner, literalInputPaths },
      };
      const createNodes = createHandler(() => ({
        catalog: { resolve: async () => resolvedCatalog([], [], compatibilityCatalog([rule])) },
      }));
      const result = await createNodes(compatibilityConfigFiles, undefined, {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {
          namedInputs: { "{workspaceRoot}/packages/b/test": ["{workspaceRoot}/elsewhere/**/*"] },
        },
      });
      const targets = projectMap(result)["plugins/b"]?.targets;
      const inputs = [
        ...runtimeInputs,
        ...policyInputs(
          ".habitat/blueprints/legacy/\\(plugin-compat\\)/rule.json",
          ...selectors,
          ...expected
        ),
        localFile(".habitat/blueprints/legacy/plugin-compat/baseline.json"),
        localFile(".habitat/blueprints/legacy/plugin-compat/structure.toml"),
      ];
      expect(targets?.["habitat:rule:plugin-compat"]?.inputs).toEqual([
        ...inputs,
        subjectInput({ rule: "plugin-compat" }),
      ]);
      expect(targets?.["check:policy"]?.inputs).toEqual([
        ...inputs,
        subjectInput({ owner: "plugin-b" }),
      ]);
    }
  );

  it("unions compatibility and application inputs into one owner command", async () => {
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog(
            [gritApplication],
            [serviceInstance],
            compatibilityCatalog([gritCompatibilityRule], { "service-a": "services/a" })
          ),
      },
    }));

    const result = await createNodes([...configFiles, ...compatibilityConfigFiles], undefined, {
      workspaceRoot: "/workspace",
      nxJsonConfiguration: {},
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.[0]).toBe("services/a/habitat.toml");
    const service = projectMap(result)["services/a"];
    expect(Object.keys(service?.targets ?? {})).toEqual([
      "check:policy",
      "habitat:application:service-a:source-law",
      "habitat:rule:source-compat",
    ]);
    const owner = service?.targets?.["check:policy"];
    expect(owner).toMatchObject({
      command: "habitat check --owner service-a",
      cache: false,
      outputs: [],
      options: { cwd: "{workspaceRoot}" },
    });
    expect(owner?.dependsOn).toBeUndefined();
    expect(owner?.inputs).toEqual([
      ...runtimeInputs,
      gritInput,
      ...policyInputs(
        "services/a/src",
        "services/a/src/**/*",
        ".habitat/blueprints/legacy/source-compat/rule.json",
        "services/a",
        "services/a/**/*"
      ),
      localFile(".habitat/blueprints/legacy/source-compat/baseline.json"),
      localFile(".habitat/blueprints/legacy/source-compat/pattern.md"),
      localFile(".habitat/blueprints/service/blueprint.toml"),
      localFile(".habitat/blueprints/service/source-law/pattern.md"),
    ]);
  });

  it("uses declared compatibility coverage instead of recursively hashing the workspace", async () => {
    if (gritCompatibilityRule.runner.name !== "grit") {
      throw new Error("Expected the Grit compatibility fixture.");
    }
    const workspaceRule: CompatibilityRule = {
      ...gritCompatibilityRule,
      ownerProject: "workspace",
      manifestPath: ".habitat/(workspace)/rule.json",
      runner: {
        ...gritCompatibilityRule.runner,
        acquisition: { kind: "check", entries: [{ kind: "directory", path: "." }] },
      },
    };
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog([], [], compatibilityCatalog([workspaceRule], { workspace: "." })),
      },
    }));

    const result = await createNodes(
      [".habitat/index.json", workspaceRule.manifestPath],
      undefined,
      {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {},
      }
    );
    const targets = projectMap(result)["."]?.targets;

    const focusedInputs = targets?.["habitat:rule:source-compat"]?.inputs;
    const ownerInputs = targets?.["check:policy"]?.inputs;

    expect(focusedInputs).toEqual([
      ...runtimeInputs,
      gritInput,
      ...policyInputs(
        "services/a/package.json",
        "services/a/src/**/*.ts",
        ".habitat/\\(workspace\\)/rule.json"
      ),
      localFile(".habitat/blueprints/legacy/source-compat/baseline.json"),
      localFile(".habitat/blueprints/legacy/source-compat/pattern.md"),
      subjectInput({ rule: "source-compat" }),
    ]);
    expect(ownerInputs).toEqual([
      ...(focusedInputs ?? []).slice(0, -1),
      subjectInput({ owner: "workspace" }),
    ]);
  });

  it("protects workspace coverage from a named input when a sibling only checks tests", async () => {
    const runner = gritCompatibilityRule.runner;
    if (runner.name !== "grit") throw new Error("Expected Grit.");
    const source = "packages/*/src/**/*.ts";
    const tests = "packages/b/test";
    const rule = (ruleId: string, path: string, pattern: string): CompatibilityRule => ({
      ...gritCompatibilityRule,
      ruleId,
      ownerProject: "workspace",
      manifestPath: `.habitat/rules/${ruleId}/rule.json`,
      coveragePatterns: [pattern],
      runner: {
        ...runner,
        acquisition: { kind: "check", entries: [{ kind: "directory", path }] },
      },
    });
    const rules = [rule("source", ".", source), rule("tests", tests, `${tests}/**/*.ts`)];
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog([], [], compatibilityCatalog(rules, { workspace: "." })),
      },
    }));
    const result = await createNodes(
      [".habitat/index.json", ...rules.map((r) => r.manifestPath)],
      undefined,
      {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {
          namedInputs: { [fileset(source).fileset]: ["{workspaceRoot}/elsewhere/**/*"] },
        },
      }
    );
    const targets = projectMap(result)["."]?.targets;
    const sourceInputs = targets?.["habitat:rule:source"]?.inputs;
    const testInputs = targets?.["habitat:rule:tests"]?.inputs;
    const ownerInputs = targets?.["check:policy"]?.inputs;

    for (const inputs of [sourceInputs, ownerInputs]) {
      expect(inputs).toContainEqual(fileset(source));
      expect(inputs).not.toContain(fileset(source).fileset);
    }
    for (const inputs of [testInputs, ownerInputs]) {
      expect(inputs).toContainEqual(fileset(tests));
      expect(inputs).toContainEqual(fileset(`${tests}/**/*`));
    }
    expect(sourceInputs).not.toContainEqual(fileset(`${tests}/**/*`));
    expect(testInputs).not.toContainEqual(fileset(source));
  });

  it("escapes literal members of a workspace acquisition and keeps coverage as a selector", async () => {
    if (gritCompatibilityRule.runner.name !== "grit") throw new Error("Expected Grit.");
    const rule: CompatibilityRule = {
      ...gritCompatibilityRule,
      coveragePatterns: ["apps/*/**/*.ts"],
      runner: {
        ...gritCompatibilityRule.runner,
        acquisition: {
          kind: "check",
          entries: [
            { kind: "directory", path: "apps/(a)" },
            { kind: "file", path: "apps/b/(entry).ts" },
            { kind: "directory", path: "." },
          ],
        },
      },
    };
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog([], [], compatibilityCatalog([rule], { "service-a": "services/a" })),
      },
    }));

    const result = await createNodes(compatibilityConfigFiles, undefined, {
      workspaceRoot: "/workspace",
      nxJsonConfiguration: {},
    });
    const targets = projectMap(result)["services/a"]?.targets;
    for (const name of ["habitat:rule:source-compat", "check:policy"]) {
      const inputs = targets?.[name]?.inputs;
      expect(inputs).toContainEqual(fileset("apps/\\(a\\)"));
      expect(inputs).toContainEqual(fileset("apps/\\(a\\)/**/*"));
      expect(inputs).toContainEqual(fileset("apps/b/\\(entry\\).ts"));
      expect(inputs).toContainEqual(fileset("apps/*/**/*.ts"));
      expect(inputs).not.toContainEqual(fileset("apps/(a)/**/*"));
      expect(inputs).not.toContainEqual(fileset("**/*"));
    }
  });

  it("escapes literal roots and unions shared acquisition filesets once per owner", async () => {
    if (gritCompatibilityRule.runner.name !== "grit") throw new Error("Expected Grit.");
    const selector = "apps/(?![^/]+/src/excluded/)*/src/**/*.{ts,tsx}";
    const rule: CompatibilityRule = {
      ...gritCompatibilityRule,
      coveragePatterns: [selector],
      runner: {
        ...gritCompatibilityRule.runner,
        pattern: {
          ...gritCompatibilityRule.runner.pattern,
          relativePath: ".habitat/rules/(entry).md",
        },
        acquisition: {
          kind: "check",
          entries: [
            { kind: "file", path: "apps/b/src/(entry).tsx" },
            { kind: "directory", path: "apps/(a)" },
          ],
        },
      },
    };
    const sibling = { ...rule, ruleId: "second", manifestPath: ".habitat/(second)/rule.json" };
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () => resolvedCatalog([], [], compatibilityCatalog([rule, sibling])),
      },
    }));
    const result = await createNodes(
      [...compatibilityConfigFiles, sibling.manifestPath],
      undefined,
      {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {},
      }
    );
    const targets = projectMap(result)["services/a"]?.targets;
    const firstManifest = ".habitat/blueprints/legacy/source-compat/rule.json";
    const secondManifest = ".habitat/\\(second\\)/rule.json";
    for (const [name, manifests, selection] of [
      ["habitat:rule:source-compat", [firstManifest], { rule: "source-compat" }],
      ["habitat:rule:second", [secondManifest], { rule: "second" }],
      ["check:policy", [secondManifest, firstManifest], { owner: "service-a" }],
    ] as const) {
      expect(targets?.[name]?.inputs).toEqual([
        ...runtimeInputs,
        gritInput,
        ...policyInputs(
          ...manifests,
          "apps/\\(a\\)",
          "apps/\\(a\\)/**/*",
          "apps/b/src/\\(entry\\).tsx"
        ),
        localFile(".habitat/blueprints/legacy/source-compat/baseline.json"),
        localFile(".habitat/rules/\\(entry\\).md"),
        subjectInput(selection),
      ]);
    }
  });

  it("rejects an owner identity that cannot be one portable command argument", async () => {
    const ownerProject = "owner with 'quote; $(touch /tmp/habitat-projection-test)";
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog(
            [{ ...gritApplication, ownerProject }],
            [{ ...serviceInstance, ownerProject }]
          ),
      },
    }));

    await expect(
      createNodes(configFiles, undefined, {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {},
      })
    ).rejects.toThrow("identity is not portable as an Nx command argument");
  });

  it("keeps same-rule instances unique and sorts aggregate dependencies", async () => {
    if (gritApplication.runner.name !== "grit") {
      throw new Error("Expected the Grit application fixture.");
    }
    const otherInstance: ResolvedInstance = {
      ...serviceInstance,
      id: "service-c",
      ownerProject: "service-c",
      manifestPath: "services/c/habitat.toml",
      roots: [{ id: "project", required: true, kind: "directory", path: "services/c" }],
    };
    const otherApplication: ResolvedApplication = {
      ...gritApplication,
      ownerProject: "service-c",
      instanceId: "service-c",
      manifestPath: "services/c/habitat.toml",
      runner: {
        ...gritApplication.runner,
        acquisition: {
          ...gritApplication.runner.acquisition,
          entries: [
            {
              source: { kind: "root-role", id: "project" },
              kind: "directory",
              path: "services/c/src",
            },
          ],
        },
      },
    };
    const earlierRule = { ...gritApplication, ruleId: "a-rule" };
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () =>
          resolvedCatalog(
            [gritApplication, earlierRule, otherApplication],
            [serviceInstance, otherInstance]
          ),
      },
    }));

    const result = await createNodes([...configFiles, "services/c/habitat.toml"], undefined, {
      workspaceRoot: "/workspace",
      nxJsonConfiguration: {},
    });
    const projects = projectMap(result);
    expect(
      projects["services/c"]?.targets?.["habitat:application:service-c:source-law"]
    ).toBeDefined();
    expect(projects["services/a"]?.targets?.["check:policy"]).toMatchObject({
      command: "habitat check --owner service-a",
      cache: false,
    });
    expect(projects["services/a"]?.targets?.["check:policy"]?.dependsOn).toBeUndefined();
  });

  it("returns no project identity when both catalog generations are empty", async () => {
    const resolve = vi.fn(async () => resolvedCatalog([], []));
    const clientForWorkspace = vi.fn(() => ({ catalog: { resolve } }));
    const createNodes = createHandler(clientForWorkspace);

    await expect(
      createNodes(configFiles, undefined, {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {},
      })
    ).resolves.toEqual([]);
    expect(clientForWorkspace).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("fails graph construction with the complete rejected issue payload", async () => {
    const createNodes = createHandler(() => ({
      catalog: {
        resolve: async () => ({
          _tag: "Rejected",
          issues: [
            {
              code: "authority-manifest-invalid",
              path: "services/a/habitat.toml",
              message: "Invalid manifest.",
            },
          ],
        }),
      },
    }));

    await expect(
      createNodes(configFiles, undefined, {
        workspaceRoot: "/workspace",
        nxJsonConfiguration: {},
      })
    ).rejects.toThrow(
      '[{"code":"authority-manifest-invalid","path":"services/a/habitat.toml","message":"Invalid manifest."}]'
    );
  });

  it("refuses missing or inconsistent application lineage atomically", async () => {
    const cases: readonly [string, ResolveCatalogResult, readonly string[]][] = [
      [
        "instance 'service-a' is absent",
        resolvedCatalog([gritApplication], [pluginInstance]),
        configFiles,
      ],
      [
        "owner 'other-owner' does not match 'service-a'",
        resolvedCatalog([{ ...gritApplication, ownerProject: "other-owner" }]),
        configFiles,
      ],
      [
        "blueprint 'other' does not match 'service'",
        resolvedCatalog([{ ...gritApplication, blueprint: "other" }]),
        configFiles,
      ],
      [
        "blueprint version '2' does not match '1'",
        resolvedCatalog([{ ...gritApplication, blueprintVersion: 2 }]),
        configFiles,
      ],
      [
        "manifest 'services/other/habitat.toml' does not match 'services/a/habitat.toml'",
        resolvedCatalog([{ ...gritApplication, manifestPath: "services/other/habitat.toml" }]),
        [...configFiles, "services/other/habitat.toml"],
      ],
      [
        "manifest 'services/a/habitat.toml' is outside the matched authority files",
        resolvedCatalog([gritApplication]),
        configFiles.filter((file) => file !== "services/a/habitat.toml"),
      ],
      [
        "duplicate target 'service-a:habitat:application:service-a:source-law'",
        resolvedCatalog([gritApplication, gritApplication]),
        configFiles,
      ],
      [
        "duplicate instance 'service-a'",
        resolvedCatalog([gritApplication], [serviceInstance, serviceInstance]),
        configFiles,
      ],
      [
        "owner 'service-a': roots 'services/a' and 'services/c' collide",
        resolvedCatalog(
          [
            gritApplication,
            {
              ...gritApplication,
              instanceId: "service-c",
              manifestPath: "services/c/habitat.toml",
            },
          ],
          [
            serviceInstance,
            {
              ...serviceInstance,
              id: "service-c",
              manifestPath: "services/c/habitat.toml",
              roots: [{ id: "project", required: true, kind: "directory", path: "services/c" }],
            },
          ]
        ),
        [...configFiles, "services/c/habitat.toml"],
      ],
    ];

    for (const [message, result, files] of cases) {
      const createNodes = createHandler(() => ({
        catalog: { resolve: async () => result },
      }));
      await expect(
        createNodes(files, undefined, {
          workspaceRoot: "/workspace",
          nxJsonConfiguration: {},
        })
      ).rejects.toThrow(message);
    }
  });

  it("refuses inconsistent compatibility owner, root, manifest, and target facts atomically", async () => {
    if (gritCompatibilityRule.runner.name !== "grit") {
      throw new Error("Expected the Grit compatibility fixture.");
    }
    const cases: readonly [string, ResolveCatalogResult, readonly string[]][] = [
      [
        "compatibility rule 'source-compat': owner 'service-a' has no root",
        resolvedCatalog([], [], compatibilityCatalog([gritCompatibilityRule], {})),
        compatibilityConfigFiles,
      ],
      [
        "compatibility rule 'source-compat': manifest '.habitat/blueprints/legacy/source-compat/rule.json' is outside the matched authority files",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog([gritCompatibilityRule], { "service-a": "services/a" })
        ),
        compatibilityConfigFiles.filter((file) => file !== gritCompatibilityRule.manifestPath),
      ],
      [
        "owner 'service-a': roots 'services/other' and 'services/a' collide",
        resolvedCatalog(
          [gritApplication],
          [serviceInstance],
          compatibilityCatalog([gritCompatibilityRule], { "service-a": "services/other" })
        ),
        [...configFiles, ...compatibilityConfigFiles],
      ],
      [
        "root 'services/a': owners 'plugin-b' and 'service-a' collide",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog([gritCompatibilityRule], {
            "plugin-b": "services/a",
            "service-a": "services/a",
          })
        ),
        compatibilityConfigFiles,
      ],
      [
        "path escapes the workspace: '../outside'",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog([gritCompatibilityRule], { "service-a": "../outside" })
        ),
        compatibilityConfigFiles,
      ],
      [
        "path escapes the workspace: '../outside/rule.json'",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog(
            [{ ...gritCompatibilityRule, manifestPath: "../outside/rule.json" }],
            { "service-a": "services/a" }
          )
        ),
        compatibilityConfigFiles,
      ],
      [
        "requires a workspace-relative path: '/outside/baseline.json'",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog(
            [
              {
                ...gritCompatibilityRule,
                baseline: {
                  ...gritCompatibilityRule.baseline,
                  relativePath: "/outside/baseline.json",
                },
              },
            ],
            { "service-a": "services/a" }
          )
        ),
        compatibilityConfigFiles,
      ],
      [
        "path escapes the workspace: '../outside/pattern.md'",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog(
            [
              {
                ...gritCompatibilityRule,
                runner: {
                  ...gritCompatibilityRule.runner,
                  pattern: {
                    ...gritCompatibilityRule.runner.pattern,
                    relativePath: "../outside/pattern.md",
                  },
                },
              },
            ],
            { "service-a": "services/a" }
          )
        ),
        compatibilityConfigFiles,
      ],
      [
        "path escapes the workspace: '../outside/**/*.ts'",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog(
            [{ ...gritCompatibilityRule, coveragePatterns: ["../outside/**/*.ts"] }],
            { "service-a": "services/a" }
          )
        ),
        compatibilityConfigFiles,
      ],
      [
        "duplicate target 'service-a:habitat:rule:source-compat'",
        resolvedCatalog(
          [],
          [],
          compatibilityCatalog([gritCompatibilityRule, gritCompatibilityRule], {
            "service-a": "services/a",
          })
        ),
        compatibilityConfigFiles,
      ],
    ];

    for (const [message, result, files] of cases) {
      const createNodes = createHandler(() => ({
        catalog: { resolve: async () => result },
      }));
      await expect(
        createNodes(files, undefined, {
          workspaceRoot: "/workspace",
          nxJsonConfiguration: {},
        })
      ).rejects.toThrow(message);
    }
  });

  it("retains no targets across mixed, empty, and application-only resolutions", async () => {
    const resolve = vi
      .fn()
      .mockResolvedValueOnce(
        resolvedCatalog(
          [gritApplication],
          [serviceInstance],
          compatibilityCatalog([gritCompatibilityRule], { "service-a": "services/a" })
        )
      )
      .mockResolvedValueOnce(resolvedCatalog([], []))
      .mockResolvedValueOnce(resolvedCatalog([structureApplication], [pluginInstance]));
    const createNodes = createHandler(() => ({ catalog: { resolve } }));
    const context = { workspaceRoot: "/workspace", nxJsonConfiguration: {} };

    const authorityFiles = [...configFiles, ...compatibilityConfigFiles];
    const first = projectMap(await createNodes(authorityFiles, undefined, context));
    const second = projectMap(await createNodes(authorityFiles, undefined, context));
    const third = projectMap(await createNodes(authorityFiles, undefined, context));

    expect(Object.keys(first)).toEqual(["services/a"]);
    expect(second).toEqual({});
    expect(Object.keys(third)).toEqual(["plugins/b"]);
    expect(Object.keys(first["services/a"]?.targets ?? {})).toEqual([
      "check:policy",
      "habitat:application:service-a:source-law",
      "habitat:rule:source-compat",
    ]);
    expect(Object.keys(third["plugins/b"]?.targets ?? {})).toEqual([
      "check:policy",
      "habitat:application:@scope/plugin-b:plugin-structure",
    ]);
    expect(resolve).toHaveBeenCalledTimes(3);
  });
});
