import "./generated-catalog";
import { readFileSync } from "node:fs";
import { addProjectConfiguration, readJson, type Tree, updateJson, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import createExample from "../../src/generators/example";
import migrateGreeting from "../../src/migrations/0-43-0-greeting-service";
import { initializeHabitatBunRepository } from "../../src/nx/repository-preset";
import { bindInstance, policyFile, readPolicy } from "../../src/nx/required-policy";
import { resolveForWorkspace } from "../../src/nx/workspace";
import { habitatConsumerBinding } from "../../src/nx-generators";

const cli = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
  version: string;
  dependencies: Record<string, string>;
};

function initializedTree(): Tree {
  const tree = createTreeWithEmptyWorkspace({ layout: "apps-libs" });
  writeJson(tree, "nx.json", {});
  writeJson(tree, "package.json", {
    name: "@fixture/source",
    private: true,
    devDependencies: {
      "@habitat-ai/cli": `^${cli.version}`,
      nx: cli.dependencies.nx,
      "@nx/workspace": cli.dependencies.nx,
    },
  });
  initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
  return tree;
}

async function refuses(tree: Tree, diagnostic: RegExp | string) {
  const before = tree.listChanges();
  await expect(createExample(tree)).rejects.toThrow(diagnostic);
  expect(tree.listChanges()).toEqual(before);
}

