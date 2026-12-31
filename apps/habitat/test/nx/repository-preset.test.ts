import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { logger, readJson, type Tree, updateJson, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { FsTree } from "nx/src/generators/tree";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import initializeHabitat from "../../src/generators/init";
import {
  type HabitatRepositoryPresetOptions,
  initializeHabitatBunRepository,
} from "../../src/nx/repository-preset";
import { habitatConsumerBinding } from "../../src/nx-generators";

const presetWorkspaces = [
  "apps/*",
  "services/*",
  "packages/*",
  "resources/*",
  "plugins/cli/topics/*",
  "plugins/web/app/*",
  "plugins/server/api/*",
  "plugins/server/internal/*",
  "plugins/server/mcp/*",
  "plugins/server/local/*",
  "plugins/async/workflows/*",
  "plugins/async/schedules/*",
  "plugins/async/consumers/*",
  "plugins/agent/tools/*",
  "plugins/desktop/background/*",
];

function bunRepository(input?: {
  readonly biome?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly includedScripts?: readonly string[];
  readonly namedInputs?: Readonly<Record<string, unknown>>;
  readonly nxPlugins?: readonly unknown[];
  readonly overrides?: Readonly<Record<string, unknown>>;
  readonly packageManager?: string;
  readonly patchedDependencies?: Readonly<Record<string, string>>;
  readonly resolutions?: Readonly<Record<string, unknown>>;
  readonly scripts?: Readonly<Record<string, string>>;
  readonly targetDefaults?: Readonly<Record<string, unknown>>;
  readonly workspaces?: readonly string[];
}): Tree {
  const tree = createTreeWithEmptyWorkspace({ layout: "apps-libs" });
  writeJson(tree, "nx.json", {
    $schema: "./node_modules/nx/schemas/nx-schema.json",
    namedInputs: {
      default: ["{projectRoot}/**/*", "!{projectRoot}/dist/**", "!{projectRoot}/coverage/**"],
      production: [
        "default",
        "!{projectRoot}/test/**",
        "!{projectRoot}/**/*.test.*",
        "!{projectRoot}/**/*.spec.*",
      ],
      ...input?.namedInputs,
    },
    plugins: input?.nxPlugins ?? [],
    targetDefaults: input?.targetDefaults,
  });
  writeJson(tree, "package.json", {
    name: "@fixture/source",
    private: true,
    ...(input?.packageManager === undefined ? {} : { packageManager: input.packageManager }),
    ...(input?.scripts === undefined ? {} : { scripts: input.scripts }),
    ...(input?.workspaces === undefined ? {} : { workspaces: input.workspaces }),
    ...(input?.includedScripts === undefined
      ? {}
      : { nx: { includedScripts: input.includedScripts } }),
    ...(input?.dependencies === undefined ? {} : { dependencies: input.dependencies }),
    ...(input?.overrides === undefined ? {} : { overrides: input.overrides }),
    ...(input?.patchedDependencies === undefined
      ? {}
      : { patchedDependencies: input.patchedDependencies }),
    ...(input?.resolutions === undefined ? {} : { resolutions: input.resolutions }),
    devDependencies: {
      nx: "24.2.1",
      "@nx/workspace": "24.2.1",
      ...input?.devDependencies,
    },
  });
  if (input?.biome !== undefined) tree.write("biome.json", input.biome);
  return tree;
}

describe("Bun tool catalogs", () => {
  function catalogTree() {
    const root = mkdtempSync(join(tmpdir(), "habitat-catalog-"));
    onTestFinished(() => rmSync(root, { recursive: true }));
    // Nx detects Bun on disk and resolves the staged manifest through the Tree.
    writeFileSync(join(root, "bun.lock"), "");
    const tree = new FsTree(root, false);
    writeJson(tree, "nx.json", {});
    return tree;
  }

  it("keeps default and named selectors when filling in missing tools", () => {
    const tree = catalogTree();
    const manifest = {
      private: true,
      devDependencies: { nx: "catalog:", typescript: "catalog:build", eslint: "catalog:default" },
      catalog: { nx: "24.2.1" },
      catalogs: { build: { typescript: "5.9.3" }, default: { eslint: "10.17.0" } },
    };
    writeJson(tree, "package.json", manifest);
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject(manifest);
  });

  it.each([
    ["catalog:", {}],
    ["catalog:", { catalog: { nx: "^24.2.1" } }],
    ["catalog:build", { catalog: { nx: "24.2.1" }, catalogs: { build: { nx: "23.0.0" } } }],
    ["catalog:", { catalogs: { default: { nx: "24.2.1" } } }],
    ["catalog:default", { catalog: { nx: "24.2.1" } }],
    ["catalog:", { catalog: { nx: "24.2.1" }, catalogs: { default: { nx: "23.0.0" } } }],
    ["catalog:default", { catalog: { nx: "24.2.1" }, catalogs: { default: { nx: "24.2.1" } } }],
  ] as const)("refuses %s with %j before writing", (selector, tables) => {
    const tree = catalogTree();
    writeJson(tree, "package.json", {
      private: true,
      devDependencies: { nx: selector },
      ...tables,
    });
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow(/nx.*catalog.*24\.2\.1/);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("check-only adoption", () => {
  const policy = "scripts/habitat/required-policy.json";
  const caller = "scripts/habitat/check.mjs";
  const tooling = "scripts/habitat/project.json";
  const reviewed = JSON.stringify({
    schemaVersion: 1,
    requiredTargets: [{ project: "tools", target: "check:effect" }],
    owners: [{ owner: "removed", root: "apps/removed", overlay: "a".repeat(64) }],
  });
  const adopt = (tree: Tree) => initializeHabitat(tree, { checksOnly: true });

  function nativeWorkspace() {
    const tree = bunRepository({
      packageManager: "bun@1.5.0",
      devDependencies: {
        eslint: "10.17.0",
        "@typescript-eslint/parser": "8.76.0",
        "@biomejs/biome": "2.6.12",
        ...Object.fromEntries(
          ["nx", "@nx/workspace", "@nx/eslint", "@nx/eslint-plugin"].map((name) => [name, "24.2.1"])
        ),
      },
      includedScripts: [],
      dependencies: { "@habitat-ai/cli": "0.35.0", "@habitat-ai/sdk": "0.35.0" },
      namedInputs: { native: ["{workspaceRoot}/native/**/*"] },
      scripts: { build: "bun native.ts" },
    });
    tree.write(policy, reviewed);
    return tree;
  }

  it.each([
    "nx",
    "@nx/node",
    "@nx/workspace",
    "@nx/js",
    "@nx/devkit",
    "@nx/eslint",
    "@nx/eslint-plugin",
    "create-nx-workspace",
  ])("requires alignment before adopting a stale %s", (name) => {
    const tree = nativeWorkspace();
    updateJson(tree, "package.json", (manifest) => {
      manifest.devDependencies[name] = "24.1.1";
      return manifest;
    });
    const write = vi.spyOn(tree, "write");
    expect(() => adopt(tree)).toThrow(
      name === "nx"
        ? "bunx nx migrate nx@24.2.1"
        : `Align ${name}@24.2.1 with nx@24.2.1 in devDependencies. Move any pending migrations.json aside. Run bunx nx report`
    );
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["2.5.3", "2.5.15", "2.6.11"])(
    "requires the author to align Biome %s before adopting checks",
    (version) => {
      const tree = nativeWorkspace();
      updateJson(tree, "package.json", (manifest) => {
        manifest.devDependencies["@biomejs/biome"] = version;
        return manifest;
      });
      tree.write("biome.json", JSON.stringify({ formatter: { indentStyle: "tab" } }));
      const write = vi.spyOn(tree, "write");
      expect(() => adopt(tree)).toThrow("Pin @biomejs/biome@2.6.12 in devDependencies");
      expect(write).not.toHaveBeenCalled();
    }
  );

  it("keeps author-owned compilers and a custom flat config during check adoption", () => {
    const tree = nativeWorkspace();
    tree.write("eslint.config.mjs", "export default [local];");
    updateJson(tree, "package.json", (manifest) => {
      delete manifest.devDependencies["@nx/eslint-plugin"];
      manifest.devDependencies.typescript = "6.0.3";
      manifest.devDependencies["@typescript-eslint/parser"] = "8.77.0";
      return manifest;
    });
    const before = readJson(tree, "package.json").devDependencies;
    adopt(tree);
    expect(readJson(tree, "package.json").devDependencies).toEqual(before);
    expect(tree.read("eslint.config.mjs", "utf8")).toBe("export default [local];");
  });

  it("accepts exact runtime pins without moving check tools into devDependencies", () => {
    const tree = nativeWorkspace();
    updateJson(tree, "package.json", (manifest) => {
      manifest.dependencies.nx = manifest.devDependencies.nx;
      delete manifest.devDependencies.nx;
      return manifest;
    });
    adopt(tree);
    expect(readJson(tree, "package.json").dependencies.nx).toBe("24.2.1");
    expect(readJson(tree, "package.json").devDependencies.nx).toBeUndefined();
  });

  it.each(["overrides", "resolutions"])(
    "refuses conflicting Nx %s before check adoption",
    (control) => {
      const tree = nativeWorkspace();
      updateJson(tree, "package.json", (manifest) => ({
        ...manifest,
        [control]: { "@nx/eslint": "24.1.1" },
      }));
      const write = vi.spyOn(tree, "write");
      expect(() => adopt(tree)).toThrow(
        "Align package.json " + control + " with @nx/eslint@24.2.1"
      );
      expect(write).not.toHaveBeenCalled();
    }
  );

  it("preserves independently versioned Cloud and unrelated author tools without installing optional plugins", () => {
    const tree = bunRepository({
      devDependencies: {
        "nx-cloud": "19.0.0",
        "@nrwl/nx-cloud": "18.0.0",
        "@nx/consumer-owned": "1.0.0",
      },
    });
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    const pins = readJson(tree, "package.json").devDependencies;
    expect(pins).toMatchObject({
      "nx-cloud": "19.0.0",
      "@nrwl/nx-cloud": "18.0.0",
      "@nx/consumer-owned": "1.0.0",
    });
    expect(pins).not.toHaveProperty("@nx/node");
  });

  it("rejects a stale Bun manager before check adoption", () => {
    const tree = nativeWorkspace();
    updateJson(tree, "package.json", (manifest) => ({ ...manifest, packageManager: "bun@1.4.5" }));
    const write = vi.spyOn(tree, "write");
    expect(() => adopt(tree)).toThrow("requires packageManager 'bun@1.5.0'");
    expect(write).not.toHaveBeenCalled();
  });

  it("upgrades a customized preset once without reapproving a lost owner", () => {
    const tree = bunRepository();
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    tree.delete(caller);
    const local = {
      [policy]: reviewed,
      ".husky/pre-push": "bun local.ts\n",
      "eslint.config.mjs": "export default [local];\n",
      "biome.json": JSON.stringify({
        files: { includes: ["**", "!generated/**"] },
        formatter: { indentStyle: "tab" },
        linter: { rules: { suspicious: { noDebugger: "warn" } } },
      }),
    };
    for (const [path, contents] of Object.entries(local)) tree.write(path, contents);
    const manifest = readJson(tree, "package.json");
    manifest.scripts = {
      ...manifest.scripts,
      check: "nx run-many -t check",
      ci: "bun local-ci.ts",
      "ci:affected": "nx affected -t build,check,test",
      prepare: "bun hooks.ts",
    };
    manifest.trustedDependencies = ["local"];
    writeJson(tree, "package.json", manifest);
    updateJson(tree, tooling, (project) => {
      project.targets.check = { executor: "nx:noop", cache: false, outputs: [] };
      project.targets.lint.inputs.push("{workspaceRoot}/config/biome/**/*");
      return project;
    });
    const commented = tree
      .read(tooling, "utf8")!
      .replace('"nx:noop"', '/* check the workspace */ "nx:noop"')
      .replace('"lint":', '// Include the local rules\n    "lint":')
      .replaceAll("\n", "\r\n");
    tree.write(tooling, commented);
    const inputs = ["...", "{workspaceRoot}/local.mjs"];
    const test = { inputs: ["default", "{workspaceRoot}/test-data/**/*"] };
    updateJson(tree, "nx.json", (nx) => {
      nx.targetDefaults.test = test;
      nx.targetDefaults["check:boundaries"] = { inputs, cache: false };
      return nx;
    });
    expect(adopt(tree)).toBeUndefined();
    expect(tree.read(tooling, "utf8")).toBe(
      commented.replace('"nx:noop"', '"@habitat-ai/cli:verify-checks"')
    );
    expect(readJson(tree, "package.json")).toEqual({
      ...manifest,
      scripts: { ...manifest.scripts, check: "bun scripts/habitat/check.mjs" },
    });
    expect(readJson(tree, tooling).targets.check).toMatchObject({
      executor: "@habitat-ai/cli:verify-checks",
      cache: false,
    });
    expect(readJson(tree, tooling).targets.lint.inputs).toContain(
      "{workspaceRoot}/config/biome/**/*"
    );
    expect(readJson(tree, "nx.json").targetDefaults).toMatchObject({
      test,
      "check:boundaries": {
        cache: false,
        inputs: [
          ...inputs,
          "{workspaceRoot}/bun.lock",
          { env: "NX_CACHE_PROJECT_GRAPH" },
          { env: "NX_WORKSPACE_DATA_DIRECTORY" },
          { fileset: "{workspaceRoot}/{projectRoot}/**/*" },
        ],
      },
    });
    for (const [path, contents] of Object.entries(local))
      expect(tree.read(path, "utf8")).toBe(contents);
    const before = tree.listChanges();
    adopt(tree);
    expect(tree.listChanges()).toEqual(before);
  });

  it("adds the tooling project to a native workspace after the author moves a custom check", () => {
    const tree = nativeWorkspace();
    updateJson(tree, "package.json", (manifest) => ({
      ...manifest,
      scripts: { ...manifest.scripts, "native-quality": "bun local.ts" },
    }));
    expect(adopt(tree)).toBeUndefined();
    expect(tree.read(caller, "utf8")).toContain("await runWorkspaceCheck()");
    expect(readJson(tree, tooling).targets.check.executor).toBe("@habitat-ai/cli:verify-checks");
    expect(readJson(tree, "nx.json")).toMatchObject({
      namedInputs: { native: ["{workspaceRoot}/native/**/*"] },
      targetDefaults: {
        check: { dependsOn: expect.arrayContaining(["check:boundaries", "check:policy"]) },
      },
    });
    expect(readJson(tree, "package.json")).toMatchObject({
      packageManager: "bun@1.5.0",
      devDependencies: { nx: "24.2.1" },
      nx: { includedScripts: [] },
      scripts: { "native-quality": "bun local.ts", check: "bun scripts/habitat/check.mjs" },
    });
    expect(tree.read(policy, "utf8")).toBe(reviewed);
    expect(readJson(tree, "package.json").scripts).not.toHaveProperty("ci:affected");
    expect(tree.exists(".husky/pre-push")).toBe(false);
    expect(tree.exists("biome.json")).toBe(false);
  });

  it("rejects indirect exclusions without changing an otherwise compatible workspace", () => {
    const tree = nativeWorkspace();
    updateJson(tree, "nx.json", (nx) => {
      nx.namedInputs.default.push("sharedGlobals");
      nx.namedInputs.sharedGlobals = ["!{projectRoot}/test/**"];
      return nx;
    });
    const before = tree.listChanges();
    expect(() => adopt(tree)).toThrow(/namedInputs.default/);
    expect(tree.listChanges()).toEqual(before);
  });

  it.each(["check:policy", "@habitat-ai/cli:check-policy", "check:boundaries"])(
    "preserves additions but refuses input replacement or exclusions in %s",
    (target) => {
      const tree = nativeWorkspace();
      for (const inputs of [
        ["{projectRoot}/package.json"],
        ["...", { fileset: "!{projectRoot}/test/**" }],
      ]) {
        updateJson(tree, "nx.json", (nx) => ({ ...nx, targetDefaults: { [target]: { inputs } } }));
        const before = tree.listChanges();
        expect(() => adopt(tree)).toThrow(target);
        expect(tree.listChanges()).toEqual(before);
      }
      const inputs = ["...", "native"];
      updateJson(tree, "nx.json", (nx) => ({ ...nx, targetDefaults: { [target]: { inputs } } }));
      expect(adopt(tree)).toBeUndefined();
      expect(readJson(tree, "nx.json").targetDefaults[target].inputs).toEqual(
        expect.arrayContaining(inputs)
      );
    }
  );

  it("checks the winning Nx policy default, including project filters and globs", () => {
    const tree = nativeWorkspace();
    writeJson(tree, "apps/removed/project.json", { name: "removed", tags: ["under-review"] });
    const wildcard = { inputs: ["{projectRoot}/package.json"] };
    const scoped = (tag: string) => ({
      filter: { projects: ["tag:" + tag], plugin: habitatConsumerBinding.nxPlugin },
      inputs: ["...", "native"],
    });
    updateJson(tree, "nx.json", (nx) => ({
      ...nx,
      targetDefaults: { "check:*": wildcard, "check:policy": [scoped("elsewhere")] },
    }));
    const before = tree.listChanges();
    expect(() => adopt(tree)).toThrow("check:*");
    expect(tree.listChanges()).toEqual(before);
    updateJson(tree, "nx.json", (nx) => {
      nx.targetDefaults["check:policy"].push(scoped("under-review"));
      return nx;
    });
    expect(adopt(tree)).toBeUndefined();
    expect(readJson(tree, "nx.json").targetDefaults["check:*"]).toEqual(wildcard);
  });

  it("checks a reviewed owner's effective aliases without changing other projects", () => {
    const tree = nativeWorkspace();
    const owner = "apps/removed/project.json";
    const excluded = { extraFiles: [{ fileset: "!{projectRoot}/test/**" }] };
    writeJson(tree, owner, { name: "removed", namedInputs: excluded });
    writeJson(tree, "apps/other/project.json", { name: "other", namedInputs: excluded });
    updateJson(tree, "nx.json", (nx) => {
      nx.namedInputs.default.push("common");
      nx.namedInputs.common = ["extraFiles"];
      nx.namedInputs.extraFiles = ["{workspaceRoot}/shared.ts"];
      return nx;
    });
    const before = tree.listChanges();
    expect(() => adopt(tree)).toThrow(/removed.*namedInputs.default/);
    expect(tree.listChanges()).toEqual(before);
    writeJson(tree, owner, { name: "removed" });
    expect(adopt(tree)).toBeUndefined();
    expect(readJson(tree, "apps/other/project.json").namedInputs).toEqual(excluded);
  });

  it("never installs a second flat config that can shadow the author's rules", () => {
    const tree = nativeWorkspace();
    tree.write("eslint.config.js", "export default [local];\n");
    const before = tree.listChanges();
    expect(() => adopt(tree)).toThrow(/eslint.config.js.*eslint.config.mjs/);
    expect(tree.listChanges()).toEqual(before);
  });

  it("reports scheduler, source coverage and policy capture conflicts together before writing", () => {
    const tree = nativeWorkspace();
    updateJson(tree, "package.json", (manifest) => ({
      ...manifest,
      scripts: { check: "bun local.ts" },
    }));
    updateJson(tree, "nx.json", (nx) => {
      nx.namedInputs.default.push("!{projectRoot}/src/**");
      nx.targetDefaults = {
        "check:policy": [
          {
            filter: { plugin: habitatConsumerBinding.nxPlugin },
            inputs: ["...", "{workspaceRoot}/scripts/required-policy.mjs"],
            options: { command: "bun scripts/required-policy.mjs capture" },
          },
        ],
      };
      return nx;
    });
    const before = tree.listChanges();
    const attempt = vi.fn(() => adopt(tree));
    expect(attempt).toThrow(/scripts.check|script 'check'/i);
    const failure = String(attempt.mock.results[0]?.value);
    expect(failure).toContain("default");
    expect(failure).toContain("check:policy");
    expect(tree.listChanges()).toEqual(before);
  });

  it.each(["scheduler", "caller", "missing", "malformed"])(
    "refuses %s conflicts before writing",
    (kind) => {
      const tree = nativeWorkspace();
      if (kind === "scheduler")
        updateJson(tree, "package.json", (manifest) => ({
          ...manifest,
          scripts: { check: "bun local.ts" },
        }));
      if (kind === "caller") tree.write(caller, "console.log('local')");
      if (kind === "missing") tree.delete(policy);
      if (kind === "malformed") tree.write(policy, '{"owners":{}}');
      const before = tree.listChanges();
      expect(() => adopt(tree)).toThrow(
        kind === "scheduler"
          ? /scripts.check|script 'check'/i
          : kind === "caller"
            ? /check.mjs/
            : /required-policy.json/
      );
      expect(tree.listChanges()).toEqual(before);
    }
  );
});

describe("Habitat Bun repository preset", () => {
  it.each([undefined, "  \n"])("keeps biome.jsonc in control when biome.json is %j", (biome) => {
    const tree = bunRepository({ biome });
    const custom = '{\n  // Product rules\n  "linter": { "enabled": true }\n}\n';
    tree.write("biome.jsonc", custom);
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow(/biome\.json .*biome\.jsonc.*@habitat-ai\/cli:init --checks-only/);
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps an existing generated biome.json and supports checks-only with biome.jsonc", () => {
    const tree = bunRepository();
    const preset = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    preset();
    const generated = tree.read("biome.json", "utf8");
    const custom = '{\n  // Product rules\n  "linter": { "enabled": true }\n}\n';
    tree.write("biome.jsonc", custom);
    preset();
    expect(tree.read("biome.json", "utf8")).toBe(generated);
    tree.delete("biome.json");
    initializeHabitat(tree, { checksOnly: true });
    expect(tree.exists("biome.json")).toBe(false);
    expect(tree.read("biome.jsonc", "utf8")).toBe(custom);
  });

  it.each(["preset", "checks-only"])("refuses a shadowed executor before %s writes", (mode) => {
    const tree = bunRepository();
    const preset = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    preset();
    const path = "scripts/habitat/project.json";
    const original = tree.read(path, "utf8")!;
    tree.write(
      path,
      original.replace(
        '"@habitat-ai/cli:verify-checks"',
        '"nx:noop", /* effective value */ "executor": "nx:noop"'
      )
    );
    const write = vi.spyOn(tree, "write");
    const upgrade =
      mode === "preset" ? preset : () => initializeHabitat(tree, { checksOnly: true });
    expect(upgrade).toThrow("duplicate keys along targets.check.executor");
    expect(write).not.toHaveBeenCalled();
  });

  it("upgrades the previous scheduler only after review and preserves local targets", () => {
    const tree = bunRepository();
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    initialize();
    const path = "scripts/habitat/project.json";
    const policy = "scripts/habitat/required-policy.json";
    const caller = "scripts/habitat/check.mjs";
    const manifest = readJson(tree, "package.json");
    manifest.scripts.check = "nx run-many -t check";
    manifest.scripts.ci = "nx run-many -t build,check,test";
    writeJson(tree, "package.json", manifest);
    const project = readJson(tree, path);
    project.targets.check = { executor: "nx:noop", cache: false, outputs: [] };
    project.targets.custom = { command: "bun custom" };
    writeJson(tree, path, project);
    const eslint = tree.read("eslint.config.mjs", "utf8") ?? "";
    tree.write(
      "eslint.config.mjs",
      eslint.slice(eslint.indexOf("import nxPlugin")).replace("  requireBoundaryGraph(),\n", "")
    );
    tree.delete(caller);
    tree.delete(policy);
    const before = tree.listChanges();
    expect(initialize).toThrow("review-policy");
    expect(tree.listChanges()).toEqual(before);
    const reviewed = JSON.stringify({ schemaVersion: 1, owners: [] });
    tree.write(policy, reviewed);
    initialize();
    expect(tree.read(policy, "utf8")).toBe(reviewed);
    expect(tree.read("eslint.config.mjs", "utf8")).toBe(eslint);
    expect(tree.read(caller, "utf8")).toContain("await runWorkspaceCheck()");
    expect(readJson(tree, path).targets).toMatchObject({
      check: { executor: "@habitat-ai/cli:verify-checks", cache: false },
      custom: project.targets.custom,
    });
    expect(readJson(tree, "package.json").scripts.check).toBe("bun scripts/habitat/check.mjs");
    tree.delete(policy);
    expect(initialize).toThrow("Restore");
    expect(tree.exists(policy)).toBe(false);
  });

  it("refreshes only the original affected command and writes nothing on repeat", () => {
    const tree = bunRepository({ scripts: { docs: "bun docs.ts" } });
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    initialize();
    const current = tree.read("package.json", "utf8");
    updateJson(tree, "package.json", (manifest) => {
      manifest.scripts["ci:affected"] = "nx affected -t build,check,test";
      return manifest;
    });

    expect(initialize()).toEqual({ packageChanged: true });
    expect(tree.read("package.json", "utf8")).toBe(current);
    const write = vi.spyOn(tree, "write");
    expect(initialize()).toEqual({ packageChanged: false });
    expect(write).not.toHaveBeenCalled();
  });

  it("identifies the prior CI capture override without rewriting consumer settings", () => {
    const tree = bunRepository();
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    initialize();
    const nx = readJson(tree, "nx.json");
    nx.targetDefaults["check:policy"] = [
      {
        filter: { plugin: "@habitat-ai/cli/nx-plugin" },
        inputs: ["...", "{workspaceRoot}/scripts/required-policy.mjs"],
        options: { command: "bun scripts/required-policy.mjs capture" },
      },
    ];
    writeJson(tree, "nx.json", nx);
    const before = tree.listChanges();
    expect(initialize).toThrow(/capture.*check:policy.*nx.json/);
    expect(tree.listChanges()).toEqual(before);
  });

  it("retains external ESLint inputs and reuses native inference on first and repeated setup", () => {
    const tree = bunRepository();
    const file = "{workspaceRoot}/config/exceptions.mjs";
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    const target = "check:boundaries";
    updateJson(tree, "nx.json", (nx) => ({
      ...nx,
      targetDefaults: { ...nx.targetDefaults, [target]: { inputs: ["...", file], cache: false } },
    }));
    initialize();
    const nx = readJson(tree, "nx.json");
    expect(nx.targetDefaults[target]).toEqual({
      inputs: [
        "...",
        file,
        "{workspaceRoot}/bun.lock",
        { env: "NX_CACHE_PROJECT_GRAPH" },
        { env: "NX_WORKSPACE_DATA_DIRECTORY" },
        { fileset: "{workspaceRoot}/{projectRoot}/**/*" },
      ],
      cache: false,
    });
    initialize();
    expect(readJson(tree, "nx.json")).toEqual(nx);
    for (const invalid of [[file], ["...", "!{projectRoot}/src/**"]]) {
      nx.targetDefaults[target].inputs = invalid;
      writeJson(tree, "nx.json", nx);
      expect(initialize).toThrow("Preserve inferred check:boundaries inputs");
    }
  });

  it.each([undefined, "24.2.1"])(
    "keeps the Nx tools aligned across repeated setup with initial pin %s",
    (pin) => {
      const tree = bunRepository();
      writeJson(tree, "package.json", { private: true, devDependencies: { nx: pin } });
      const initialize = () =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      initialize();
      const nx = pin ?? "24.2.1";
      expect(readJson(tree, "package.json")).toMatchObject({
        devDependencies: { nx, "@nx/eslint": nx, "@nx/eslint-plugin": nx },
      });
      const before = tree.listChanges();
      expect(initialize()).toEqual({ packageChanged: false });
      expect(tree.listChanges()).toEqual(before);
    }
  );

  it("creates the portable scheduler and source-quality spine", () => {
    const tree = bunRepository({ devDependencies: { nx: "24.2.1", "@nx/workspace": "24.2.1" } });

    expect(
      initializeHabitatBunRepository(tree, habitatConsumerBinding, {
        packageManager: "bun",
      })
    ).toEqual({ packageChanged: true });

    expect(readJson(tree, "package.json")).toMatchObject({
      private: true,
      type: "module",
      packageManager: "bun@1.5.0",
      nx: { includedScripts: [] },
      workspaces: presetWorkspaces,
      scripts: {
        build: "nx run-many -t build",
        check: "bun scripts/habitat/check.mjs",
        ci: "bun scripts/habitat/check.mjs --ci",
        "ci:affected": "nx affected -t build,check,test,check:policy",
        format: "nx run habitat:format",
        lint: "nx run habitat:lint",
        test: "nx run-many -t test",
        typecheck: "nx run-many -t typecheck",
      },
      devDependencies: {
        "@biomejs/biome": "2.6.12",
        "@effect/tsgo": "0.79.0",
        "@nx/eslint": "24.2.1",
        "@nx/eslint-plugin": "24.2.1",
        "@typescript-eslint/parser": "8.76.0",
        "@types/node": "26.6.12",
        "bun-types": "1.5.0",
        eslint: "10.17.0",
        nx: "24.2.1",
        typescript: "5.9.3",
      },
    });
    expect(readJson<{ readonly plugins: readonly unknown[] }>(tree, "nx.json").plugins).toEqual([
      "@habitat-ai/cli/nx-plugin",
      { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
    ]);
    expect(readJson(tree, "nx.json")).toMatchObject({
      namedInputs: {
        bunToolchain: [
          "{workspaceRoot}/package.json",
          "{workspaceRoot}/bun.lock",
          "{workspaceRoot}/bunfig.toml",
        ],
        typescriptRuntime: ["bunToolchain", "{workspaceRoot}/tsconfig.base.json"],
      },
      targetDefaults: {
        build: { cache: true, dependsOn: ["^build"] },
        check: {
          cache: false,
          dependsOn: expect.arrayContaining(["check:boundaries"]),
        },
        "diagnostics:effect": {
          cache: true,
          dependsOn: ["^build"],
          inputs: expect.arrayContaining(["default", "^default", "typescriptRuntime"]),
          options: {
            cwd: "{projectRoot}",
            command: "effect-tsgo tsc@7.1.2 --checkers 1 --noEmit --pretty false -p tsconfig.json",
          },
        },
        test: { cache: true },
        typecheck: { cache: true },
        verify: { cache: false },
      },
    });
    expect(readJson(tree, "scripts/habitat/project.json")).toMatchObject({
      name: "habitat",
      root: "scripts/habitat",
      tags: ["type:tool", "role:architecture-policy"],
      targets: {
        check: { executor: "@habitat-ai/cli:verify-checks" },
        format: { executor: "nx:run-commands" },
        lint: { executor: "nx:run-commands", cache: false, inputs: ["{workspaceRoot}/**/*"] },
      },
    });
    expect(readJson(tree, "scripts/habitat/project.json")).not.toHaveProperty("projectType");
    expect(readJson(tree, "biome.json")).toMatchObject({
      $schema: "https://biomejs.dev/schemas/2.6.12/schema.json",
      files: { includes: expect.arrayContaining(["!**/.venv/**"]) },
      overrides: [
        {
          includes: expect.arrayContaining(["**/*.{m,M}{d,D}"]),
          formatter: { enabled: false },
          linter: { enabled: false },
          assist: { enabled: false },
        },
      ],
    });
    expect(tree.read("eslint.config.mjs", "utf8")).toContain('{ ignores: ["**/dist/**"] }');
    expect(tree.read("eslint.config.mjs", "utf8")).toContain('...nxPlugin.configs["flat/base"]');
    expect(tree.read("eslint.config.mjs", "utf8")).toContain('files: ["**/*.{ts,tsx,cts,mts}"]');
    expect(tree.read("bunfig.toml", "utf8")).toContain('linker = "isolated"');
    expect(readJson(tree, "tsconfig.base.json")).toMatchObject({
      compilerOptions: {
        types: ["bun-types", "node"],
        plugins: [{ name: "@effect/language-service" }],
      },
    });
    expect(tree.exists(".habitat")).toBe(false);
    expect(tree.exists("AGENTS.md")).toBe(false);
    expect(tree.exists(".github/workflows/repository-ratchet.yml")).toBe(false);
  });

  it("extends only adopted projects and keeps the author's editor and solution choices", () => {
    const tree = bunRepository();
    const plugins = [
      { name: "editor-plugin" },
      {
        name: "@effect/language-service",
        diagnostics: true,
        diagnosticSeverity: { floatingEffect: "warning" },
      },
    ];
    writeJson(tree, "tsconfig.base.json", { compilerOptions: { plugins } });
    tree.write("tsconfig.json", '{"files":[],"references":[{"path":"apps/site"}]}');
    tree.write(".vscode/settings.json", '{"typescript.tsdk":"custom"}');
    writeJson(tree, "apps/site/project.json", {
      name: "site",
      targets: { check: { executor: "nx:noop" } },
    });
    const state = ["tsconfig.json", ".vscode/settings.json", "apps/site/project.json"].map(
      (path) => [path, tree.read(path, "utf8")] as const
    );
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "tsconfig.base.json").compilerOptions.plugins).toEqual(plugins);
    for (const [path, contents] of state) expect(tree.read(path, "utf8")).toBe(contents);
    const write = vi.spyOn(tree, "write");
    expect(
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toEqual({ packageChanged: false });
    expect(write).not.toHaveBeenCalled();
  });

  it("respects a package script even when getProjects only sees an explicit check", () => {
    const tree = bunRepository({ workspaces: ["packages/*"] });
    writeJson(tree, "packages/report/project.json", {
      name: "report",
      targets: { check: { executor: "nx:noop" } },
    });
    writeJson(tree, "packages/report/package.json", {
      name: "report",
      scripts: { "diagnostics:effect": "exit 79" },
    });
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    try {
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      const defaults = readJson(tree, "nx.json").targetDefaults;
      expect(defaults.check.dependsOn).not.toContain("diagnostics:effect");
      expect(defaults).not.toHaveProperty("diagnostics:effect");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("report:diagnostics:effect"));
    } finally {
      warn.mockRestore();
    }
  });

  it.each(["diagnostics:effect", "check:effect", "@effect/language-service", "@effect/tsgo"])(
    "respects a pre-existing owner for %s through repeated initialization",
    (owner) => {
      const tool = owner.startsWith("@");
      const tree = bunRepository({ devDependencies: tool ? { [owner]: "0.1.0" } : {} });
      if (!tool)
        writeJson(tree, "tools/quality/project.json", {
          name: "quality",
          targets: { [owner]: { command: "bun my-check" } },
        });
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
      try {
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
        expect(readJson(tree, "nx.json").targetDefaults).not.toHaveProperty("diagnostics:effect");
        expect(readJson(tree, "tsconfig.base.json").compilerOptions.plugins).toBeUndefined();
        if (tool) expect(readJson(tree, "package.json").devDependencies[owner]).toBe("0.1.0");
        else
          expect(readJson(tree, "tools/quality/project.json").targets[owner]).toEqual({
            command: "bun my-check",
          });
        const write = vi.spyOn(tree, "write");
        expect(
          initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
        ).toEqual({ packageChanged: false });
        expect(write).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    }
  );

  it.each(["devDependencies", "overrides", "resolutions"])(
    "converges with matching Bun types in %s",
    (bucket) => {
      const pins = { "bun-types": "1.5.0" };
      const tree = bunRepository({ [bucket]: pins });
      const apply = () =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      apply();
      expect(readJson(tree, "package.json")).toMatchObject({
        packageManager: "bun@1.5.0",
        devDependencies: pins,
        [bucket]: pins,
      });
      const write = vi.spyOn(tree, "write");
      expect(apply()).toEqual({ packageChanged: false });
      expect(write).not.toHaveBeenCalled();
    }
  );

  it("keeps a root tool's own pin and its child overrides separate", () => {
    const overrides = {
      nx: { typescript: "4.9.5" },
      typescript: { ".": "5.9.3" },
      eslint: { ".": "10.17.0", "some-dependency": "1.0.0" },
    };
    const tree = bunRepository({
      packageManager: "bun@1.5.0",
      devDependencies: { nx: "24.2.1", "@nx/workspace": "24.2.1" },
      overrides,
    });
    const apply = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    apply();
    expect(readJson(tree, "package.json")).toMatchObject({
      overrides,
      devDependencies: { nx: "24.2.1", typescript: "5.9.3", eslint: "10.17.0" },
    });
    const write = vi.spyOn(tree, "write");
    expect(apply()).toEqual({ packageChanged: false });
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ["nx", "23.1.1"],
    ["nx", "24.1.1"],
    ["nx", "^24.2.1"],
    ["@nx/node", "24.1.1"],
    ["@nx/workspace", "24.1.1"],
    ["@nx/devkit", "24.1.1"],
    ["@nx/js", "24.1.1"],
    ["@nx/eslint", "24.1.1"],
    ["@nx/eslint-plugin", "23.1.1"],
    ["@biomejs/biome", "2.5.3"],
    ["@typescript-eslint/parser", "8.66.0"],
    ["@types/node", "24.13.3"],
    ["@types/node", "24.19.5"],
    ["eslint", "10.0.3"],
    ["bun-types", "1.4.5"],
  ])("requires migration of %s@%s before preset writes", (name, pin) => {
    const tree = bunRepository({ devDependencies: { [name]: pin } });
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow(
      name === "nx"
        ? "Move any pending migrations.json aside. Run bunx nx migrate nx@24.2.1"
        : "bun install"
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("directs an obsolete Nx group to migrate the root first", () => {
    const tree = bunRepository({
      devDependencies: {
        "@nx/eslint": "24.1.1",
        "@nx/node": "24.1.1",
        nx: "24.1.1",
        "@nx/workspace": "24.1.1",
      },
    });
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow(/'nx@24\.1\.1'.*migrations\.json.*bunx nx migrate nx@24\.2\.1.*restore/);
    expect(write).not.toHaveBeenCalled();
  });

  it("rejects a conflicting native Nx package manager before provisioning", () => {
    const tree = bunRepository({ packageManager: "bun@1.5.0" });
    updateJson(tree, "nx.json", (nx) => ({ ...nx, cli: { packageManager: "pnpm" } }));
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow("requires Nx package manager 'bun'");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps additive workspace lint inputs across a full preset refresh", () => {
    const tree = bunRepository();
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    initialize();
    const path = "scripts/habitat/project.json";
    updateJson(tree, path, (project) => {
      project.targets.lint.inputs.push({ env: "MY_GUARD" });
      return project;
    });
    const write = vi.spyOn(tree, "write");
    initialize();
    expect(write).not.toHaveBeenCalled();
    expect(readJson(tree, path).targets.lint.inputs).toEqual([
      "{workspaceRoot}/**/*",
      { env: "MY_GUARD" },
    ]);
  });

  it("rejects a workspace lint exclusion before writing", () => {
    const tree = bunRepository();
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    initialize();
    updateJson(tree, "scripts/habitat/project.json", (project) => {
      project.targets.lint.inputs.push("!{workspaceRoot}/apps/**");
      return project;
    });
    const write = vi.spyOn(tree, "write");
    expect(initialize).toThrow("remove exclusions");
    expect(write).not.toHaveBeenCalled();
  });

  it("rejects a changed lint target before writing", () => {
    const tree = bunRepository();
    const initialize = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    initialize();
    updateJson(tree, "scripts/habitat/project.json", (project) => {
      project.targets.lint.inputs.pop();
      return project;
    });
    const write = vi.spyOn(tree, "write");
    expect(initialize).toThrow("incompatible Habitat target 'lint'");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps matching Node types pins declared in multiple dependency controls", () => {
    const pins = { "@types/node": "26.6.12" };
    const tree = bunRepository({
      devDependencies: { nx: "24.2.1", "@nx/workspace": "24.2.1", ...pins },
      overrides: pins,
      resolutions: pins,
    });

    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject({
      devDependencies: pins,
      overrides: pins,
      resolutions: pins,
    });
  });

  it.each([
    ["overrides", "@habitat-ai/cli", { "@nx/node": "24.1.1" }, "@nx/node"],
    ["overrides", "typescript@>=5", "6.0.3", "typescript"],
    ["resolutions", "typescript@5.9.3", "6.0.3", "typescript"],
    ["overrides", "typescript", { ".": "6.0.3" }, "typescript"],
    ["overrides", "typescript@5", { ".": "6.0.3" }, "typescript"],
    ["overrides", "**/typescript", "6.0.3", "typescript"],
    ["overrides", "@fixture/source>typescript@5", "6.0.3", "typescript"],
    ["overrides", "@fixture/source", { "typescript@5": "6.0.3" }, "typescript"],
    ["resolutions", "**/@fixture/source/**/typescript", "6.0.3", "typescript"],
    ["resolutions", "@fixture/source/typescript", "6.0.3", "typescript"],
    ["resolutions", "**/typescript", "6.0.3", "typescript"],
    ["overrides", "@types/node@<27", "24.19.5", "@types/node"],
    ["resolutions", "**/@types/node", "24.19.5", "@types/node"],
    ["overrides", "eslint@10", "10.0.3", "eslint"],
  ] as const)("refuses %s selector %s before writing", (control, key, selected, name) => {
    const tree = bunRepository({
      packageManager: "bun@1.5.0",
      devDependencies: { nx: "24.2.1", "@nx/workspace": "24.2.1" },
      [control]: { [key]: selected },
    });
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow(`incompatible ${control} selection for tool '${name}'`);
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["overrides", "resolutions"] as const)(
    "preserves compatible and transitive %s rules across re-entry",
    (control) => {
      const rules = {
        "typescript@<5": "4.9.5",
        "typescript@5": "5.9.3",
        "@types/node@<22": "20.19.0",
        "eslint@10": { ".": "10.17.0" },
        "other@1": { typescript: "4.9.5" },
        "other>typescript": "4.9.5",
        "**/other/**/typescript": "4.9.5",
      };
      const tree = bunRepository({
        packageManager: "bun@1.5.0",
        devDependencies: { nx: "24.2.1", "@nx/workspace": "24.2.1" },
        [control]: rules,
      });
      const apply = () =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      apply();
      expect(readJson(tree, "package.json")).toMatchObject({
        devDependencies: { typescript: "5.9.3", eslint: "10.17.0", "@types/node": "26.6.12" },
        [control]: rules,
      });
      const write = vi.spyOn(tree, "write");
      expect(apply()).toEqual({ packageChanged: false });
      expect(write).not.toHaveBeenCalled();
    }
  );

  it("preserves consumer configuration and repeats without a Tree write", () => {
    const baseline = bunRepository();
    initializeHabitatBunRepository(baseline, habitatConsumerBinding, { packageManager: "bun" });
    const biome = baseline.read("biome.json", "utf8");
    expect(biome).not.toBeNull();
    const baselineProject = readJson<{
      readonly targets: Readonly<Record<string, unknown>>;
    }>(baseline, "scripts/habitat/project.json");
    const tree = bunRepository({
      biome: biome ?? undefined,
      includedScripts: ["docs"],
      nxPlugins: ["consumer-plugin"],
      namedInputs: { docs: ["{workspaceRoot}/docs/**/*"] },
      packageManager: "bun@1.5.0",
      scripts: { docs: "bun docs.ts" },
      targetDefaults: { docs: { cache: true } },
      workspaces: ["domain/*", "domain/tools", "plugins/web/*"],
    });
    writeJson(tree, "domain/tools/package.json", { name: "@fixture/tools" });
    writeJson(tree, "plugins/web/legacy/package.json", { name: "@fixture/legacy" });
    writeJson(tree, "plugins/web/app/console/package.json", { name: "@fixture/console" });
    const habitatProject = `${JSON.stringify(
      {
        ...baselineProject,
        targets: {
          ...baselineProject.targets,
          "check:policy": { parallelism: false },
        },
      },
      null,
      2
    )}\n`;
    tree.write("scripts/habitat/project.json", habitatProject);
    tree.write(
      "scripts/habitat/required-policy.json",
      baseline.read("scripts/habitat/required-policy.json", "utf8")!
    );
    const eslint = 'export default [{ ignores: ["**/compiled/**"] }];\n';
    tree.write("eslint.config.mjs", eslint);
    writeJson(tree, "tsconfig.base.json", {
      compilerOptions: {
        paths: { "#consumer/*": ["consumer/*"] },
        target: "ES2022",
        types: ["consumer-types"],
      },
    });

    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(tree.read("biome.json", "utf8")).toBe(biome);
    expect(tree.read("eslint.config.mjs", "utf8")).toBe(eslint);
    expect(readJson(tree, "package.json")).toMatchObject({
      nx: { includedScripts: ["docs"] },
      scripts: {
        check: "bun scripts/habitat/check.mjs",
        docs: "bun docs.ts",
      },
      workspaces: [...presetWorkspaces, "domain/*", "domain/tools", "plugins/web/*"],
    });
    expect(readJson<{ readonly plugins: readonly unknown[] }>(tree, "nx.json").plugins).toEqual([
      "consumer-plugin",
      "@habitat-ai/cli/nx-plugin",
      { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
    ]);
    expect(readJson(tree, "nx.json")).toMatchObject({
      namedInputs: { docs: ["{workspaceRoot}/docs/**/*"] },
      targetDefaults: { docs: { cache: true } },
    });
    expect(tree.read("scripts/habitat/project.json", "utf8")).toBe(habitatProject);
    expect(readJson(tree, "tsconfig.base.json")).toMatchObject({
      compilerOptions: {
        module: "ESNext",
        paths: { "#consumer/*": ["consumer/*"] },
        target: "ES2022",
        types: ["bun-types", "node", "consumer-types"],
      },
    });

    const before = tree.listChanges();
    const write = vi.spyOn(tree, "write");
    expect(
      initializeHabitatBunRepository(tree, habitatConsumerBinding, {
        packageManager: "bun",
      })
    ).toEqual({ packageChanged: false });
    expect(write).not.toHaveBeenCalled();
    expect(tree.listChanges()).toEqual(before);
  });

  it("keeps fixture, unsupported, and deeper paths outside fresh preset membership", () => {
    const tree = bunRepository();
    for (const directory of [
      "plugins/server/mcp/catalog",
      "plugins/server/mcp/catalog/test/fixture",
      "plugins/server/unsupported/catalog",
      "plugins/web/legacy",
      "test/fixtures/plugins/server/mcp/catalog",
    ]) {
      writeJson(tree, `${directory}/package.json`, { name: "@fixture/catalog" });
    }

    expect(
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toEqual({ packageChanged: true });
  });

  it("keeps existing exclusions effective for newly selected workspaces", () => {
    const exclusion = "!plugins/server/mcp/scratch";
    const tree = bunRepository({ workspaces: [exclusion] });
    writeJson(tree, "plugins/server/mcp/catalog/package.json", { name: "@fixture/catalog" });
    writeJson(tree, "plugins/server/mcp/scratch/package.json", { name: "@fixture/catalog" });

    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject({
      workspaces: [...presetWorkspaces, exclusion],
    });
  });

  it.each([
    {
      label: "two newly admitted workspaces",
      workspaces: [],
      first: "plugins/agent/tools/catalog/package.json",
      second: "plugins/server/mcp/catalog/package.json",
    },
    {
      label: "a new workspace and an existing custom workspace",
      workspaces: ["./domain/*", "domain/catalog"],
      first: "plugins/server/mcp/catalog/package.json",
      second: "domain/catalog/package.json",
    },
  ])(
    "refuses duplicate Bun package names between $label before writing",
    ({ workspaces, first, second }) => {
      const tree = bunRepository({ workspaces });
      writeJson(tree, first, { name: "@fixture/catalog" });
      writeJson(tree, second, { name: "@fixture/catalog" });
      const before = tree.listChanges();
      const write = vi.spyOn(tree, "write");

      expect(() =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
      ).toThrow(
        `duplicate Bun workspace package '@fixture/catalog' at '${first}' and '${second}'.`
      );
      expect(write).not.toHaveBeenCalled();
      expect(tree.listChanges()).toEqual(before);
    }
  );

  it("checks disk members ignored by Nx and Git against packages staged by a generator", () => {
    const root = mkdtempSync(join(tmpdir(), "habitat-bun-members-"));
    try {
      const existing = "domain/other";
      mkdirSync(join(root, existing), { recursive: true });
      writeFileSync(join(root, ".gitignore"), `${existing}/\n`);
      writeFileSync(join(root, ".nxignore"), `${existing}/\n`);
      writeFileSync(join(root, "lerna.json"), JSON.stringify({ packages: ["domain/*"] }));
      writeFileSync(
        join(root, existing, "package.json"),
        JSON.stringify({ name: "@fixture/other" })
      );
      const tree = new FsTree(root, false);
      writeJson(tree, "package.json", { private: true, workspaces: ["./domain/*"] });
      writeJson(tree, "nx.json", {});
      writeJson(tree, "packages/added/package.json", { name: "@fixture/other" });
      const before = tree.listChanges();
      expect(() =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
      ).toThrow(
        "duplicate Bun workspace package '@fixture/other' at 'packages/added/package.json' and 'domain/other/package.json'"
      );
      expect(tree.listChanges()).toEqual(before);
    } finally {
      rmSync(root, { recursive: true });
    }
  });

  it("retains an explicit Bun member covered by a negative glob", () => {
    const tree = bunRepository({ workspaces: ["domain/other", "!domain/*"] });
    writeJson(tree, "domain/other/package.json", { name: "@fixture/other" });
    writeJson(tree, "plugins/server/mcp/added/package.json", { name: "@fixture/other" });
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow("duplicate Bun workspace package '@fixture/other'");
  });

  it("completes empty foundation placeholders", () => {
    const tree = bunRepository({ biome: "" });
    tree.write("bunfig.toml", "\n");
    tree.write("tsconfig.base.json", "\n");
    tree.write("scripts/habitat/project.json", "\n");

    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });

    expect(readJson(tree, "biome.json")).toHaveProperty("linter.enabled", true);
    expect(tree.read("bunfig.toml", "utf8")).toContain('linker = "isolated"');
    expect(readJson(tree, "tsconfig.base.json")).toMatchObject({
      compilerOptions: { types: ["bun-types", "node"] },
    });
    expect(readJson(tree, "scripts/habitat/project.json")).toMatchObject({
      name: "habitat",
      root: "scripts/habitat",
    });
  });

  it("converges the native Nx custom-preset bootstrap", () => {
    const tree = bunRepository({
      namedInputs: {
        default: ["{projectRoot}/**/*", "sharedGlobals"],
        production: ["default"],
        sharedGlobals: [],
      },
    });

    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });

    expect(readJson(tree, "nx.json")).toMatchObject({
      namedInputs: {
        default: ["{projectRoot}/**/*", "!{projectRoot}/dist/**", "!{projectRoot}/coverage/**"],
        production: [
          "default",
          "!{projectRoot}/test/**",
          "!{projectRoot}/**/*.test.*",
          "!{projectRoot}/**/*.spec.*",
        ],
        sharedGlobals: [],
      },
    });
  });

  it.each([
    {
      label: "missing package-manager selection",
      tree: () => bunRepository(),
      options: {} as HabitatRepositoryPresetOptions,
      message: "requires Bun; received 'undefined'",
    },
    {
      label: "non-Bun preset",
      tree: () => bunRepository(),
      options: { packageManager: "npm" },
      message: "requires Bun; received 'npm'",
    },
    {
      label: "non-Bun package authority",
      tree: () => bunRepository({ packageManager: "pnpm@10.0.0" }),
      options: { packageManager: "bun" },
      message: "requires packageManager 'bun@1.5.0'",
    },
    {
      label: "incompatible Bun version",
      tree: () => bunRepository({ packageManager: "bun@1.2.0" }),
      options: { packageManager: "bun" },
      message: "requires packageManager 'bun@1.5.0'",
    },
    {
      label: "Bun types incompatible with the selected manager",
      tree: () =>
        bunRepository({
          packageManager: "bun@1.5.0",
          devDependencies: { "bun-types": "1.3.14" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible tool dependency 'bun-types@1.3.14'",
    },
    {
      label: "Bun types override incompatible with the selected manager",
      tree: () =>
        bunRepository({
          packageManager: "bun@1.5.0",
          overrides: { "bun-types": "1.3.14" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool 'bun-types'",
    },
    {
      label: "incompatible Bun type pin without a selected manager",
      tree: () => bunRepository({ devDependencies: { "bun-types": "^1.3.14" } }),
      options: { packageManager: "bun" },
      message: "found incompatible tool dependency 'bun-types@^1.3.14'",
    },
    {
      label: "incompatible Bun override without a declared manager",
      tree: () =>
        bunRepository({
          devDependencies: { "bun-types": "1.5.0" },
          overrides: { "bun-types": "1.4.5" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool 'bun-types'",
    },
    {
      label: "alternate package-manager artifact",
      tree: () => {
        const tree = bunRepository();
        tree.write("package-lock.json", "{}\n");
        return tree;
      },
      options: { packageManager: "bun" },
      message: "refuses alternate package-manager artifact 'package-lock.json'",
    },
    {
      label: "root script inference",
      tree: () => bunRepository({ includedScripts: ["check"] }),
      options: { packageManager: "bun" },
      message: "requires nx.includedScripts to exclude scheduler script 'check'",
    },
    {
      label: "incompatible scheduler script",
      tree: () => bunRepository({ scripts: { check: "bun consumer-check.ts" } }),
      options: { packageManager: "bun" },
      message: "found incompatible root scheduler script 'check'",
    },
    {
      label: "custom affected command",
      tree: () =>
        bunRepository({
          scripts: { "ci:affected": "nx affected -t build,check,test --base=main" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible root scheduler script 'ci:affected'",
    },
    {
      label: "affected script inferred as a root target",
      tree: () => bunRepository({ includedScripts: ["ci:affected"] }),
      options: { packageManager: "bun" },
      message: "requires nx.includedScripts to exclude scheduler script 'ci:affected'",
    },
    {
      label: "Biome override conflicts with the declared version",
      tree: () =>
        bunRepository({
          devDependencies: { "@biomejs/biome": "2.6.12" },
          overrides: { "@biomejs/biome": "2.5.3" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool '@biomejs/biome'",
    },
    {
      label: "Biome schema conflicts with the selected version",
      tree: () => {
        const baseline = bunRepository();
        initializeHabitatBunRepository(baseline, habitatConsumerBinding, { packageManager: "bun" });
        return bunRepository({
          biome: baseline.read("biome.json", "utf8")?.replace("2.6.12", "2.5.3"),
          devDependencies: { "@biomejs/biome": "2.6.12" },
        });
      },
      options: { packageManager: "bun" },
      message: "found incompatible foundation file 'biome.json'",
    },
    {
      label: "misplaced foundation tool",
      tree: () => bunRepository({ dependencies: { "@biomejs/biome": "2.5.3" } }),
      options: { packageManager: "bun" },
      message: "requires tool dependency '@biomejs/biome' in devDependencies",
    },
    {
      label: "incompatible foundation tool",
      tree: () => {
        const tree = bunRepository();
        const packageJson = readJson<Record<string, unknown>>(tree, "package.json");
        writeJson(tree, "package.json", {
          ...packageJson,
          devDependencies: {
            ...(packageJson.devDependencies as Readonly<Record<string, string>>),
            typescript: "4.9.5",
          },
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "found incompatible tool dependency 'typescript@4.9.5'",
    },
    {
      label: "incompatible Bun override",
      tree: () => bunRepository({ overrides: { typescript: "4.9.5" } }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool 'typescript'",
    },
    {
      label: "incompatible Bun resolution",
      tree: () => bunRepository({ resolutions: { typescript: "4.9.5" } }),
      options: { packageManager: "bun" },
      message: "found incompatible resolutions selection for tool 'typescript'",
    },
    {
      label: "conflicting ESLint pins",
      tree: () =>
        bunRepository({
          devDependencies: { nx: "24.2.1", "@nx/workspace": "24.2.1", eslint: "10.17.0" },
          overrides: { eslint: "10.0.3" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool 'eslint'",
    },
    {
      label: "parser version range",
      tree: () => bunRepository({ resolutions: { "@typescript-eslint/parser": "^8.76.0" } }),
      options: { packageManager: "bun" },
      message: "found incompatible resolutions selection for tool '@typescript-eslint/parser'",
    },
    {
      label: "Node types version range",
      tree: () => bunRepository({ overrides: { "@types/node": "~26.6.12" } }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool '@types/node'",
    },
    {
      label: "malformed Node types resolution",
      tree: () => bunRepository({ resolutions: { "@types/node": { version: "26.6.12" } } }),
      options: { packageManager: "bun" },
      message: "found incompatible resolutions selection for tool '@types/node'",
    },
    {
      label: "conflicting Node types dependency and override pins",
      tree: () =>
        bunRepository({
          devDependencies: { "@types/node": "26.6.12" },
          overrides: { "@types/node": "24.13.3" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool '@types/node'",
    },
    {
      label: "conflicting Node types override and resolution pins",
      tree: () =>
        bunRepository({
          overrides: { "@types/node": "26.6.12" },
          resolutions: { "@types/node": "24.13.3" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible resolutions selection for tool '@types/node'",
    },
    {
      label: "patched Node types foundation tool",
      tree: () =>
        bunRepository({
          patchedDependencies: { "@types/node@26.6.12": "patches/@types+node@26.6.12.patch" },
        }),
      options: { packageManager: "bun" },
      message: "refuses patched foundation tool '@types/node@26.6.12'",
    },
    {
      label: "patched foundation tool",
      tree: () =>
        bunRepository({
          patchedDependencies: { "typescript@5.9.3": "patches/typescript@5.9.3.patch" },
        }),
      options: { packageManager: "bun" },
      message: "refuses patched foundation tool 'typescript@5.9.3'",
    },
    {
      label: "incompatible Biome foundation",
      tree: () => bunRepository({ biome: '{ "linter": { "enabled": false } }\n' }),
      options: { packageManager: "bun" },
      message:
        /biome\.json.*bunx --no-install biome migrate\. .*nested.*--write.*init --checks-only/,
    },
    {
      label: "incompatible Bun foundation",
      tree: () => {
        const tree = bunRepository();
        tree.write("bunfig.toml", '[install]\nlinker = "hoisted"\n');
        return tree;
      },
      options: { packageManager: "bun" },
      message: "found incompatible foundation file 'bunfig.toml'",
    },
    {
      label: "incompatible reserved named input",
      tree: () => bunRepository({ namedInputs: { typescriptRuntime: ["{workspaceRoot}/other"] } }),
      options: { packageManager: "bun" },
      message: "found incompatible Nx named input 'typescriptRuntime'",
    },
    {
      label: "incompatible reserved target default",
      tree: () => bunRepository({ targetDefaults: { check: { cache: true } } }),
      options: { packageManager: "bun" },
      message: "found incompatible Nx target default 'check'",
    },
    {
      label: "incompatible TypeScript foundation",
      tree: () => {
        const tree = bunRepository();
        writeJson(tree, "tsconfig.base.json", { compilerOptions: { strict: false } });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "found incompatible TypeScript compiler option 'strict'",
    },
    {
      label: "duplicate Habitat plugin",
      tree: () =>
        bunRepository({
          nxPlugins: ["@habitat-ai/cli/nx-plugin", "@habitat-ai/cli/nx-plugin"],
        }),
      options: { packageManager: "bun" },
      message: "multiple Habitat Nx plugin registrations",
    },
    {
      label: "incompatible Habitat project",
      tree: () => {
        const tree = bunRepository();
        writeJson(tree, "scripts/habitat/project.json", {
          name: "habitat",
          root: "scripts/habitat",
          tags: ["type:tool", "role:architecture-policy"],
          targets: { lint: { executor: "nx:noop" } },
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "has incompatible Habitat target 'check'",
    },
    {
      label: "incompatible Habitat target behavior",
      tree: () => {
        const tree = bunRepository();
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
        const project = readJson<{
          readonly targets: Readonly<Record<string, unknown>>;
        }>(tree, "scripts/habitat/project.json");
        writeJson(tree, "scripts/habitat/project.json", {
          ...project,
          targets: {
            ...project.targets,
            lint: {
              executor: "nx:run-commands",
              cache: true,
              options: { command: "biome lint --diagnostic-level=error ." },
            },
          },
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "has incompatible Habitat target 'lint'",
    },
    {
      label: "incompatible Habitat classification",
      tree: () => {
        const tree = bunRepository();
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
        const project = readJson<Record<string, unknown>>(tree, "scripts/habitat/project.json");
        writeJson(tree, "scripts/habitat/project.json", {
          ...project,
          tags: ["consumer-policy"],
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "is not a compatible Habitat policy project",
    },
    {
      label: "projectType inference",
      tree: () => {
        const tree = bunRepository();
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
        const project = readJson<Record<string, unknown>>(tree, "scripts/habitat/project.json");
        writeJson(tree, "scripts/habitat/project.json", {
          ...project,
          projectType: "application",
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "must not declare projectType",
    },
    {
      label: "conflicting Habitat project root",
      tree: () => {
        const tree = bunRepository();
        writeJson(tree, "tools/other/project.json", {
          name: "habitat",
          root: "tools/other",
          targets: {},
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "found project 'habitat' at incompatible root 'tools/other'",
    },
    {
      label: "conflicting owner at Habitat project root",
      tree: () => {
        const tree = bunRepository();
        writeJson(tree, "scripts/habitat/project.json", {
          name: "consumer-policy",
          root: "scripts/habitat",
          targets: {},
        });
        return tree;
      },
      options: { packageManager: "bun" },
      message: "found root 'scripts/habitat' owned by incompatible project 'consumer-policy'",
    },
  ])("refuses $label before the first Tree write", ({ tree: createTree, options, message }) => {
    const tree = createTree();
    const write = vi.spyOn(tree, "write");

    expect(() => initializeHabitatBunRepository(tree, habitatConsumerBinding, options)).toThrow(
      message
    );
    expect(write).not.toHaveBeenCalled();
  });
});
