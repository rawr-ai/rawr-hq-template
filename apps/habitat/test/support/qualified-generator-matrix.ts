import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { expect } from "vitest";
import { core4Manifest, core4Readme } from "./core4-extension";

interface RunOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

interface MatrixInput {
  readonly acceptanceRoot: string;
  readonly consumerRoot: string;
  readonly version: string;
  readonly assertCandidateLockfile: (root: string) => Promise<void>;
  readonly run: (
    executable: string,
    args: readonly string[],
    options?: RunOptions
  ) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

/** Exercises only installed generator and public host contracts in an isolated consumer. */
export async function assertInstalledQualifiedGenerators(input: MatrixInput): Promise<void> {
  const root = path.join(input.acceptanceRoot, "generator-habitat");
  const topic = "plugins/cli/topics/foundation";
  async function files(values: Readonly<Record<string, string>>, destination = root) {
    for (const [relative, contents] of Object.entries(values)) {
      await mkdir(path.dirname(path.join(destination, relative)), { recursive: true });
      await writeFile(path.join(destination, relative), contents);
    }
  }
  // Carry only the acceptance registry configuration, never repository modules.
  async function configureRegistry(destination: string) {
    try {
      await copyFile(path.join(input.consumerRoot, ".npmrc"), path.join(destination, ".npmrc"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async function command(
    executable: string,
    args: readonly string[],
    cwd = root,
    env?: NodeJS.ProcessEnv
  ) {
    return input.run(executable, args, { cwd, env, timeoutMs: 120_000 });
  }
  async function succeeds(
    executable: string,
    args: readonly string[],
    cwd = root,
    env?: NodeJS.ProcessEnv
  ) {
    const result = await command(executable, args, cwd, env);
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    return result;
  }
  async function installWorkspace(ownerRoot: string) {
    await succeeds("bun", ["install", "--ignore-scripts", "--linker=isolated"], ownerRoot);
    await input.assertCandidateLockfile(ownerRoot);
  }
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const workspaceFiles = (
    oclifVersion: string,
    nodeTypesVersion: string,
    web?: { elysia: string; typescript: string }
  ) => ({
    "package.json": json({
      name: "habitat-workspace",
      private: true,
      type: "module",
      packageManager: "bun@1.5.0",
      workspaces: ["plugins/cli/topics/*"],
      nx: {},
      dependencies: {
        "@habitat-ai/cli": input.version,
        "@habitat-ai/sdk": input.version,
        "@oclif/core": oclifVersion,
        effect: "4.2.2",
        ...(web && { elysia: web.elysia }),
      },
      devDependencies: {
        nx: "24.2.1",
        typescript: web?.typescript ?? "5.9.3",
        "@types/node": nodeTypesVersion,
        "bun-types": "1.5.0",
      },
      oclif: {
        bin: "generator-fixture",
        commands: { strategy: "explicit", target: "./discovery.mjs", identifier: "COMMANDS" },
        hooks: { finally: { target: "./discovery.mjs", identifier: "FINALLY_HOOK" } },
      },
    }),
    "nx.json": "{}\n",
    "tsconfig.base.json": json({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        skipLibCheck: true,
        types: ["node", "bun-types"],
      },
    }),
    "apps/habitat/project.json": json({ name: "@habitat-ai/cli" }),
    "apps/habitat/habitat.toml":
      'schemaVersion = 1\nid = "habitat-cli"\nownerProject = "@habitat-ai/cli"\nblueprint = "app"\nblueprintVersion = 2\n[roots]\nproject = "apps/habitat"\n[selections]\n',
    "apps/habitat/habitat.app.ts": "export const selectedApp = 'unchanged';\n",
    "apps/habitat/runtime/processes.ts": "export const processes = 'unchanged';\n",
    "apps/habitat/runtime/profiles/local.ts": "export const profile = 'unchanged';\n",
    [`${topic}/package.json`]: json({
      name: "@habitat-ai/plugin-foundation",
      private: true,
      type: "module",
      dependencies: { "@habitat-ai/sdk": input.version, "@oclif/core": oclifVersion },
      scripts: { build: "tsc -p tsconfig.build.json" },
    }),
    [`${topic}/project.json`]: json({
      name: "@habitat-ai/plugin-foundation",
      tags: ["type:plugin", "role:cli"],
    }),
    [`${topic}/habitat.toml`]: `schemaVersion = 1\nid = "plugin-foundation"\nownerProject = "@habitat-ai/plugin-foundation"\nblueprint = "plugin-cli-topic"\nblueprintVersion = 3\n[roots]\nproject = "${topic}"\n[selections]\n`,
    [`${topic}/src/index.ts`]:
      'import { defineCliTopicPlugin } from "@habitat-ai/sdk/plugins/cli";\nimport { services } from "./services.js";\nexport const foundation = defineCliTopicPlugin({capability: "foundation", services, commands: []});\n',
    [`${topic}/src/services.ts`]: "export const services = {};\n",
    [`${topic}/tsconfig.json`]: json({
      extends: "../../../../tsconfig.base.json",
      include: ["src", "test"],
    }),
    [`${topic}/tsconfig.build.json`]: json({
      extends: "./tsconfig.json",
      compilerOptions: { rootDir: "src", outDir: "dist", declaration: true, noEmitOnError: true },
      include: ["src"],
    }),
  });
  await files(workspaceFiles("4.13.3", "24.13.3"));
  await configureRegistry(root);
  await installWorkspace(root);
  const nx = path.join(root, "node_modules/.bin/nx");
  const generate = (kind: string, args: readonly string[]) => [
    "generate",
    `@habitat-ai/cli:${kind}`,
    ...args,
    "--no-interactive",
  ];
  const echo = generate("cli-command", ["--topic=foundation", "--name=echo"]);
  const extension = generate("cli-extension", ["--id=sample", "--destination=extensions/sample"]);
  const fixedPaths = [
    "package.json",
    "nx.json",
    "apps/habitat/project.json",
    "apps/habitat/habitat.toml",
    "apps/habitat/habitat.app.ts",
    "apps/habitat/runtime/processes.ts",
    "apps/habitat/runtime/profiles/local.ts",
    `${topic}/habitat.toml`,
  ];
  const fixed = await Promise.all(
    fixedPaths.map((file) => readFile(path.join(root, file), "utf8"))
  );
  const dryBefore = await snapshot(root);
  await succeeds(nx, [...echo, "--dry-run"]);
  await succeeds(nx, [...extension, "--dry-run"]);
  expect(await snapshot(root)).toEqual(dryBefore);
  await succeeds(nx, echo);
  await succeeds(nx, extension);
  const commandSource = await readFile(path.join(root, topic, "src/commands/echo.ts"), "utf8");
  expect(commandSource).toContain('id: "foundation:echo"');
  expect(commandSource).toContain("@habitat-ai/sdk/plugins/cli/oclif");
  expect(await readFile(path.join(root, topic, "src/index.ts"), "utf8")).toContain(
    "commands: [echoCommand]"
  );
  expect(await listFiles(path.join(root, topic))).toEqual([
    "habitat.toml",
    "package.json",
    "project.json",
    "src/commands/echo.ts",
    "src/index.ts",
    "src/services.ts",
    "test/commands/echo.test.ts",
    "tsconfig.build.json",
    "tsconfig.json",
  ]);
  expect(await listFiles(path.join(root, "extensions/sample"))).toEqual([
    ".gitignore",
    "README.md",
    "package.json",
    "src/commands.ts",
    "test/commands.test.mjs",
    "tsconfig.json",
  ]);
  expect(
    JSON.parse(await readFile(path.join(root, "extensions/sample/package.json"), "utf8"))
  ).toMatchObject({
    dependencies: { "@oclif/core": "5.1.18" },
    devDependencies: { typescript: "5.9.3", "@types/node": "24.19.5" },
  });
  const complete = await snapshot(root);
  await succeeds(nx, echo);
  await succeeds(nx, extension);
  expect(await snapshot(root)).toEqual(complete);
  await files({
    [`${topic}/test/commands/refused.test.ts`]: "// divergent late path\n",
    "extensions/refused/tsconfig.json": '{"divergent":true}\n',
  });
  const refusedBefore = await snapshot(root);
  for (const args of [
    generate("cli-command", ["--topic=foundation", "--name=refused"]),
    generate("cli-extension", ["--id=refused", "--destination=extensions/refused"]),
  ]) {
    const result = await command(nx, args);
    expect(result.exitCode, result.stdout + result.stderr).not.toBe(0);
    expect(await snapshot(root)).toEqual(refusedBefore);
  }
  const originalPackage = await readFile(path.join(root, "package.json"), "utf8");
  const foreignPackage = JSON.parse(originalPackage);
  foreignPackage.name = "foreign-product";
  await files({ "package.json": json(foreignPackage) });
  const foreignBefore = await snapshot(root);
  expect(
    (await command(nx, generate("cli-command", ["--topic=foundation", "--name=foreign"]))).exitCode
  ).not.toBe(0);
  expect(await snapshot(root)).toEqual(foreignBefore);
  await files({ "package.json": originalPackage });
  expect(
    await Promise.all(fixedPaths.map((file) => readFile(path.join(root, file), "utf8")))
  ).toEqual(fixed);
  const projects = await succeeds(nx, ["show", "projects", "--json"]);
  expect(JSON.parse(projects.stdout).sort()).toEqual([
    "@habitat-ai/cli",
    "@habitat-ai/plugin-foundation",
    "habitat-workspace",
  ]);
  const habitat = path.join(root, "node_modules/.bin/habitat");
  const cliCommand = ["cli", "command", "create", "foundation", "created"];
  // A human edits the declaration after Nx adds the first command. The CLI adds the second.
  const indexPath = path.join(root, topic, "src/index.ts");
  const editedIndex = (await readFile(indexPath, "utf8"))
    .replace("{ defineCliTopicPlugin }", "{ defineCliTopicPlugin as defineTopic }")
    .replace("= defineCliTopicPlugin(", "= defineTopic(")
    .replace("[echoCommand]", "[/* keep */ echoCommand]");
  await writeFile(indexPath, editedIndex);
  const beforeCli = await snapshot(root);
  const dryCommand = await succeeds(habitat, [...cliCommand, "--dry-run"]);
  expect(JSON.parse(dryCommand.stdout)).toMatchObject({ status: "dry-run" });
  expect(await snapshot(root)).toEqual(beforeCli);
  const createdCommand = await succeeds(habitat, cliCommand);
  expect(JSON.parse(createdCommand.stdout)).toEqual({
    status: "created",
    paths: [
      `${topic}/src/commands/created.ts`,
      `${topic}/src/index.ts`,
      `${topic}/test/commands/created.test.ts`,
    ],
  });
  const updatedIndex = await readFile(indexPath, "utf8");
  expect(updatedIndex).toContain("/* keep */ echoCommand, createdCommand");
  expect(updatedIndex).toContain("foundation = defineTopic(");
  const afterCli = await snapshot(root);
  const repeatCommand = await succeeds(habitat, cliCommand);
  expect(JSON.parse(repeatCommand.stdout)).toEqual({ status: "converged", paths: [] });
  await succeeds(nx, generate("cli-command", ["--topic=foundation", "--name=created"]));
  expect(await snapshot(root)).toEqual(afterCli);
  const refusedCommand = await command(habitat, [
    "cli",
    "command",
    "create",
    "foundation",
    "refused",
  ]);
  expect(refusedCommand.exitCode).not.toBe(0);
  expect(refusedCommand.stdout).toBe("");
  expect(await snapshot(root)).toEqual(afterCli);

  await writeFile(
    indexPath,
    updatedIndex +
      'export const extra = defineTopic({ capability: "extra", services, commands: [echoCommand] });\n'
  );
  const ambiguous = await snapshot(root);
  const refusedExtra = await command(habitat, ["cli", "command", "create", "foundation", "extra"]);
  expect(refusedExtra.exitCode).not.toBe(0);
  expect(refusedExtra.stderr).toContain("commands array by hand");
  expect(await snapshot(root)).toEqual(ambiguous);
  await writeFile(indexPath, updatedIndex);

  // A real installed CLI invocation needs no Nx workspace to create an external extension.
  const foreignRoot = path.join(input.acceptanceRoot, "generator-foreign-authoring");
  await mkdir(foreignRoot);
  const cliExtension = ["cli", "extension", "create", "sample", "--destination", "plugin"];
  expect(
    JSON.parse((await succeeds(habitat, [...cliExtension, "--dry-run"], foreignRoot)).stdout)
  ).toMatchObject({ status: "dry-run" });
  expect(await readdir(foreignRoot)).toEqual([]);
  const external = await succeeds(habitat, cliExtension, foreignRoot);
  expect(JSON.parse(external.stdout).status).toBe("created");
  expect(await readdir(foreignRoot)).toEqual(["plugin"]);
  const foreignComplete = await snapshot(foreignRoot);
  expect(JSON.parse((await succeeds(habitat, cliExtension, foreignRoot)).stdout)).toEqual({
    status: "converged",
    paths: [],
  });
  const forbidden = await command(habitat, cliCommand, foreignRoot);
  expect(forbidden.exitCode).not.toBe(0);
  expect(forbidden.stdout).toBe("");
  expect(await snapshot(foreignRoot)).toEqual(foreignComplete);
  for (const file of await listFiles(path.join(root, "extensions/sample"))) {
    expect(await readFile(path.join(foreignRoot, "plugin", file), "utf8")).toBe(
      await readFile(path.join(root, "extensions/sample", file), "utf8")
    );
  }
  expect(await readFile(path.join(foreignRoot, "plugin/README.md"), "utf8")).toContain(
    "bun install\nbun run build\nbun run test"
  );
  await writeFile(path.join(foreignRoot, "plugin/tsconfig.json"), '{"divergent":true}\n');
  const divergentExternal = await snapshot(foreignRoot);
  const refusedExtension = await command(habitat, cliExtension, foreignRoot);
  expect(refusedExtension.exitCode).not.toBe(0);
  expect(refusedExtension.stdout).toBe("");
  expect(await snapshot(foreignRoot)).toEqual(divergentExternal);
  await copyFile(
    path.join(root, "extensions/sample/tsconfig.json"),
    path.join(foreignRoot, "plugin/tsconfig.json")
  );
  // Installation/build/testing here belongs to the proof, never either generator.
  await installWorkspace(root);
  async function qualifyTopic(
    ownerRoot: string,
    coreVersion: string,
    nodeTypesVersion: string,
    compilerVersion = "5.9.3"
  ) {
    const topicRoot = path.join(ownerRoot, topic);
    const sourceFile = path.join(topicRoot, "src/commands/echo.ts");
    const testFile = path.join(topicRoot, "test/commands/echo.test.ts");
    const appPackage = path.join(ownerRoot, "package.json");
    const topicPackage = path.join(topicRoot, "package.json");
    expect(JSON.parse(await readFile(topicPackage, "utf8"))).toMatchObject({
      devDependencies: { "bun-types": "1.5.0", effect: "4.2.2" },
    });
    const fixtureCore = await assertInstalledVersion(
      ownerRoot,
      appPackage,
      "@oclif/core",
      coreVersion
    );
    for (const caller of [sourceFile, testFile]) {
      expect(await assertInstalledVersion(ownerRoot, caller, "@oclif/core", coreVersion)).toBe(
        fixtureCore
      );
    }
    await assertInstalledVersion(ownerRoot, sourceFile, "@types/node", nodeTypesVersion);
    const bunTypes = await assertInstalledVersion(ownerRoot, sourceFile, "bun-types", "1.5.0");
    expect(await assertInstalledVersion(ownerRoot, testFile, "bun-types", "1.5.0")).toBe(bunTypes);
    const compilerRoot = await assertInstalledVersion(
      ownerRoot,
      sourceFile,
      "typescript",
      compilerVersion
    );

    const topicRequire = createRequire(topicPackage);
    const sourceRequire = createRequire(sourceFile);
    const sdk = await assertInstalledVersion(
      ownerRoot,
      sourceFile,
      "@habitat-ai/sdk",
      input.version
    );
    const sdkCliEntry = await realpath(topicRequire.resolve("@habitat-ai/sdk/plugins/cli"));
    const sdkOclifEntry = await realpath(
      sourceRequire.resolve("@habitat-ai/sdk/plugins/cli/oclif")
    );
    const sdkEffectEntry = await realpath(sourceRequire.resolve("@habitat-ai/sdk/effect"));
    await assertInstalledVersion(ownerRoot, appPackage, "@habitat-ai/cli", input.version);
    const hostEntry = await realpath(createRequire(appPackage).resolve("@habitat-ai/cli/host"));
    for (const caller of [testFile, appPackage]) {
      expect(
        await assertInstalledVersion(ownerRoot, caller, "@habitat-ai/sdk", input.version)
      ).toBe(sdk);
      expect(
        await realpath(createRequire(caller).resolve("@habitat-ai/sdk/plugins/cli/oclif"))
      ).toBe(sdkOclifEntry);
    }
    expect(await assertInstalledVersion(ownerRoot, sdkOclifEntry, "@oclif/core", coreVersion)).toBe(
      fixtureCore
    );
    await assertInstalledVersion(ownerRoot, hostEntry, "@oclif/core", "5.1.18");
    expect(await assertInstalledVersion(ownerRoot, hostEntry, "typescript", compilerVersion)).toBe(
      compilerRoot
    );

    // Generated Bun tests and SDK command bodies must use the same physical Effect package.
    const topicEffect = await assertInstalledVersion(ownerRoot, topicPackage, "effect", "4.2.2");
    for (const caller of [
      sourceFile,
      testFile,
      appPackage,
      hostEntry,
      sdkCliEntry,
      sdkOclifEntry,
      sdkEffectEntry,
    ]) {
      expect(await assertInstalledVersion(ownerRoot, caller, "effect", "4.2.2")).toBe(topicEffect);
    }

    const compiler = path.join(compilerRoot, "bin/tsc");
    async function checkGeneratedTopic() {
      await succeeds("node", [compiler, "-p", "tsconfig.json", "--noEmit"], topicRoot);
      await succeeds("node", [compiler, "-p", "tsconfig.build.json"], topicRoot);
      await succeeds("bun", ["run", "test:cli-commands"], topicRoot);
    }

    await checkGeneratedTopic();
    if (coreVersion === "4.13.3") {
      // The optional SDK peer supports Core 4 authoring. An integrated topic must share
      // the host's Core pin so Bun resolves one SDK command source in this process.
      const sources = () =>
        Promise.all(["src", "test"].map((dir) => snapshot(path.join(topicRoot, dir))));
      const original = await sources();
      for (const file of [appPackage, topicPackage]) {
        const manifest = JSON.parse(await readFile(file, "utf8"));
        expect(manifest.dependencies["@oclif/core"]).toBe(coreVersion);
        manifest.dependencies["@oclif/core"] = "5.1.18";
        await writeFile(file, json(manifest));
      }
      await installWorkspace(ownerRoot);
      await checkGeneratedTopic();
      expect(await sources()).toEqual(original);
    }
    await files({ "discovery.mjs": discoverySource, "invoke.mjs": invocationSource }, ownerRoot);
    await assertTopicInvocation(ownerRoot, ["foundation:echo", "Hello"], "Hello\n");
    await assertTopicInvocation(ownerRoot, ["foundation:echo", "Hello", "--uppercase"], "HELLO\n");
  }
  async function assertTopicInvocation(
    ownerRoot: string,
    args: readonly string[],
    expected: string
  ) {
    const result = await succeeds("node", ["invoke.mjs", ...args], ownerRoot);
    expect(result.stdout).toBe(expected);
    expect(result.stderr).toBe("");
  }
  await qualifyTopic(root, "4.13.3", "24.13.3");
  await assertTopicInvocation(root, ["foundation:created", "Hello", "--uppercase"], "HELLO\n");

  for (const [label, coreVersion, nodeTypes] of [
    ["original", "4.13.3", "24.13.3"],
    ["legacy", "4.13.3", "24.19.5"],
    ["current", "5.1.18", "24.19.5"],
  ] as const) {
    const authoringRoot = path.join(input.acceptanceRoot, "generator-extension-" + label);
    const extensionRoot = path.join(authoringRoot, "plugin");
    await mkdir(authoringRoot);
    await cp(path.join(foreignRoot, "plugin"), extensionRoot, { recursive: true });
    if (coreVersion === "4.13.3") {
      await writeFile(path.join(extensionRoot, "package.json"), core4Manifest("sample", nodeTypes));
      await writeFile(path.join(extensionRoot, "README.md"), core4Readme("sample"));
    }
    const beforeGeneration = await snapshot(authoringRoot);
    if (coreVersion === "4.13.3") {
      // Hash the unchanged files of the 0.13.0 sample before treating it as a legacy consumer.
      const originalFiles = beforeGeneration.filter(
        ({ file }) => file !== "plugin/package.json" && file !== "plugin/README.md"
      );
      expect(Object.fromEntries(originalFiles.map(({ file, hash }) => [file, hash]))).toEqual({
        "plugin/.gitignore": "790e3169bc19b046fe55ba1da6d13b976c28363c8c00462a2195fe5faf260910",
        "plugin/src/commands.ts":
          "3f176dac18c9c7a36c8b4bfbc38cf301d2adb53e5a19b50af7cfdca51819c153",
        "plugin/test/commands.test.mjs":
          "a1342214c77c209a93ee6d8bbc660b2a6642fb8af39a9d55c8577d6081b01755",
        "plugin/tsconfig.json": "865a5bfcdf15fe1b8a5fa196436faaa5077f113cdfd147341693940e0eeddf14",
      });
    }
    expect(JSON.parse((await succeeds(habitat, cliExtension, authoringRoot)).stdout)).toEqual({
      status: "converged",
      paths: [],
    });
    expect(await snapshot(authoringRoot)).toEqual(beforeGeneration);

    await succeeds("bun", ["install", "--ignore-scripts", "--linker=isolated"], extensionRoot);
    const extensionCommand = path.join(extensionRoot, "src/commands.ts");
    const extensionTest = path.join(extensionRoot, "test/commands.test.mjs");
    const extensionCore = await assertInstalledVersion(
      extensionRoot,
      extensionCommand,
      "@oclif/core",
      coreVersion
    );
    expect(
      await assertInstalledVersion(extensionRoot, extensionTest, "@oclif/core", coreVersion)
    ).toBe(extensionCore);
    await assertInstalledVersion(extensionRoot, extensionCommand, "typescript", "5.9.3");
    await assertInstalledVersion(extensionRoot, extensionCommand, "@types/node", nodeTypes);
    const extensionRequire = createRequire(extensionCommand);
    for (const name of ["@habitat-ai/cli", "@habitat-ai/sdk"]) {
      expect(() => extensionRequire.resolve(`${name}/package.json`)).toThrow();
    }
    // The standalone extension is a Node package. Compile its generated TypeScript and run its
    // generated Node test against its own native Core before linking it to the candidate host.
    await succeeds("bun", ["run", "build"], extensionRoot);
    await succeeds("bun", ["run", "test"], extensionRoot);
    const builtExtension = await realpath(path.join(extensionRoot, "dist/commands.js"));
    expect(
      await assertInstalledVersion(extensionRoot, builtExtension, "@oclif/core", coreVersion)
    ).toBe(extensionCore);

    const hostRuntime = path.join(input.acceptanceRoot, "runtime", "generator-extension-" + label);
    const hostEnv = {
      HABITAT_DATA_DIR: path.join(hostRuntime, "data"),
      HABITAT_CONFIG_DIR: path.join(hostRuntime, "config"),
      HABITAT_CACHE_DIR: path.join(hostRuntime, "cache"),
    };
    await Promise.all(Object.values(hostEnv).map((dir) => mkdir(dir, { recursive: true })));
    const extensionManifest = path.join(extensionRoot, "package.json");
    const extensionLock = path.join(extensionRoot, "bun.lock");
    const manifestBeforeLink = await readFile(extensionManifest);
    const lockBeforeLink = await readFile(extensionLock);
    await succeeds(
      habitat,
      ["plugins", "link", extensionRoot, "--no-install"],
      foreignRoot,
      hostEnv
    );
    const registration = JSON.parse(
      await readFile(path.join(hostEnv.HABITAT_DATA_DIR, "package.json"), "utf8")
    );
    expect(registration.oclif.plugins).toEqual([
      expect.objectContaining({ name: "habitat-extension-sample", type: "link" }),
    ]);
    expect(await realpath(registration.oclif.plugins[0].root)).toBe(await realpath(extensionRoot));
    const invoked = await succeeds(
      habitat,
      ["sample", "hello", "Ada", "--uppercase"],
      foreignRoot,
      hostEnv
    );
    expect(invoked.stdout).toBe("HELLO, ADA!\n");
    expect(invoked.stderr).toBe("");
    const help = await succeeds(habitat, ["sample", "hello", "--help"], foreignRoot, hostEnv);
    expect(help.stdout).toContain("Greet someone");
    expect(help.stdout).toContain("--uppercase");
    for (const caller of [extensionCommand, builtExtension]) {
      expect(await assertInstalledVersion(extensionRoot, caller, "@oclif/core", coreVersion)).toBe(
        extensionCore
      );
    }
    expect(await readFile(extensionManifest)).toEqual(manifestBeforeLink);
    expect(await readFile(extensionLock)).toEqual(lockBeforeLink);
  }

  // Elysia's TypeScript peer can split the SDK even when the app and CLI pin identical Core.
  const elysiaRoot = path.join(input.acceptanceRoot, "generator-elysia");
  const web = { elysia: "1.4.34", typescript: "6.0.3" };
  await files(workspaceFiles("5.1.18", "24.19.5", web), elysiaRoot);
  await configureRegistry(elysiaRoot);
  await installWorkspace(elysiaRoot);
  await succeeds(path.join(elysiaRoot, "node_modules/.bin/nx"), echo, elysiaRoot);
  await installWorkspace(elysiaRoot);
  const author = createRequire(path.join(elysiaRoot, topic, "package.json"));
  const sdk = createRequire(author.resolve("@habitat-ai/sdk/plugins/cli/oclif"));
  const elysia = createRequire(sdk.resolve("elysia"));
  expect(elysia.resolve("typescript")).toBe(author.resolve("typescript"));
  await qualifyTopic(elysiaRoot, "5.1.18", "24.19.5", web.typescript);

  // Keep the strict declaration producer and reader on the generated compiler default.
  const currentRoot = path.join(input.acceptanceRoot, "generator-habitat-oclif5");
  await files(workspaceFiles("5.1.18", "24.19.5"), currentRoot);
  await configureRegistry(currentRoot);
  await installWorkspace(currentRoot);
  await succeeds(path.join(currentRoot, "node_modules/.bin/nx"), echo, currentRoot);
  const currentTopic = path.join(currentRoot, topic);
  expect(await readFile(path.join(currentTopic, "src/index.ts"), "utf8")).toContain(
    "commands: [echoCommand]"
  );
  // The reader checks declarations from the generated and service-bearing topics.
  const producer = "plugins/cli/topics/declaration-producer";
  const reader = "plugins/cli/topics/declaration-reader";
  const appPackage = createRequire(path.join(currentRoot, "package.json"));
  const sdkManifest = appPackage("@habitat-ai/sdk/package.json") as {
    readonly dependencies: Readonly<Record<string, string>>;
    readonly exports: Readonly<Record<string, unknown>>;
  };
  const rootManifest = JSON.parse(await readFile(path.join(currentRoot, "package.json"), "utf8"));
  const dependencies = {
    "@habitat-ai/sdk": rootManifest.dependencies["@habitat-ai/sdk"],
    "@oclif/core": rootManifest.dependencies["@oclif/core"],
    "@orpc/contract": sdkManifest.dependencies["@orpc/contract"],
    effect: rootManifest.dependencies.effect,
  };
  const manifest = { private: true, type: "module", version: "1.0.0", dependencies };
  const strictCompiler = { skipLibCheck: false, types: ["node"], noEmitOnError: true };
  const generatedManifest = JSON.parse(
    await readFile(path.join(currentTopic, "package.json"), "utf8")
  );
  await files(
    {
      [`${topic}/package.json`]: json({
        ...generatedManifest,
        exports: {
          ".": { types: "./dist/index.d.ts" },
          "./commands/echo": { types: "./dist/commands/echo.d.ts" },
        },
      }),
      [`${producer}/package.json`]: json({
        ...manifest,
        name: "@fixture/declaration-topic",
        exports: { ".": { types: "./dist/index.d.ts" } },
      }),
      [`${reader}/package.json`]: json({
        ...manifest,
        name: "@fixture/declaration-reader",
        dependencies: {
          ...dependencies,
          "@fixture/declaration-topic": "workspace:*",
          "@habitat-ai/plugin-foundation": "workspace:*",
        },
      }),
      [`${producer}/tsconfig.json`]: json({
        extends: "../../../../tsconfig.base.json",
        compilerOptions: {
          ...strictCompiler,
          rootDir: "src",
          outDir: "dist",
          declaration: true,
          emitDeclarationOnly: true,
        },
        include: ["src"],
      }),
      [`${reader}/tsconfig.json`]: json({
        extends: "../../../../tsconfig.base.json",
        // Consumers should get safe indexed access from the SDK on default TS settings.
        compilerOptions: { ...strictCompiler, noEmit: true, noUncheckedIndexedAccess: false },
        include: ["src"],
      }),
      [`${producer}/src/index.ts`]: `import { defineCliTopicPlugin, useService } from "@habitat-ai/sdk/plugins/cli";
import { createOclifCommand, type OclifCommandContext } from "@habitat-ai/sdk/plugins/cli/oclif";
import type { ServiceDefinition, ServiceRuntimeExport } from "@habitat-ai/sdk/service";
import { Args, Flags, type Interfaces } from "@oclif/core";
import type { ProcedureContract, Schema } from "@orpc/contract";

type Contract = { read: ProcedureContract<Schema<string>, Schema<number>, {}> };
type Reader = ServiceRuntimeExport<ServiceDefinition<"installed.reader", {}, undefined, undefined, undefined>, Contract>;
// This is the public declaration a sealed service package supplies to its topic.
declare const reader: Reader;
const services = { reader: useService(reader) };
const args: { text: Interfaces.Arg<string, Record<string, unknown>> } = { text: Args.string({ required: true }) };
const flags: { upper: Interfaces.BooleanFlag<boolean> } = { upper: Flags.boolean() };

export const command = createOclifCommand({
  id: "read",
  args,
  flags,
  effect: function* (context: OclifCommandContext<typeof args, typeof flags, typeof services>) {
    return { length: yield* context.clients.reader.withInvocation({}).read(context.args.text), upper: context.flags.upper === true };
  },
  present(value, cli, { args, flags }) {
    const text: string = args.text;
    const upper: boolean = flags.upper;
    cli.log(upper ? text.toUpperCase() : text, value.length);
    // @ts-expect-error The installed presenter knows exactly which flags the command declares.
    flags.missing;
    // @ts-expect-error Parsed arguments retain their native types.
    const wrong: number = args.text;
  },
});
export const fixed = defineCliTopicPlugin({ capability: "reader", services, commands: [command] });
export function createPlugin(options: { readonly instance: string }) {
  return defineCliTopicPlugin({
    capability: "reader", instance: options.instance, services, commands: [command],
  });
}`,
      [`${reader}/src/index.ts`]: `import { command, fixed, createPlugin } from "@fixture/declaration-topic";
import { foundation } from "@habitat-ai/plugin-foundation";
import { echoCommand } from "@habitat-ai/plugin-foundation/commands/echo";
import { defineCliTopicPlugin, type CliTopicPluginDefinition, type ServiceUses } from "@habitat-ai/sdk/plugins/cli";
import type { CommandDescriptor } from "@habitat-ai/sdk/plugins/cli/effect";
import { createOclifCommand, type OclifCommandContext, type OclifParsedInput } from "@habitat-ai/sdk/plugins/cli/oclif";
import type { ConstructionBoundServiceClient, ServiceDefinition, ServiceRuntimeExport, ServiceUse } from "@habitat-ai/sdk/service";
import type { ResourceRequirement } from "@habitat-ai/sdk/runtime/resources";
import type { Interfaces } from "@oclif/core";
import type { ProcedureContract, Schema } from "@orpc/contract";
import type { Effect } from "effect";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type Parts<C> = C extends CommandDescriptor<infer I, infer A, infer E, infer R, infer Context> ? [I, A, E, R, Context] : never;
type Echo = Parts<typeof echoCommand>;
type Generated = [
  Assert<Equal<typeof foundation.id, "cli.topic.foundation">>,
  Assert<Equal<typeof foundation.commands, readonly [typeof echoCommand]>>,
  Assert<Equal<Echo[0]["args"]["message"], string>>,
  Assert<Equal<Echo[0]["flags"]["uppercase"], boolean>>,
  Assert<Equal<Echo[1], { message: string }>>,
  Assert<Equal<keyof Echo[4]["clients"], never>>,
];
declare const echoInput: Echo[0];
// @ts-expect-error The generated echo accepts a string message.
const numericMessage: typeof echoInput.args.message = 42;

type Input = OclifParsedInput<{ text: Interfaces.Arg<string, Record<string, unknown>> }, { upper: Interfaces.BooleanFlag<boolean> }>;
type Contract = { read: ProcedureContract<Schema<string>, Schema<number>, {}> };
type Reader = ServiceRuntimeExport<ServiceDefinition<"installed.reader", {}, undefined, undefined, undefined>, Contract>;
type Actual = Parts<typeof command>;
type Context = Actual[4];
type Client = Context["clients"]["reader"];
type Read = ReturnType<Client["withInvocation"]>["read"];
type Plugin = ReturnType<typeof createPlugin>;
type Exact = [
  Assert<Equal<Actual[0], Input>>,
  Assert<Equal<Actual[0]["args"]["text"], string>>,
  Assert<Equal<Actual[0]["flags"]["upper"], boolean>>,
  Assert<Equal<Actual[1], { length: number; upper: boolean }>>,
  Assert<Equal<Actual[2], Error>>,
  Assert<Equal<Actual[3], never>>,
  Assert<Equal<keyof Context["clients"], "reader">>,
  Assert<Equal<Client, ConstructionBoundServiceClient<Contract, undefined>>>,
  Assert<Equal<Parameters<Read>[0], string>>,
  Assert<Equal<ReturnType<Read>, Effect.Effect<number, Error, never>>>,
  Assert<Equal<typeof fixed.id, "cli.topic.reader">>,
  Assert<Equal<typeof fixed.commands, readonly [typeof command]>>,
  Assert<Equal<typeof fixed.resourceRequirements, readonly []>>,
  Assert<Equal<Parameters<typeof createPlugin>, [options: { readonly instance: string }]>>,
  Assert<Equal<Plugin["capability"], "reader">>,
  Assert<Equal<Plugin["services"], { readonly reader: ServiceUse<Contract, Reader> }>>,
  Assert<Equal<Plugin["commands"], readonly [typeof command]>>,
];
// @ts-expect-error A topic exposes a frozen service selection.
fixed.services.reader = fixed.services.reader;
// @ts-expect-error A topic cannot change its command membership.
fixed.commands[0] = command;
declare const requirement: ResourceRequirement;
const required = defineCliTopicPlugin({ capability: "one", services: {}, commands: [], resourceRequirements: [requirement] });
type One = Assert<Equal<typeof required.resourceRequirements, readonly [ResourceRequirement]>>;
declare const optionalInput: { capability: "possible"; services: {}; commands: []; resourceRequirements?: readonly [ResourceRequirement] };
// @ts-expect-error An optional tuple cannot guarantee the first requirement.
defineCliTopicPlugin(optionalInput);
// @ts-expect-error Omitted requirements cannot be explicitly typed as nonempty.
defineCliTopicPlugin<"absent", {}, [], [ResourceRequirement]>({ capability: "absent", services: {}, commands: [] });

declare const context: Context;
declare const input: Actual[0];
const plugin = createPlugin({ instance: "installed" });
// @ts-expect-error A fixed topic is already a definition.
fixed();
// @ts-expect-error Required options cannot be omitted.
createPlugin();
// @ts-expect-error Required instance must be a string.
createPlugin({ instance: 42 });
// @ts-expect-error Only the declared reader client is present.
context.clients.missing;
// @ts-expect-error The reader has no invocation lane.
context.clients.reader.withInvocation({ invocation: "invented" });
// @ts-expect-error The procedure admits a string.
context.clients.reader.withInvocation({}).read(42);
// @ts-expect-error The parsed argument is a string.
const wrongArg: number = input.args.text;
// @ts-expect-error The parsed flag is a boolean.
const wrongFlag: string = input.flags.upper;
// @ts-expect-error There is exactly one command in the tuple.
plugin.commands[1];
// @ts-expect-error The topic must supply the command's declared reader.
defineCliTopicPlugin({ capability: "missing", services: {}, commands: [command] });

type Writer = ServiceRuntimeExport<ServiceDefinition<"installed.writer", {}, undefined, undefined, undefined>, {
  write: ProcedureContract<Schema<number>, Schema<string>, {}>;
}>;
declare const writer: ServiceUse<Writer["contract"], Writer>;
// @ts-expect-error A matching alias cannot substitute a different router.
defineCliTopicPlugin({ capability: "wrong", services: { reader: writer }, commands: [command] });

const plain = createOclifCommand({ id: "ping", args: {}, flags: {}, effect: function* () { return 1; } });
const commands = [plain, command];
const inline = defineCliTopicPlugin({ capability: "both", services: fixed.services, commands: [plain, command] });
type Ordered = Assert<Equal<typeof inline.commands, readonly [typeof plain, typeof command]>>;
const both = defineCliTopicPlugin({ capability: "pair", instance: "local", services: fixed.services, commands });
type Occurrence = Assert<Equal<typeof both.instance, "local" | undefined>>;
// @ts-expect-error A list still includes the reader command.
defineCliTopicPlugin({ capability: "missing", services: {}, commands });
declare const selected: typeof plain | typeof command;
// @ts-expect-error Every possible command needs to work with the selected services.
defineCliTopicPlugin({ capability: "missing", services: {}, commands: [selected] });
type Erased = CliTopicPluginDefinition["commands"][number];
const erased: Erased = command;
const batch: readonly Erased[] = [command];
// @ts-expect-error An erased descriptor cannot establish which clients it accepts.
defineCliTopicPlugin({ capability: "missing", services: {}, commands: [erased] });
// @ts-expect-error Erasing the whole list must not bypass the check either.
defineCliTopicPlugin({ capability: "missing", services: {}, commands: batch });

type Mixed = typeof fixed.services & ServiceUses;
declare const mixed: OclifCommandContext<{}, {}, Mixed>;
mixed.clients.reader.withInvocation({}).read("ok");
mixed.clients.other?.serviceId;
// @ts-expect-error A string index signature does not guarantee this binding.
mixed.clients.other.serviceId;
declare const patterned: OclifCommandContext<{}, {}, Record<\`extra:\${string}\`, ServiceUse>>;
// @ts-expect-error A patterned index does not guarantee this binding either.
patterned.clients["extra:unknown"].serviceId;`,
    },
    currentRoot
  );
  await installWorkspace(currentRoot);
  for (const file of ["src/commands/echo.ts", "test/commands/echo.test.ts"]) {
    expect(await readFile(path.join(currentTopic, file))).toEqual(
      await readFile(path.join(root, topic, file))
    );
  }
  // A /service import in the same compilation can hide a declaration emit failure.
  for (const file of await listFiles(path.join(currentTopic, "src"))) {
    expect(await readFile(path.join(currentTopic, "src", file), "utf8"), file).not.toContain(
      "@habitat-ai/sdk/service"
    );
  }
  await qualifyTopic(currentRoot, "5.1.18", "24.19.5");
  const sdkRoot = path.dirname(await realpath(appPackage.resolve("@habitat-ai/sdk/package.json")));
  for (const owner of [producer, reader]) {
    expect(
      await assertInstalledVersion(
        currentRoot,
        path.join(currentRoot, owner, "package.json"),
        "@habitat-ai/sdk",
        input.version
      )
    ).toBe(sdkRoot);
  }
  const compiler = path.join(currentRoot, "node_modules/typescript/bin/tsc");
  await succeeds("node", [compiler, "-p", "tsconfig.json"], path.join(currentRoot, producer));
  for (const file of [
    `${topic}/dist/index.d.ts`,
    `${topic}/dist/commands/echo.d.ts`,
    `${producer}/dist/index.d.ts`,
  ]) {
    const declaration = await readFile(path.join(currentRoot, file), "utf8");
    expect(declaration, file).not.toMatch(/@habitat-ai\/sdk\/dist\/|(?:node_modules|\.bun)[/\\]/u);
    for (const [, specifier] of declaration.matchAll(/["'](@habitat-ai\/sdk(?:\/[^"']*)?)["']/gu)) {
      expect(Object.keys(sdkManifest.exports), file).toContain(
        specifier === "@habitat-ai/sdk" ? "." : specifier.replace("@habitat-ai/sdk", ".")
      );
    }
  }
  // The reader resolves the workspace packages through their types-only exports.
  await rm(path.join(currentTopic, "src"), { recursive: true });
  await rm(path.join(currentRoot, producer, "src"), { recursive: true });
  await succeeds("node", [compiler, "-p", "tsconfig.json"], path.join(currentRoot, reader));
}

async function assertInstalledVersion(
  root: string,
  caller: string,
  name: string,
  version: string
): Promise<string> {
  const require = createRequire(caller);
  const manifest = await realpath(require.resolve(`${name}/package.json`));
  const relative = path.relative(await realpath(root), manifest);
  const segments = relative.split(path.sep);
  expect(path.isAbsolute(relative), manifest).toBe(false);
  expect(segments, manifest).not.toContain("..");
  expect(segments, manifest).toContain("node_modules");
  expect(JSON.parse(await readFile(manifest, "utf8")), manifest).toMatchObject({ name, version });
  return path.dirname(manifest);
}

async function listFiles(root: string, relative = ""): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(path.join(root, relative), { withFileTypes: true })) {
    if (["node_modules", ".nx", ".git", "dist"].includes(entry.name)) continue;
    const name = path.posix.join(relative, entry.name);
    if (entry.isDirectory()) result.push(...(await listFiles(root, name)));
    else result.push(name);
  }
  return result.sort();
}

async function snapshot(root: string) {
  return Promise.all(
    (await listFiles(root)).map(async (file) => {
      const absolute = path.join(root, file);
      return {
        file,
        hash: createHash("sha256")
          .update(await readFile(absolute))
          .digest("hex"),
        mtime: (await stat(absolute)).mtimeMs,
      };
    })
  );
}

// Check the installed identities from the new Node process. The test runner may still
// resolve the old peer through its module cache after an in-place upgrade.
const discoverySource = `import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { defineApp, defineEntrypoint, defineProcessCatalog } from "@habitat-ai/sdk/app";
import { defineRuntimeProfile } from "@habitat-ai/sdk/runtime/profiles";
import { deriveRuntimeArtifacts } from "@habitat-ai/sdk/runtime/derivation";
import { createOclifSourceBundle } from "@habitat-ai/cli/host";
import { foundation } from "./plugins/cli/topics/foundation/dist/index.js";
const appRequire = createRequire(import.meta.url);
const hostRequire = createRequire(appRequire.resolve("@habitat-ai/cli/host"));
const topicRequire = createRequire(new URL("./plugins/cli/topics/foundation/package.json", import.meta.url));
assert.equal(appRequire("@oclif/core/package.json").version, "5.1.18");
for (const name of ["@habitat-ai/sdk/plugins/cli/oclif", "@oclif/core", "effect"]) {
  assert.equal(topicRequire.resolve(name), appRequire.resolve(name), name);
  assert.equal(hostRequire.resolve(name), appRequire.resolve(name), name);
}
const app = defineApp({id:"fixture", plugins:[foundation]});
const processes = defineProcessCatalog({cli:{id:"cli",roles:["cli"],harness:"fixture.oclif"}});
const profile = defineRuntimeProfile({id:"local",providers:[],configSources:[],harnesses:["fixture.oclif"]});
export const entrypoint = defineEntrypoint({id:"fixture.cli",app,profile,process:processes.cli,identity:{app:"fixture",process:"cli",entrypoint:"fixture.cli",deployment:"test",source:"generator"}});
export const sourceBundle = createOclifSourceBundle(deriveRuntimeArtifacts({entrypoint,profileId:profile.id}));
export const COMMANDS = sourceBundle.COMMANDS;
export { FINALLY_HOOK } from "@habitat-ai/cli/host";
`;

const invocationSource = `import { startApp } from "@habitat-ai/sdk/app";
import { createOclifHost } from "@habitat-ai/cli/host";
import { entrypoint, sourceBundle } from "./discovery.mjs";
const host = createOclifHost({harnessId:"fixture.oclif",root:process.cwd(),sourceBundle,args:process.argv.slice(2)});
await host.execute(()=>startApp(entrypoint,{sources:{appRoot:process.cwd()},integrations:[host.integration],finalization:{policy:"waitForNativeStop",deadlineMs:1000}}));
`;
