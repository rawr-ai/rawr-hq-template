import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProjectConfiguration, readJson, type Tree, writeJson } from "@nx/devkit";
import { createTreeWithEmptyWorkspace } from "@nx/devkit/testing";
import { describe, expect, it, vi } from "vitest";
import createCliCommand from "../../src/generators/cli-command";
import { installedGeneratorVersions } from "../../src/product-version";

const root = "plugins/cli/topics/foundation";
const index = `import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli";
import { services } from "./services.js";
export const topic = defineCliTopicPlugin({
  capability: "foundation", services, commands: [],
});
`;

function fixture(topicVersion = 3): Tree {
  const tree = createTreeWithEmptyWorkspace();
  writeJson(tree, "package.json", { name: "habitat-workspace", private: true });
  addProjectConfiguration(tree, "@habitat-ai/cli", { root: "apps/habitat" });
  tree.write(
    "apps/habitat/habitat.toml",
    `ownerProject = "@habitat-ai/cli"
blueprint = "app"
blueprintVersion = 3
[roots]
project = "apps/habitat"
`
  );
  addProjectConfiguration(tree, "@habitat-ai/plugin-foundation", { root });
  writeJson(tree, `${root}/package.json`, { name: "@habitat-ai/plugin-foundation", private: true });
  tree.write(
    `${root}/habitat.toml`,
    `ownerProject = "@habitat-ai/plugin-foundation"
blueprint = "plugin-cli-topic"
blueprintVersion = ${topicVersion}
[roots]
project = "${root}"
`
  );
  tree.write(`${root}/src/index.ts`, index);
  tree.write(`${root}/src/services.ts`, "export const services = {};");
  return tree;
}

function snapshot(tree: Tree) {
  return tree.listChanges().map((change) => [change.path, change.type, change.content?.toString()]);
}