describe("Habitat greeting example", () => {
  it("applies the example's semver requirements to the referenced catalog values", async () => {
    vi.stubEnv("npm_config_user_agent", "bun/1.5.0");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const tree = initializedTree();
    updateJson(tree, "package.json", (manifest) => ({
      ...manifest,
      devDependencies: { ...manifest.devDependencies, "@habitat-ai/cli": "catalog:" },
      catalog: { "@habitat-ai/cli": `^${cli.version}` },
    }));
    await expect(createExample(tree)).resolves.toEqual(expect.any(Function));
  });

  it("composes the existing service with one app, topic and provider without changing the foundation", async () => {
    const tree = initializedTree();
    tree.write("services/other/src/user.ts", "export const prior = true;");
    const before = tree.listChanges().filter((change) => change.path !== policyFile);
    expect(await createExample(tree)).toEqual(expect.any(Function));
    expect(
      tree
        .listChanges()
        .filter((change) => change.path !== policyFile)
        .slice(0, before.length)
    ).toEqual(before);
    const policy = readPolicy(tree.read(policyFile, "utf8"));
    expect(policy.requiredTargets).toEqual(
      [
        "@example/greeting-service",
        "@example/words",
        "@example/greeting-topic",
        "@example/greeting-app",
      ].flatMap((project) => [
        { project, target: "typecheck" },
        { project, preset: "diagnostics:effect" },
      ])
    );
    expect(policy.owners.map((row) => row.owner)).toEqual([
      "@example/greeting-app",
      "@example/greeting-service",
      "@example/greeting-topic",
      "@example/words",
      "provider-words-dictionary",
    ]);
    const topic = policy.owners.find((row) => row.owner === "@example/greeting-topic");
    expect(topic?.instance).toMatchObject({
      blueprint: "plugin-cli-topic",
      version: 3,
    });
    const service = policy.owners.find((row) => row.owner === "@example/greeting-service");
    expect(service?.instance).toMatchObject({
      blueprint: "service",
      version: 12,
    });
    const client = tree.read("services/greeting/src/client.ts", "utf8");
    expect(client).toContain("return createRouterClient(router,");
    expect(client).toContain(
      "export const greetingService = sealService(definition, { view: router });"
    );
    expect(client).not.toContain("clients.bind");
    const base = tree.read("services/greeting/src/service/base.ts", "utf8");
    expect(base).toContain("export type Context");
    expect(base).not.toContain("@orpc/server");
    expect(base).not.toContain("export const base");
    const pins = cli.dependencies;
    expect(readJson(tree, "services/greeting/package.json").dependencies).toEqual({
      "@example/words": "workspace:*",
      "@habitat-ai/sdk": cli.version,
      "@orpc/client": pins["@orpc/contract"],
      "@orpc/contract": pins["@orpc/contract"],
      "@orpc/server": pins["@orpc/contract"],
      effect: pins.effect,
      typebox: pins.typebox,
    });
    expect(readJson(tree, "apps/greeting/package.json").dependencies).toMatchObject({
      "@example/greeting-topic": "workspace:*",
      "@habitat-ai/cli": cli.version,
      "@habitat-ai/sdk": cli.version,
      "@oclif/core": pins["@oclif/core"],
    });
    expect(readJson(tree, "resources/words/providers/dictionary/project.json").name).toBe(
      "provider-words-dictionary"
    );
    expect(
      tree.read("services/greeting/src/service/modules/greeting/router/greet.ts", "utf8")
    ).toContain("context.greeting.say()");
    await refuses(tree, /Cannot generate the greeting example/);
  });

  it.each([
    ["apps/greeting", ".", ["*.ts", "src", "runtime"], false],
    ["services/greeting", "src", ["src"], true],
    ["plugins/cli/topics/greeting", "src", ["src"], true],
    ["resources/words", ".", ["contract.ts", "providers/**/*.ts"], true],
  ] as const)(
    "includes tests in the %s editor project while preserving build scope",
    async (directory, rootDir, include, declaration) => {
      const tree = initializedTree();
      await createExample(tree);

      const inputs = directory === "resources/words" ? { inputs: ["...", "providers"] } : {};
      const project = readJson(tree, `${directory}/project.json`);
      expect(project.targets["diagnostics:effect"]).toEqual(inputs);
      expect(readJson(tree, `${directory}/tsconfig.json`)).toMatchObject({
        compilerOptions: {
          rootDir: ".",
          outDir: "dist",
          composite: false,
          incremental: false,
          emitDeclarationOnly: false,
          declaration: false,
          declarationMap: false,
          declarationDir: null,
          mapRoot: null,
        },
        include: [...include, "test"],
      });
      expect(readJson(tree, `${directory}/tsconfig.build.json`)).toEqual({
        extends: "./tsconfig.json",
        compilerOptions: { rootDir, declaration, noEmit: false },
        include,
      });
      expect(
        readJson(tree, "resources/words/providers/dictionary/project.json").targets
      ).not.toHaveProperty("diagnostics:effect");
    }
  );

  it.each(["services/greeting", "resources/words", "plugins/cli/topics/greeting", "apps/greeting"])(
    "refuses occupied %s before staging any other project",
    async (directory) => {
      const tree = initializedTree();
      tree.write(`${directory}/src/user.ts`, "export {};");
      await refuses(tree, directory);
    }
  );

  it.each([
    "provider-words-dictionary",
    "@example/greeting-topic",
    "@example/greeting-app",
    "@example/words",
  ])("protects existing project %s under another root", async (name) => {
    const tree = initializedTree();
    addProjectConfiguration(tree, name, { root: "packages/other" });
    await refuses(tree, name);
  });

  it("respects exclusions and refuses ambiguous directory spellings", async () => {
    const tree = initializedTree();
    updateJson(tree, "package.json", (root) => ({
      ...root,
      workspaces: [...root.workspaces, "!plugins/cli/topics/greeting"],
    }));
    await refuses(tree, /plugins\/cli\/topics\/greeting.*workspaces/);
    const alias = initializedTree();
    alias.write("Apps/greeting/user", "user");
    await refuses(alias, /ambiguous path spelling/);
  });

  it.each([".", "packages/existing"])(
    "rejects an existing package hidden behind an Nx name at %s",
    async (root) => {
      const tree = initializedTree();
      const file = root === "." ? "package.json" : `${root}/package.json`;
      const current = root === "." ? readJson(tree, file) : {};
      writeJson(tree, file, {
        ...current,
        name: "@example/words",
        nx: { ...current.nx, name: "prior-name" },
      });
      await refuses(tree, "@example/words");
    }
  );

  it.each([
    ["overrides", { "@example/greeting-service": { "@orpc/server": "0.0.0" } }, "@orpc/server"],
    ["resolutions", { "**/@habitat-ai/cli/**/@habitat-ai/sdk": "0.0.0" }, "@habitat-ai/sdk"],
    ["overrides", { "@habitat-ai/sdk>@orpc/contract": "0.0.0" }, "@orpc/contract"],
    [
      "overrides",
      { [`@habitat-ai/cli@${cli.version}`]: { "@habitat-ai/sdk": "0.0.0" } },
      "@habitat-ai/sdk",
    ],
  ] as const)(
    "rejects scoped %s rules that split the example graph",
    async (field, rules, name) => {
      const tree = initializedTree();
      updateJson(tree, "package.json", (root) => ({ ...root, [field]: rules }));
      await refuses(tree, name);
    }
  );

  it("preserves other parents' rules and a compatible SDK declaration", async () => {
    const tree = initializedTree();
    updateJson(tree, "package.json", (root) => ({
      ...root,
      dependencies: { "@habitat-ai/sdk": `^${cli.version}` },
      overrides: {
        elsewhere: { "@orpc/contract": "0.0.0" },
        "@habitat-ai/cli@0.0.0": { "@habitat-ai/sdk": "0.0.0" },
      },
    }));
    const original = tree.read("package.json", "utf8");
    await createExample(tree);
    expect(tree.read("package.json", "utf8")).toBe(original);
  });

  it("guides uninitialized consumers to the native init generator", async () => {
    const tree = initializedTree();
    writeJson(tree, "nx.json", {});
    await refuses(tree, "bunx nx generate @habitat-ai/cli:init");
  });

  it.each([
    ["devDependencies", "@habitat-ai/cli", cli.version],
    ["dependencies", "@habitat-ai/sdk", cli.version],
    ["dependencies", "@orpc/server", cli.dependencies["@orpc/contract"]],
    ["overrides", "@orpc/shared", cli.dependencies["@orpc/contract"]],
    ["resolutions", "@orpc/effect", cli.dependencies["@orpc/contract"]],
    ["overrides", "effect", cli.dependencies.effect],
  ] as const)(
    "reports the exact pin for an incompatible %s entry for %s",
    async (field, name, version) => {
      const tree = initializedTree();
      updateJson(tree, "package.json", (root) => ({
        ...root,
        [field]: { ...root[field], [name]: "0.0.0" },
      }));
      await refuses(tree, `${name}@${version}`);
    }
  );
});

