import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { logger, readJson, type Tree, updateJson, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { FsTree } from "nx/src/generators/tree";
import { describe, expect, it, vi } from "vitest";
import initializeHabitat from "../../src/generators/init";
import migrateRepositoryFoundation from "../../src/migrations/0-5-7-repository-foundation";
import migrateProjectChecks from "../../src/migrations/0-25-0-project-checks";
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
      nx: "23.1.1",
      "@nx/workspace": "23.1.1",
      ...input?.devDependencies,
    },
  });
  if (input?.biome !== undefined) tree.write("biome.json", input.biome);
  return tree;
}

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
      packageManager: "bun@1.4.4",
      devDependencies: {
        eslint: "10.17.0",
        "@typescript-eslint/parser": "8.76.0",
        "@biomejs/biome": "2.5.15",
        ...Object.fromEntries(
          ["nx", "@nx/workspace", "@nx/eslint", "@nx/eslint-plugin"].map((name) => [name, "24.0.2"])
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
      }),
    };
    for (const [path, contents] of Object.entries(local)) tree.write(path, contents);
    const manifest = readJson(tree, "package.json");
    manifest.scripts = {
      ...manifest.scripts,
      check: "nx run-many -t check",
      ci: "bun local-ci.ts",
      prepare: "bun hooks.ts",
    };
    manifest.trustedDependencies = ["local"];
    writeJson(tree, "package.json", manifest);
    updateJson(tree, tooling, (project) => {
      project.targets.check = { executor: "nx:noop", cache: false, outputs: [] };
      project.targets.lint.inputs.push("{workspaceRoot}/config/biome/**/*");
      return project;
    });
    const inputs = ["...", "{workspaceRoot}/local.mjs"];
    const test = { inputs: ["default", "{workspaceRoot}/test-data/**/*"] };
    updateJson(tree, "nx.json", (nx) => {
      nx.targetDefaults.test = test;
      nx.targetDefaults["check:boundaries"] = { inputs };
      return nx;
    });
    expect(adopt(tree)).toBeUndefined();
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
        inputs: expect.arrayContaining([
          ...inputs,
          { env: "NX_CACHE_PROJECT_GRAPH" },
          { env: "NX_WORKSPACE_DATA_DIRECTORY" },
        ]),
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
      packageManager: "bun@1.4.4",
      devDependencies: { nx: "24.0.2" },
      nx: { includedScripts: [] },
      scripts: { "native-quality": "bun local.ts", check: "bun scripts/habitat/check.mjs" },
    });
    expect(tree.read(policy, "utf8")).toBe(reviewed);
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

  it.each([undefined, "24.1.1", "24.2.1"])(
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
        "ci:affected": "nx affected -t build,check,test",
        format: "nx run habitat:format",
        lint: "nx run habitat:lint",
        test: "nx run-many -t test",
        typecheck: "nx run-many -t typecheck",
      },
      devDependencies: {
        "@biomejs/biome": "2.5.15",
        "@effect/tsgo": "0.79.0",
        "@nx/eslint": "24.2.1",
        "@nx/eslint-plugin": "24.2.1",
        "@typescript-eslint/parser": "8.76.0",
        "@types/node": "24.19.5",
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
        lint: { executor: "nx:run-commands" },
      },
    });
    expect(readJson(tree, "scripts/habitat/project.json")).not.toHaveProperty("projectType");
    expect(readJson(tree, "biome.json")).toMatchObject({
      files: { includes: expect.arrayContaining(["!**/.venv/**"]) },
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
    expect(migrateProjectChecks(tree)).toBeUndefined();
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
      migrateProjectChecks(tree);
      const defaults = readJson(tree, "nx.json").targetDefaults;
      expect(defaults.check.dependsOn).not.toContain("diagnostics:effect");
      expect(defaults).not.toHaveProperty("diagnostics:effect");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("report:diagnostics:effect"));
    } finally {
      warn.mockRestore();
    }
  });

  it.each(["diagnostics:effect", "check:effect", "@effect/language-service", "@effect/tsgo"])(
    "respects a pre-existing owner for %s through initialization and migration",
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
        expect(migrateProjectChecks(tree)).toBeUndefined();
        expect(write).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    }
  );

  it("leaves standalone CLI users alone and adds workspaces without resetting custom checks", () => {
    const tree = bunRepository({ nxPlugins: ["@habitat-ai/cli/nx-plugin"] });
    const before = tree.listChanges();
    expect(migrateProjectChecks(tree)).toBeUndefined();
    expect(tree.listChanges()).toEqual(before);
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    updateJson(tree, "nx.json", (nx) => {
      delete nx.targetDefaults["diagnostics:effect"];
      nx.targetDefaults.check.dependsOn = ["typecheck", "check:effect"];
      return nx;
    });
    updateJson(tree, "package.json", (manifest) => {
      delete manifest.devDependencies["@effect/tsgo"];
      manifest.workspaces = ["apps/*", "packages/*", "!plugins/server/mcp/local"];
      return manifest;
    });
    tree.write("tsconfig.base.json", '{"compilerOptions":{"strict":true}}');
    tree.write("eslint.config.mjs", "export default [];");
    const nxBefore = tree.read("nx.json", "utf8");
    expect(migrateProjectChecks(tree)).toEqual([expect.stringContaining("bun install")]);
    expect(readJson(tree, "package.json").workspaces).toEqual([
      ...presetWorkspaces,
      "!plugins/server/mcp/local",
    ]);
    expect(readJson(tree, "package.json").devDependencies["@effect/tsgo"]).toBeUndefined();
    expect(tree.read("nx.json", "utf8")).toBe(nxBefore);
    expect(tree.read("tsconfig.base.json", "utf8")).toBe('{"compilerOptions":{"strict":true}}');
    expect(tree.read("eslint.config.mjs", "utf8")).toBe("export default [];");
    expect(migrateProjectChecks(tree)).toBeUndefined();
  });

  it.each(["1.3.14", "1.4.5", "1.5.0"])(
    "preserves Bun %s and its matching type pin across preset initialization",
    (version) => {
      const tree = bunRepository({
        packageManager: `bun@${version}`,
        devDependencies: { "bun-types": version },
      });
      tree.write("bun.lock", '{ "lockfileVersion": 1, }');

      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      expect(readJson(tree, "package.json")).toMatchObject({
        packageManager: `bun@${version}`,
        devDependencies: { "bun-types": version },
      });
      const before = tree.listChanges();
      expect(
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
      ).toEqual({ packageChanged: false });
      expect(tree.listChanges()).toEqual(before);
    }
  );

  it.each([
    { version: "1.3.14", input: { devDependencies: { "bun-types": "1.3.14" } } },
    { version: "1.4.5", input: { devDependencies: { "bun-types": "1.4.5" } } },
    { version: "1.5.0", input: { devDependencies: { "bun-types": "1.5.0" } } },
    { version: "1.3.14", input: { overrides: { "bun-types": "1.3.14" } } },
    { version: "1.4.5", input: { resolutions: { "bun-types": "1.4.5" } } },
  ])("infers Bun $version from an existing type pin and converges", ({ version, input }) => {
    const tree = bunRepository(input);
    tree.write("bun.lock", '{ "lockfileVersion": 1, }');

    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject({
      packageManager: `bun@${version}`,
      devDependencies: { "bun-types": version },
    });
    const before = tree.listChanges();
    expect(
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toEqual({ packageChanged: false });
    expect(tree.listChanges()).toEqual(before);
  });

  it.each([
    ["1.4.5", { overrides: { "typescript@<5": "4.9.5" } }],
    ["1.5.0", { resolutions: { "other/dep": "3.0.0" } }],
    ["1.5.0", { overrides: { other: { dep: "3.0.0" } } }],
  ] as const)("refuses rules that force a v3 lock with Bun %s and legacy Nx", (version, rules) => {
    const tree = bunRepository({ packageManager: `bun@${version}`, ...rules });
    writeJson(tree, "bun.lock", { lockfileVersion: 1 });
    const write = vi.spyOn(tree, "write");
    expect(() =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
    ).toThrow("version 3 bun.lock");
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps a root tool's own pin and its child overrides separate", () => {
    const overrides = {
      nx: { typescript: "4.9.5" },
      typescript: { ".": "5.9.3" },
      eslint: { ".": "10.0.3", "some-dependency": "1.0.0" },
    };
    const tree = bunRepository({
      packageManager: "bun@1.5.0",
      devDependencies: { nx: "24.1.1", "@nx/workspace": "24.1.1" },
      overrides,
    });
    const apply = () =>
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    apply();
    expect(readJson(tree, "package.json")).toMatchObject({
      overrides,
      devDependencies: { nx: "24.1.1", typescript: "5.9.3", eslint: "10.0.3" },
    });
    const write = vi.spyOn(tree, "write");
    expect(apply()).toEqual({ packageChanged: false });
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps simple rules in a retained version 1 lock", () => {
    const overrides = { "@types/node": "24.19.5", "**/other": "2.1.0" };
    const tree = bunRepository({ packageManager: "bun@1.5.0", overrides });
    writeJson(tree, "bun.lock", { lockfileVersion: 1 });
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject({ overrides });
  });

  it("keeps the original tool versions for an unpinned Nx 23.1.1 foundation", () => {
    const tree = bunRepository();
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject({
      packageManager: "bun@1.3.14",
      devDependencies: {
        nx: "23.1.1",
        "@biomejs/biome": "2.5.3",
        "bun-types": "1.3.14",
        "@types/node": "24.13.3",
        "@typescript-eslint/parser": "8.66.0",
        eslint: "10.0.3",
        typescript: "5.9.3",
      },
    });
  });

  describe.each(["devDependencies", "overrides", "resolutions"] as const)(
    "existing %s Node types selections",
    (bucket) => {
      it.each([
        ["23.1.1", "24.13.3"],
        ["23.1.1", "24.19.5"],
        ["24.1.1", "24.13.3"],
        ["24.1.1", "24.19.5"],
      ] as const)("preserves Nx %s and Node types %s across re-entry", (nxVersion, version) => {
        const selection = { "@types/node": version };
        const tree = bunRepository({
          ...(bucket === "devDependencies" ? {} : { [bucket]: selection }),
          devDependencies: {
            nx: nxVersion,
            "@nx/workspace": nxVersion,
            ...(bucket === "devDependencies" ? selection : {}),
          },
        });

        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
        const packageJson = readJson(tree, "package.json");
        expect(packageJson).toMatchObject({ [bucket]: selection });
        expect(packageJson).toMatchObject({
          devDependencies: { nx: nxVersion, "@types/node": version, typescript: "5.9.3" },
        });
        const before = tree.listChanges();
        expect(
          initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
        ).toEqual({ packageChanged: false });
        expect(tree.listChanges()).toEqual(before);
      });
    }
  );

  it.each([
    ["24.1.1", "10.0.3", "8.66.0"],
    ["24.1.1", "10.0.3", "8.76.0"],
    ["23.1.1", "10.17.0", "8.66.0"],
    ["23.1.1", "10.17.0", "8.76.0"],
  ])(
    "honors Nx %s with ESLint %s and parser %s from overrides and resolutions",
    (nx, eslint, parser) => {
      const pins = { eslint, "@typescript-eslint/parser": parser };
      const tree = bunRepository({
        devDependencies: { nx, "@nx/workspace": nx },
        overrides: { eslint },
        resolutions: { "@typescript-eslint/parser": parser },
      });
      initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      expect(readJson(tree, "package.json")).toMatchObject({
        devDependencies: pins,
        overrides: { eslint },
        resolutions: { "@typescript-eslint/parser": parser },
      });
      const before = tree.listChanges();
      expect(
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
      ).toEqual({ packageChanged: false });
      expect(tree.listChanges()).toEqual(before);
    }
  );

  it.each([
    ["24.1.1", "2.5.3"],
    ["23.1.1", "2.5.15"],
  ])("preserves Nx %s with a selected Biome %s and matching schema", (nx, version) => {
    const tree = bunRepository({
      devDependencies: { nx, "@nx/workspace": nx },
      overrides: { "@biomejs/biome": version },
    });
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(readJson(tree, "package.json")).toMatchObject({
      devDependencies: { "@biomejs/biome": version },
    });
    expect(readJson(tree, "biome.json")).toMatchObject({
      $schema: `https://biomejs.dev/schemas/${version}/schema.json`,
    });
    const before = tree.listChanges();
    initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
    expect(tree.listChanges()).toEqual(before);
  });

  it.each(["23.1.1", "24.1.1"])(
    "accepts original 2.5.3 lint inputs on Nx %s and rejects a changed target",
    (nx) => {
      const tree = bunRepository({
        devDependencies: { nx, "@nx/workspace": nx, "@biomejs/biome": "2.5.3" },
      });
      const initialize = () =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      initialize();
      const path = "scripts/habitat/project.json";
      const project = readJson<{ targets: { lint: { inputs: string[] } } }>(tree, path);
      project.targets.lint.inputs = [
        "{workspaceRoot}/**/*.{js,mjs,jsx,cjs,ts,mts,cts,tsx,json,jsonld,webapp,webmanifest,jsonc,code-snippets,code-workspace,sublime-build,sublime-commands,sublime-completions,sublime-keymap,sublime-macro,sublime-menu,sublime-mousemap,sublime-project,sublime-settings,sublime-theme,sublime-workspace,sublime_metrics,sublime_session,css,graphqls,graphql,gql,html,svg,astro,vue,svelte,grit}",
        "{workspaceRoot}/**/{.all-contributorsrc,.arcconfig,.auto-changelog,.bowerrc,.c8rc,.htmlhintrc,.imgbotconfig,.jslintrc,.nycrc,.tern-config,.tern-project,.vuerc,.watchmanconfig,.ember-cli,.jscsrc,.jshintrc,.babelrc,.hintrc,.swcrc,mcmod.info}",
        "{workspaceRoot}/.editorconfig",
        "{workspaceRoot}/.gitignore",
        "{workspaceRoot}/biome.json",
        "bunToolchain",
      ];
      writeJson(tree, path, project);
      const before = tree.listChanges();
      expect(initialize()).toEqual({ packageChanged: false });
      expect(tree.listChanges()).toEqual(before);

      project.targets.lint.inputs.pop();
      writeJson(tree, path, project);
      const changed = tree.listChanges();
      expect(initialize).toThrow("incompatible Habitat target 'lint'");
      expect(tree.listChanges()).toEqual(changed);
    }
  );

  it("keeps matching legacy Node types pins declared in multiple dependency controls", () => {
    const pins = { "@types/node": "24.13.3" };
    const tree = bunRepository({
      devDependencies: { nx: "24.1.1", "@nx/workspace": "24.1.1", ...pins },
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
    ["1.4.5", undefined],
    ["1.5.0", 2],
    ["1.3.14", 2],
  ] as const)(
    "refuses an incompatible Nx 23.1.1 foundation with Bun %s and lock version %s before writes",
    (version, lockfileVersion) => {
      const tree = bunRepository({ packageManager: `bun@${version}` });
      if (lockfileVersion !== undefined) writeJson(tree, "bun.lock", { lockfileVersion });
      const before = tree.listChanges();
      expect(() =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" })
      ).toThrow("Nx 23.1.1 requires a version 1 bun.lock");
      expect(tree.listChanges()).toEqual(before);
    }
  );

  it.each(["23.1.0", "23.1.1"])(
    "migrates the prior boundary-free repository foundation from Nx %s",
    (nxVersion) => {
      const tree = bunRepository({
        packageManager: "bun@1.3.14",
        nxPlugins: ["@habitat-ai/cli/nx-plugin"],
        targetDefaults: {
          check: {
            cache: false,
            dependsOn: [
              { projects: ["habitat"], target: "lint" },
              "typecheck",
              "verify",
              "check:policy",
              "^check",
            ],
            outputs: [],
          },
        },
      });
      const packageJson = readJson<Record<string, unknown>>(tree, "package.json");
      writeJson(tree, "package.json", {
        ...packageJson,
        devDependencies: {
          ...(packageJson.devDependencies as Record<string, string>),
          "@nx/workspace": nxVersion,
          nx: nxVersion,
        },
      });

      expect(migrateRepositoryFoundation(tree)).toEqual(expect.any(Function));

      expect(readJson<{ readonly plugins: readonly unknown[] }>(tree, "nx.json").plugins).toEqual([
        "@habitat-ai/cli/nx-plugin",
        { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
      ]);
      expect(readJson(tree, "nx.json")).toMatchObject({
        targetDefaults: {
          check: { dependsOn: expect.arrayContaining(["check:boundaries"]) },
        },
      });
      expect(readJson(tree, "package.json")).toMatchObject({
        packageManager: "bun@1.3.14",
        devDependencies: {
          "bun-types": "1.3.14",
          "@nx/eslint": "23.1.1",
          "@nx/eslint-plugin": "23.1.1",
          "@nx/workspace": "23.1.1",
          "@typescript-eslint/parser": "8.66.0",
          eslint: "10.0.3",
          nx: "23.1.1",
        },
      });
      expect(tree.read("eslint.config.mjs", "utf8")).toContain("@nx/enforce-module-boundaries");

      const migratedPackage = tree.read("package.json", "utf8");
      const migratedNx = tree.read("nx.json", "utf8");
      expect(migrateRepositoryFoundation(tree)).toBeUndefined();
      expect(tree.read("package.json", "utf8")).toBe(migratedPackage);
      expect(tree.read("nx.json", "utf8")).toBe(migratedNx);
    }
  );

  it("does not rewrite an unrecognized Nx workspace version", () => {
    const tree = bunRepository({
      packageManager: "bun@1.3.14",
      nxPlugins: ["@habitat-ai/cli/nx-plugin"],
      targetDefaults: {
        check: {
          cache: false,
          dependsOn: [
            { projects: ["habitat"], target: "lint" },
            "typecheck",
            "verify",
            "check:policy",
            "^check",
          ],
          outputs: [],
        },
      },
    });
    const packageJson = readJson<Record<string, unknown>>(tree, "package.json");
    writeJson(tree, "package.json", {
      ...packageJson,
      devDependencies: {
        ...(packageJson.devDependencies as Record<string, string>),
        "@nx/workspace": "23.0.0",
      },
    });

    expect(migrateRepositoryFoundation(tree)).toEqual(expect.any(Function));
    expect(readJson(tree, "package.json")).toMatchObject({
      devDependencies: { "@nx/workspace": "23.0.0", nx: "23.1.1" },
    });
  });

  it.each([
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
    ["overrides", "@types/node@<25", "26.6.12", "@types/node"],
    ["resolutions", "**/@types/node", "26.6.12", "@types/node"],
    ["overrides", "eslint@10", "10.0.3", "eslint"],
  ] as const)("refuses %s selector %s before writing", (control, key, selected, name) => {
    const tree = bunRepository({
      packageManager: "bun@1.5.0",
      devDependencies: { nx: "24.1.1", "@nx/workspace": "24.1.1" },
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
        devDependencies: { nx: "24.1.1", "@nx/workspace": "24.1.1" },
        [control]: rules,
      });
      const apply = () =>
        initializeHabitatBunRepository(tree, habitatConsumerBinding, { packageManager: "bun" });
      apply();
      expect(readJson(tree, "package.json")).toMatchObject({
        devDependencies: { typescript: "5.9.3", eslint: "10.17.0", "@types/node": "24.19.5" },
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
      packageManager: "bun@1.3.14",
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
      message: "requires packageManager 'bun@1.3.14'",
    },
    {
      label: "incompatible Bun version",
      tree: () => bunRepository({ packageManager: "bun@1.2.0" }),
      options: { packageManager: "bun" },
      message: "requires packageManager 'bun@1.3.14'",
    },
    {
      label: "Bun types incompatible with the selected manager",
      tree: () =>
        bunRepository({
          packageManager: "bun@1.4.5",
          devDependencies: { "bun-types": "1.3.14" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible tool dependency 'bun-types@1.3.14'",
    },
    {
      label: "Bun types override incompatible with the selected manager",
      tree: () =>
        bunRepository({
          packageManager: "bun@1.4.5",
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
      label: "incompatible Bun override with an inferred manager",
      tree: () =>
        bunRepository({
          devDependencies: { "bun-types": "1.3.14" },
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
      label: "Biome override conflicts with the declared previous version",
      tree: () =>
        bunRepository({
          devDependencies: { "@biomejs/biome": "2.5.3" },
          overrides: { "@biomejs/biome": "2.5.15" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool '@biomejs/biome'",
    },
    {
      label: "Biome schema conflicts with the selected version",
      tree: () => {
        const baseline = bunRepository({ devDependencies: { "@biomejs/biome": "2.5.3" } });
        initializeHabitatBunRepository(baseline, habitatConsumerBinding, { packageManager: "bun" });
        return bunRepository({
          biome: baseline.read("biome.json", "utf8") ?? undefined,
          devDependencies: { "@biomejs/biome": "2.5.15" },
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
          devDependencies: { nx: "24.1.1", "@nx/workspace": "24.1.1", eslint: "10.0.3" },
          overrides: { eslint: "10.17.0" },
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
      tree: () => bunRepository({ overrides: { "@types/node": "~24.19.5" } }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool '@types/node'",
    },
    {
      label: "malformed Node types resolution",
      tree: () => bunRepository({ resolutions: { "@types/node": { version: "24.19.5" } } }),
      options: { packageManager: "bun" },
      message: "found incompatible resolutions selection for tool '@types/node'",
    },
    {
      label: "conflicting Node types dependency and override pins",
      tree: () =>
        bunRepository({
          devDependencies: { "@types/node": "24.13.3" },
          overrides: { "@types/node": "24.19.5" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible overrides selection for tool '@types/node'",
    },
    {
      label: "conflicting Node types override and resolution pins",
      tree: () =>
        bunRepository({
          overrides: { "@types/node": "24.19.5" },
          resolutions: { "@types/node": "24.13.3" },
        }),
      options: { packageManager: "bun" },
      message: "found incompatible resolutions selection for tool '@types/node'",
    },
    {
      label: "patched Node types foundation tool",
      tree: () =>
        bunRepository({
          patchedDependencies: { "@types/node@24.19.5": "patches/@types+node@24.19.5.patch" },
        }),
      options: { packageManager: "bun" },
      message: "refuses patched foundation tool '@types/node@24.19.5'",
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
      message: "found incompatible foundation file 'biome.json'",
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