describe("official CLI command generator", () => {
  it("uses the installed CLI's Effect version when the topic has no pin", () => {
    const tree = fixture();
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    const manifest = readJson(tree, `${root}/package.json`);
    expect(manifest.devDependencies.effect).toBe(installedGeneratorVersions().effectVersion);
    expect(manifest).not.toHaveProperty("dependencies.effect");
  });

  it("preserves established test workflows and dependency ranges", () => {
    const tree = fixture();
    writeJson(tree, `${root}/package.json`, {
      name: "@habitat-ai/plugin-foundation",
      scripts: { test: "vitest run --project foundation" },
      devDependencies: { vitest: "^4.1.10", effect: "^4.0.0-beta.101", "bun-types": "^1.5.0" },
    });
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    expect(readJson(tree, `${root}/package.json`)).toMatchObject({
      scripts: {
        test: "vitest run --project foundation",
        "test:cli-commands": "vitest run test/commands",
      },
      devDependencies: { effect: "^4.0.0-beta.101", "bun-types": "^1.5.0" },
    });
    expect(tree.read(`${root}/test/commands/echo.test.ts`, "utf8")).toContain('from "vitest"');
  });
  it.each(["1.5.0", "~1.5.0"])(
    "uses the root's existing Bun types %s when the topic has no pin",
    (pin) => {
      const tree = fixture();
      writeJson(tree, "package.json", {
        name: "habitat-workspace",
        private: true,
        packageManager: "bun@1.5.0",
        devDependencies: { "bun-types": pin },
      });
      createCliCommand(tree, { topic: "foundation", name: "echo" });
      expect(readJson(tree, `${root}/package.json`)).toMatchObject({
        devDependencies: { "bun-types": pin },
      });
    }
  );

  it("uses the root's admitted Bun 1.5.0 when neither package has a type pin", () => {
    const tree = fixture();
    writeJson(tree, "package.json", {
      name: "habitat-workspace",
      private: true,
      packageManager: "bun@1.5.0",
    });
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    expect(readJson(tree, `${root}/package.json`)).toMatchObject({
      devDependencies: { "bun-types": "1.5.0" },
    });
    const before = snapshot(tree);
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    expect(snapshot(tree)).toEqual(before);
  });

  it.each([null, 123, { version: "1.5.0" }, "", "  "])(
    "refuses to inherit a malformed root Bun type pin %j without writes",
    (pin) => {
      const tree = fixture();
      writeJson(tree, "package.json", {
        name: "habitat-workspace",
        private: true,
        packageManager: "bun@1.5.0",
        devDependencies: { "bun-types": pin },
      });
      const before = snapshot(tree);
      const write = vi.spyOn(tree, "write");
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
        "Root package bun-types pin must be a nonempty string."
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    }
  );

  it("emits a compilable command and an executable native Effect behavior test", async () => {
    const tree = fixture();
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    const destination = await mkdtemp(path.join(tmpdir(), "habitat-command-generator-"));
    try {
      const workspace = path.resolve(import.meta.dirname, "../../../..");
      await symlink(path.join(workspace, "node_modules"), path.join(destination, "node_modules"));
      for (const name of [
        "src/index.ts",
        "src/services.ts",
        "src/commands/echo.ts",
        "test/commands/echo.test.ts",
      ]) {
        await mkdir(path.dirname(path.join(destination, name)), { recursive: true });
        await writeFile(path.join(destination, name), tree.read(`${root}/${name}`, "utf8")!);
      }
      await writeFile(path.join(destination, "package.json"), '{"type":"module"}');
      const compilation = spawnSync(
        "bun",
        [
          path.join(workspace, "node_modules/typescript/bin/tsc"),
          "--noEmit",
          "--module",
          "nodenext",
          "--moduleResolution",
          "nodenext",
          "--target",
          "es2022",
          "--types",
          "bun-types",
          "--skipLibCheck",
          "src/index.ts",
          "test/commands/echo.test.ts",
        ],
        { cwd: destination, encoding: "utf8" }
      );
      expect(compilation.status, compilation.stdout + compilation.stderr).toBe(0);
      execFileSync("bun", ["test", "test/commands/echo.test.ts"], {
        cwd: destination,
        stdio: "pipe",
      });
    } finally {
      await rm(destination, { recursive: true, force: true });
    }
  }, 30_000);

  it("adds a second command to the author's renamed topic without rewriting their work", () => {
    const tree = fixture();
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    const path = `${root}/src/index.ts`;
    const original = tree.read(path, "utf8")!;
    const edited =
      '// Preserve this license\n"use strict";\n' +
      original
        .replace("{ defineCliTopicPlugin }", "{ defineCliTopicPlugin as defineTopic }")
        .replace(
          'from "@habitat-ai/sdk/plugins/cli";',
          'from "@habitat-ai/sdk/plugins/cli"; // API'
        )
        .replace("const topic = defineCliTopicPlugin(", "const selected = defineTopic(")
        .replace("[echoCommand]", "[/* first */ echoCommand,]") +
      "export const version = 1, stable = true;\n" +
      "export type Selected = typeof selected;\n" +
      "export interface Options { name: string }\n" +
      'export { type Config } from "./config.js";\n';
    tree.write(path, edited);
    const firstCommand = tree.read(`${root}/src/commands/echo.ts`, "utf8");
    const firstTest = tree.read(`${root}/test/commands/echo.test.ts`, "utf8");
    const manifest = tree.read(`${root}/package.json`, "utf8");
    createCliCommand(tree, { topic: "foundation", name: "ping" });
    expect(tree.read(path, "utf8")).toBe(
      edited
        .replace("// API", '// API\nimport { pingCommand } from "./commands/ping.js";')
        .replace("echoCommand,]", "echoCommand, pingCommand]")
    );
    expect(tree.read(`${root}/src/commands/echo.ts`, "utf8")).toBe(firstCommand);
    expect(tree.read(`${root}/test/commands/echo.test.ts`, "utf8")).toBe(firstTest);
    expect(tree.read(`${root}/package.json`, "utf8")).toBe(manifest);
    expect(tree.read(`${root}/test/commands/ping.test.ts`, "utf8")).toContain('from "effect"');
    const after = snapshot(tree);
    for (const name of ["echo", "ping"]) createCliCommand(tree, { topic: "foundation", name });
    expect(snapshot(tree)).toEqual(after);
  });

  it.each([
    [
      "configured",
      index.replace("= defineCliTopicPlugin(", "= (options: Options) => defineCliTopicPlugin("),
    ],
    [
      "multiple",
      index +
        'export const extra = defineCliTopicPlugin({ capability: "other", services, commands: [] });',
    ],
    ["alias by assignment", index + "const other = defineCliTopicPlugin;"],
    [
      "another topic constructed by an imported function",
      'import { makeFoundation } from "./configured.js";\n' +
        index
          .replace(
            "export const topic =",
            "export const foundation = makeFoundation();\nexport const tools ="
          )
          .replace('capability: "foundation"', 'capability: "tools"'),
    ],
    [
      "an exported function alongside the fixed topic",
      'import { makeTools } from "./configured.js";\n' +
        index +
        "export function tools() { return makeTools(); }",
    ],
    [
      "two exports in one declaration",
      'import { makeTools } from "./configured.js";\n' +
        index.replace("});", "}), tools = makeTools();"),
    ],
    ["namespace import", index + 'import * as cli from "@habitat-ai/sdk/plugins/cli";'],
    ["re-export", index + 'export { other } from "./others.js";'],
    ["type-only", index.replace("import { define", "import type { define")],
    ["erased", index.replace("{ defineCliTopicPlugin }", "{ type defineCliTopicPlugin }")],
    ["lookalike", index.replace("@habitat-ai/sdk/plugins/cli", "other")],
    ["builder", index.replace("= defineCliTopicPlugin(", "= defineCliTopicPlugin.factory()(")],
    ["annotated membership", index.replace("const topic =", "const topic: FixedTopic =")],
    ["foreign binding", index.replace("export const topic", "const nested")],
    ["mutable", index.replace("export const", "export let")],
    ["nested", index.replace("export const", "namespace Nested { export const") + "}"],
    [
      "indirect",
      index
        .replace("= defineCliTopicPlugin(", "= wrap(defineCliTopicPlugin(")
        .replace("});", "}));"),
    ],
    ["spread", index.replace("commands: []", "commands: [...other]")],
    ["mixed", index.replace("commands: []", "commands: [createCommand(options)]")],
    ["optional", index.replace("= defineCliTopicPlugin(", "= defineCliTopicPlugin?.(")],
  ])("explains manual registration for %s and stages nothing", (_, contents) => {
    const tree = fixture();
    tree.write(`${root}/src/index.ts`, contents);
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
        /src\/commands.*commands array by hand/
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    } finally {
      write.mockRestore();
    }
  });

  it.each([1, 2, 4])("refuses app version %i on the official owner before writing", (version) => {
    const tree = fixture();
    const manifest = "apps/habitat/habitat.toml";
    tree.write(
      manifest,
      tree.read(manifest, "utf8")!.replace("blueprintVersion = 3", `blueprintVersion = ${version}`)
    );
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
      "Official commands require app@3 in apps/habitat/habitat.toml"
    );
    expect(write).not.toHaveBeenCalled();
    expect(snapshot(tree)).toEqual(before);
  });

  it.each([1, 2, 4])("refuses topic version %i without changing its selection", (version) => {
    const tree = fixture(version);
    const before = snapshot(tree);
    expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
      /plugin-cli-topic@3.*blueprintVersion = 3.*foundation\/habitat\.toml.*bunx nx run @habitat-ai\/plugin-foundation:check/
    );
    expect(snapshot(tree)).toEqual(before);
  });

  it.each(["resolveCommand", "resolveCommand,"])(
    "extends a topic whose only command is grouped and preserves membership with %s",
    (members) => {
      const tree = fixture();
      const grouped = `${root}/src/commands/jobs/resolve.ts`;
      const source = `import { createOclifCommand } from "@habitat-ai/sdk/plugins/cli/oclif";
export const resolveCommand = createOclifCommand({ id: "foundation:jobs:resolve" });
`;
      tree.write(grouped, source);
      tree.write(
        `${root}/src/index.ts`,
        'import { resolveCommand } from "./commands/jobs/resolve.js";\n' +
          index.replace("commands: []", `commands: [${members}]`)
      );
      createCliCommand(tree, { topic: "foundation", name: "echo" });
      expect(tree.read(grouped, "utf8")).toBe(source);
      expect(tree.read(`${root}/src/index.ts`, "utf8")).toContain("resolveCommand, echoCommand");
    }
  );

  it("stages a real public command, test and explicit registration, then converges", () => {
    const tree = fixture();
    const services = tree.read(`${root}/src/services.ts`, "utf8");
    const project = tree.read(`${root}/project.json`, "utf8");
    expect(createCliCommand(tree, { topic: "foundation", name: "echo" })).toBeUndefined();
    expect(readJson(tree, `${root}/package.json`)).toMatchObject({
      devDependencies: { "bun-types": "1.5.0" },
    });
    expect(tree.read(`${root}/src/commands/echo.ts`, "utf8")).toContain('id: "foundation:echo"');
    expect(tree.read(`${root}/src/commands/echo.ts`, "utf8")).toContain("Args.string");
    expect(tree.read(`${root}/test/commands/echo.test.ts`, "utf8")).toContain("Effect.runPromise");
    expect(tree.read(`${root}/src/index.ts`, "utf8")).toContain("commands: [echoCommand]");
    expect(tree.read(`${root}/src/services.ts`, "utf8")).toBe(services);
    expect(tree.read(`${root}/project.json`, "utf8")).toBe(project);
    const before = snapshot(tree);
    expect(createCliCommand(tree, { topic: "foundation", name: "echo" })).toBeUndefined();
    expect(snapshot(tree)).toEqual(before);
    expect(tree.exists("apps/habitat/oclif.manifest.json")).toBe(false);
  });

  it.each([
    'import echoCommand from "./other.js";',
    'import * as echoCommand from "./other.js";',
    'import echoCommand = require("./other.cjs");',
    'import { other as echoCommand } from "./other.js";',
    "const { outer: [, { value: echoCommand }] } = source;",
    "const { ...echoCommand } = source;",
    "const [...echoCommand] = source;",
    "function echoCommand() {}",
    "export default function echoCommand() {}",
    "class echoCommand {}",
    "export default class echoCommand {}",
    "enum echoCommand { Value }",
    "namespace echoCommand { export const value = 1; }",
    "if (true) { var echoCommand; }",
    "for (var echoCommand of []) {}",
    "using echoCommand = disposable;",
  ])("refuses an existing module binding without writes: %s", (declaration) => {
    const tree = fixture();
    tree.write(`${root}/src/index.ts`, `${declaration}\n${index}`);
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
        "collides with an existing topic declaration"
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    } finally {
      write.mockRestore();
    }
  });

  it("does not confuse nested lexical bindings with module bindings", () => {
    const tree = fixture();
    tree.write(
      `${root}/src/index.ts`,
      `function helper() { const echoCommand = 1; return echoCommand; }
const callback = (echoCommand: unknown) => echoCommand;
const Named = class echoCommand {};
for (let echoCommand of []) {}
{ let echoCommand; }
namespace Other { export const echoCommand = 1; }
${index}`
    );
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    expect(tree.read(`${root}/src/index.ts`, "utf8")).toContain("commands: [echoCommand]");
  });

  it("does not let an exact registered import exempt a second colliding binding", () => {
    const tree = fixture();
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    tree.write(
      `${root}/src/index.ts`,
      `${tree.read(`${root}/src/index.ts`, "utf8")}\nfunction echoCommand() {}\n`
    );
    const before = snapshot(tree);
    expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
      "collides with an existing topic declaration"
    );
    expect(snapshot(tree)).toEqual(before);
  });

  it.each(["...overrides", "[key]: []"])(
    "refuses later membership replacement %s without writes",
    (replacement) => {
      const tree = fixture();
      tree.write(
        `${root}/src/index.ts`,
        `const overrides: Record<string, unknown> = { commands: [] };
const key = "commands";
${index.replace("commands: []", `commands: [], ${replacement}`)}`
      );
      const before = snapshot(tree);
      const write = vi.spyOn(tree, "write");
      try {
        expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
          "must not overwrite command membership"
        );
        expect(write).not.toHaveBeenCalled();
        expect(snapshot(tree)).toEqual(before);
      } finally {
        write.mockRestore();
      }
    }
  );

  it.each(['"commands"', "'commands'", '["commands"]'])(
    "accepts literal membership %s after an earlier spread and converges",
    (property) => {
      const tree = fixture();
      tree.write(
        `${root}/src/index.ts`,
        "const overrides: Record<string, unknown> = { commands: [] };\n" +
          index.replace("commands: []", `...overrides, ${property}: []`)
      );
      createCliCommand(tree, { topic: "foundation", name: "echo" });
      expect(tree.read(`${root}/src/index.ts`, "utf8")).toContain(`${property}: [echoCommand]`);
      const before = snapshot(tree);
      createCliCommand(tree, { topic: "foundation", name: "echo" });
      expect(snapshot(tree)).toEqual(before);
    }
  );

  it.each([
    [
      'import { createOclifCommand as nativeCommand } from "@habitat-ai/sdk/plugins/cli/oclif";',
      "nativeCommand",
    ],
    ['import * as native from "@habitat-ai/sdk/plugins/cli/oclif";', "native.createOclifCommand"],
    ['import { defineCommand as command } from "@habitat-ai/sdk/plugins/cli/effect";', "command"],
  ])("refuses an actual aliased SDK command ID from %s", (imports, callee) => {
    const tree = fixture();
    tree.write(
      `${root}/src/commands/jobs/other.ts`,
      `${imports}\nexport const other = ${callee}({ "id": "foundation:echo" });\n`
    );
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
        "Command ID 'foundation:echo' already exists"
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    } finally {
      write.mockRestore();
    }
  });

  it("does not treat payload IDs or non-SDK factories as command identities", () => {
    const tree = fixture();
    tree.write(
      `${root}/src/commands/other.ts`,
      `import { createOclifCommand } from "@habitat-ai/sdk/plugins/cli/oclif";
import { defineCommand } from "./domain-factory.js";
export const example = { id: "foundation:echo" };
export const domain = defineCommand({ id: "foundation:echo" });
export const other = createOclifCommand({
  id: "foundation:other",
  input: { id: "foundation:echo" },
});
`
    );
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    expect(tree.read(`${root}/src/index.ts`, "utf8")).toContain("commands: [echoCommand]");
  });

  it.each([
    '{ id: "foundation:echo", ...metadata }',
    '{ id: "foundation:other", [key]: "foundation:echo" }',
    "{ id: selectedId }",
    "metadata",
  ])("refuses unresolved SDK command identity %s before writes", (metadata) => {
    const tree = fixture();
    tree.write(
      `${root}/src/commands/other.ts`,
      `import { createOclifCommand } from "@habitat-ai/sdk/plugins/cli/oclif";
const metadata = { description: "Other" };
export const other = createOclifCommand(${metadata});
`
    );
    const before = snapshot(tree);
    const write = vi.spyOn(tree, "write");
    try {
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow(
        "Cannot qualify an existing command ID"
      );
      expect(write).not.toHaveBeenCalled();
      expect(snapshot(tree)).toEqual(before);
    } finally {
      write.mockRestore();
    }
  });

  it("accepts an explicit final command ID after earlier metadata", () => {
    const tree = fixture();
    tree.write(
      `${root}/src/commands/other.ts`,
      `import { createOclifCommand } from "@habitat-ai/sdk/plugins/cli/oclif";
export const other = createOclifCommand({ ...metadata, id: "foundation:other" });
`
    );
    createCliCommand(tree, { topic: "foundation", name: "echo" });
    expect(tree.read(`${root}/src/index.ts`, "utf8")).toContain("commands: [echoCommand]");
  });

  it.each(["../escape", "Uppercase", "two words", "a/b"])(
    "refuses unsafe identity %s without mutation",
    (name) => {
      const tree = fixture();
      const before = snapshot(tree);
      expect(() => createCliCommand(tree, { topic: "foundation", name })).toThrow();
      expect(snapshot(tree)).toEqual(before);
    }
  );

  it("refuses foreign roots, mismatched owners and divergent files before writes", () => {
    for (const corrupt of [
      (tree: Tree) => writeJson(tree, "package.json", { name: "rawr", private: true }),
      (tree: Tree) => writeJson(tree, `${root}/package.json`, { name: "@foreign/topic" }),
      (tree: Tree) =>
        tree.write("apps/habitat/habitat.toml", 'blueprint = "app"\nblueprintVersion = 1'),
      (tree: Tree) => tree.write(`${root}/src/commands/echo.ts`, "divergent"),
      (tree: Tree) =>
        tree.write(`${root}/src/index.ts`, index.replace("commands: []", "commands: [...other]")),
    ]) {
      const tree = fixture();
      corrupt(tree);
      const before = snapshot(tree);
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow();
      expect(snapshot(tree)).toEqual(before);
    }
  });

  it("refuses an existing command ID and inconsistent import registration", () => {
    for (const corrupt of [
      (tree: Tree) =>
        tree.write(
          `${root}/src/commands/other.ts`,
          'import { createOclifCommand } from "@habitat-ai/sdk/plugins/cli/oclif";\n' +
            'export const other = createOclifCommand({id: "foundation:echo"});'
        ),
      (tree: Tree) =>
        tree.write(
          `${root}/src/index.ts`,
          'import { echoCommand } from "./commands/echo.js";\n' + index
        ),
    ]) {
      const tree = fixture();
      corrupt(tree);
      const before = snapshot(tree);
      expect(() => createCliCommand(tree, { topic: "foundation", name: "echo" })).toThrow();
      expect(snapshot(tree)).toEqual(before);
    }
  });
});