describe("generated greeting migration", () => {
  const root = "services/greeting";
  const owner = "@example/greeting-service";
  const client = `${root}/src/client.ts`;
  const manifest = `${root}/habitat.toml`;
  const topic = "plugins/cli/topics/greeting";

  async function previous(version: 5 | 8 | 9 | 10, prior: string) {
    const tree = initializedTree();
    await createExample(tree);
    const current = tree.read(client, "utf8")!;
    const policy = readPolicy(tree.read(policyFile, "utf8"));
    const row = policy.owners.find((entry) => entry.owner === owner)!;
    const generated = tree.read(manifest, "utf8")!;
    const catalog = await resolveForWorkspace(tree.root);
    function selection(blueprintVersion: number) {
      const declaration = generated.replace(
        "blueprintVersion = 12",
        `blueprintVersion = ${blueprintVersion}`
      );
      const instance = bindInstance(
        catalog,
        {
          id: owner,
          ownerProject: owner,
          blueprint: "service",
          blueprintVersion,
          manifestPath: manifest,
        },
        declaration
      ).instance;
      return { declaration, instance };
    }
    const migratedRow = { ...row, instance: selection(11).instance };
    const previousSelection = selection(version);
    tree.write(manifest, previousSelection.declaration);
    row.instance = previousSelection.instance;
    writeJson(tree, policyFile, policy);
    for (const directory of [root, topic, "resources/words", "apps/greeting"]) {
      updateJson(tree, `${directory}/package.json`, (pkg) => {
        pkg.dependencies["@habitat-ai/sdk"] = prior;
        if (directory === root && version < 9) delete pkg.dependencies["@orpc/client"];
        if (directory === "apps/greeting") pkg.dependencies["@habitat-ai/cli"] = prior;
        return pkg;
      });
    }
    const old = `import { defineService, resourceDep, sealService } from "@habitat-ai/sdk/service";
import { words } from "@example/words/contract";
import type { RouterContractClient } from "@orpc/contract";
import { createRouterClient } from "@orpc/server";
import { Context as NativeContext } from "effect";
import type { Context } from "./service/base.js";
import { type Contract, contract } from "./service/contract.js";
import { router } from "./service/router.js";

export type Deps = Context["deps"];
export type Scope = Context["scope"];
export type Config = Context["config"];
export type CreateClientOptions = Pick<Context, "deps" | "scope" | "config">;
export type Client = RouterContractClient<Contract>;

/** Call the same router directly with a caller-supplied greeting. */
export function createClient({ deps, scope, config }: CreateClientOptions): Client {
  return createRouterClient(router, {
    context: { deps, scope, config, invocation: {}, provided: {}, "effect/context": NativeContext.empty() },
  });
}

const definition = defineService({
  id: "greeting",
  deps: { greeting: resourceDep(words) },
});

/** The host supplies the ready provider and the invocation's native Effect context. */
export const greetingService = sealService(definition, {
  contract,
  construct: ({ clients, deps }) => ({
    kind: "service.client.construction-bound",
    serviceId: definition.id,
    withInvocation: () =>
      clients.bind({
        context: (): Context => ({ deps, scope: {}, config: {}, invocation: {}, provided: {} }),
        createNativeClient: (options) => createRouterClient(router, options),
      }),
  }),
});
`;
    tree.write(client, old);
    if (version === 5) {
      tree.write(
        client,
        old.replace("export type Deps", "export { type Contract, contract };\n\nexport type Deps")
      );
      const base = `${root}/src/service/base.ts`;
      tree.write(
        base,
        tree.read(base, "utf8")!.replace("\n", '\nimport { os } from "@orpc/server";\n') +
          "\nexport const base = os.$context<Context>();\n"
      );
      const services = `${topic}/src/services.ts`;
      tree.write(
        services,
        tree
          .read(services, "utf8")!
          .replace("import { greetingService }", "import { type Contract, greetingService }")
          .replace(
            "export type Services = { readonly greetings: ServiceUse<typeof",
            "type Services = { greetings: ServiceUse<Contract, typeof"
          )
      );
    }
    return {
      tree,
      current,
      migratedPolicy: {
        ...policy,
        owners: policy.owners.map((entry) => (entry.owner === owner ? migratedRow : entry)),
      },
    };
  }

  it.each([
    [5, "0.37.1"],
    [8, "0.39.1"],
    [9, "0.40.1"],
    [9, "0.42.0"],
    [9, "0.42.1"],
  ] as const)(
    "moves service@%i from %s to service@11 and replays without changes",
    async (version, prior) => {
      const { tree, current, migratedPolicy } = await previous(version, prior);
      const handler = `${root}/src/service/modules/greeting/router/greet.ts`;
      const edited = tree.read(handler, "utf8") + "// Local behavior\n";
      tree.write(handler, edited);
      await migrateGreeting(tree);
      expect(tree.read(manifest, "utf8")).toContain("blueprintVersion = 11");
      expect(tree.read(client, "utf8")).toBe(current);
      expect(tree.read(handler, "utf8")).toBe(edited);
      expect(tree.read(`${topic}/src/services.ts`, "utf8")).toContain(
        "ServiceUse<typeof greetingService>"
      );
      expect(tree.read(`${root}/src/service/base.ts`, "utf8")).not.toContain("os.$context");
      expect(readPolicy(tree.read(policyFile, "utf8"))).toEqual(migratedPolicy);
      expect(readJson(tree, `${root}/package.json`).dependencies["@orpc/client"]).toBe(
        cli.dependencies["@orpc/contract"]
      );
      expect(readJson(tree, "apps/greeting/package.json").dependencies["@habitat-ai/cli"]).toBe(
        cli.version
      );
      const after = tree.listChanges();
      expect(await migrateGreeting(tree)).toBeUndefined();
      expect(tree.listChanges()).toEqual(after);
    }
  );

  it("leaves a generated service@12 untouched when replaying the migration to 11", async () => {
    const tree = initializedTree();
    await createExample(tree);
    expect(tree.read(manifest, "utf8")).toContain("blueprintVersion = 12");
    const before = tree.listChanges();
    expect(await migrateGreeting(tree)).toBeUndefined();
    expect(tree.listChanges()).toEqual(before);
  });

  it("preserves a hand-selected service@10 and points to manual conversion", async () => {
    const { tree, current } = await previous(10, "0.42.1");
    tree.write(
      client,
      current.replace("view: router", "view: { greeting: { greet: router.greeting.greet } }")
    );
    const before = tree.listChanges();
    await expect(migrateGreeting(tree)).rejects.toThrow(
      `differs at ${manifest}. Keep your edits. Follow “Migrate a service and its consumers to version 11”`
    );
    expect(tree.listChanges()).toEqual(before);
  });

  it.each(["0.41.1", "0.42.2"])(
    "refuses unreleased patch %s before writing any file",
    async (pin) => {
      const { tree } = await previous(9, pin);
      const before = tree.listChanges();
      await expect(migrateGreeting(tree)).rejects.toThrow(
        `differs at ${root}/package.json. Keep your edits.`
      );
      expect(tree.listChanges()).toEqual(before);
    }
  );

  it.each([
    client,
    `${root}/src/service/router.ts`,
    `${topic}/src/services.ts`,
    manifest,
    policyFile,
    "apps/greeting/package.json",
  ])("refuses drift at %s before writing any file", async (path) => {
    const { tree } = await previous(9, "0.42.1");
    if (path === policyFile)
      updateJson(tree, path, (policy) => {
        policy.owners.find((row: { owner: string }) => row.owner === owner).instance.sha256 =
          "a".repeat(64);
        return policy;
      });
    else if (path.endsWith(".json"))
      updateJson(tree, path, (pkg) => {
        pkg.dependencies["@habitat-ai/sdk"] = "catalog:";
        return pkg;
      });
    else tree.write(path, tree.read(path, "utf8") + (path === manifest ? "# edited" : "// edited"));
    const before = tree.listChanges();
    await expect(migrateGreeting(tree)).rejects.toThrow(`differs at ${path}. Keep your edits.`);
    expect(tree.listChanges()).toEqual(before);
  });

  it("leaves a direct-only package in the same directory alone", async () => {
    const tree = initializedTree();
    writeJson(tree, `${root}/package.json`, { name: "@fixture/greeting-service" });
    const before = tree.listChanges();
    await migrateGreeting(tree);
    expect(tree.listChanges()).toEqual(before);
  });
});
