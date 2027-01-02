import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parse as parseToml } from "smol-toml";
import * as ts from "typescript";
import { expect } from "vitest";
import { type CommandResult, consumerNxCache, type RunCommandOptions } from "./run-command.js";

interface InstalledExampleInput {
  readonly root: string;
  readonly version: string;
  readonly assertCandidateLockfile: (root: string) => Promise<void>;
  readonly run: (
    executable: string,
    args: readonly string[],
    options?: RunCommandOptions
  ) => Promise<Readonly<CommandResult>>;
}

const app = "apps/greeting";
const service = "services/greeting";
const topic = "plugins/cli/topics/greeting";
const words = "resources/words";
const hiddenTest = `${words}/providers/dictionary/test/generated/hidden.test.ts`;
const output = ({ stdout, stderr }: Readonly<CommandResult>) => stdout + stderr;
type RunNx = (args: readonly string[]) => Promise<Readonly<CommandResult>>;

/** Exercise the published route in a Bun workspace that already has its own files. */
export async function prepareInstalledExample(input: InstalledExampleInput) {
  const { root, run, version } = input;
  const environment = {
    ...consumerNxCache(root),
    PATH: `${path.join(root, "node_modules/.bin")}${path.delimiter}${process.env.PATH ?? ""}`,
  };
  const nx = (args: readonly string[]) =>
    run("bunx", args, { cwd: root, env: environment, timeoutMs: 120_000 });
  await adoptWorkspace(input, nx);
  await checkPackageEntries(input, environment);
  await generateExample(input, nx);
  await checkResolvedPackages(root, version);
  const workspace = (command: "ci" | "check") =>
    run("bun", ["run", command, "--parallel=2", "--outputStyle=static"], {
      cwd: root,
      env: environment,
      timeoutMs: 120_000,
    });
  // Simulate withdrawn sources before the first build can cache their old output.
  const withdrawn = [
    path.join(root, app, "dist/runtime/profiles/retired.js"),
    path.join(root, words, "dist/providers/retired.d.ts"),
  ];
  for (const file of withdrawn) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, "export {};\n");
  }
  const cold = await workspace("ci");
  expect(cold.exitCode, output(cold)).toBe(0);
  for (const file of withdrawn)
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
  const appFiles = await readdir(path.join(root, app, "dist"));
  expect(appFiles).toContain("cli.js");
  expect(appFiles).not.toContain("cli.d.ts");
  expect(await readdir(path.join(root, service, "dist"))).toContain("client.d.ts");
  for (const id of [
    "@example/greeting-app",
    "@example/greeting-topic",
    "@example/greeting-service",
    "@example/words",
    "provider-words-dictionary",
  ]) {
    expect(cold.stdout, id).toContain(`"ownerProject": "${id}"`);
  }
  const fullCheck = () => workspace("check");
  return {
    checkLineage: () => checkExampleLineage(input, environment),
    checkPlacement: () => checkPlacementLimit(input, environment, fullCheck),
    checkGates: () => checkConsumerGates(input, nx, environment, workspace),
    checkDirectoryEntry: () => checkDirectoryEntry(input, environment, fullCheck),
    runCommand: () => runInstalledCommand(input, nx, environment),
  };
}

async function checkExampleLineage(
  { root, run }: InstalledExampleInput,
  environment: NodeJS.ProcessEnv
) {
  const pin = path.join(root, service, "habitat.toml");
  const file = path.join(root, service, "src/client.ts");
  const [manifest, source] = await Promise.all([readFile(pin, "utf8"), readFile(file, "utf8")]);
  const instanceId = "@example/greeting-service";
  const ruleId = "service_v12_client_lineage";
  const check = async (ok: boolean) => {
    const result = await run(
      path.join(root, "node_modules/.bin/habitat"),
      ["check", "--instance", instanceId, "--rule", ruleId],
      { cwd: root, env: environment }
    );
    expect(result.exitCode, output(result)).toBe(ok ? 0 : 1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok,
      applications: [
        {
          instanceId,
          ruleId,
          status: ok ? "pass" : "fail",
          disposition: { kind: "evaluated" },
          findings: ok
            ? []
            : [expect.objectContaining({ path: `${service}/src/client.ts`, severity: "error" })],
        },
      ],
    });
  };
  expect(source).toContain(
    "export const greetingService = sealService(definition, { view: router });"
  );
  expect(parseToml(manifest).blueprintVersion).toBe(12);
  try {
    await check(true);
    const publicClient = await run(
      "bun",
      [
        "--eval",
        'import * as client from "@example/greeting-service/client"; console.log(JSON.stringify(Object.keys(client).sort()));',
      ],
      { cwd: path.join(root, topic), env: environment }
    );
    expect(publicClient.exitCode, output(publicClient)).toBe(0);
    expect(JSON.parse(publicClient.stdout)).toEqual(["createClient", "greetingService"]);
    const hello = await run("bun", [`${app}/dist/src/index.js`, "hello"], {
      cwd: root,
      env: { ...environment, GREETING_LANGUAGE: "ro" },
    });
    expect(hello, output(hello)).toMatchObject({ exitCode: 0, stdout: "Bună\n", stderr: "" });
    for (const reference of ["return createRouterClient(router,", "view: router"]) {
      const swapped = source.replace(reference, reference.replace("router", "other"));
      expect(swapped).not.toBe(source);
      await writeFile(file, `${swapped}\nconst other = { ...router };\n`);
      await check(false);
    }
  } finally {
    await writeFile(file, source);
  }
}

async function checkRelocatedGreeting({ root, run }: InstalledExampleInput) {
  // Siblings of the consumer cannot resolve its workspace packages.
  const parent = path.dirname(root);
  const stage = path.join(parent, "greeting-stage");
  const target = path.join(parent, "greeting-target");
  const archive = path.join(parent, "greeting.tar");
  const built = await run(
    "bun",
    [
      "build",
      "dist/src/index.js",
      "dist/cli.js",
      "--target=bun",
      "--splitting",
      "--external=typescript",
      "--define=__dirname:import.meta.dir",
      `--outdir=${path.join(stage, "dist")}`,
    ],
    { cwd: path.join(root, app) }
  );
  expect(built.exitCode, output(built)).toBe(0);
  await mkdir(path.join(stage, "bin"));
  await writeFile(path.join(stage, "bin/run.js"), 'import "../dist/src/index.js";\n');
  const metadata = await readFile(path.join(root, app, "package.json"), "utf8");
  await writeFile(path.join(stage, "package.json"), metadata);
  const packed = await run("tar", ["-cf", archive, "package.json", "bin/run.js", "dist"], {
    cwd: stage,
    env: { COPYFILE_DISABLE: "1" },
  });
  expect(packed.exitCode, output(packed)).toBe(0);
  await mkdir(target);
  const unpacked = await run("tar", ["-xf", archive], { cwd: target });
  expect(unpacked.exitCode, output(unpacked)).toBe(0);

  const hook = "oclif:@example/greeting-app:hooks:finally";
  const hello = (language: string, ...args: string[]) =>
    run(
      "bun",
      ["--no-env-file", "--no-install", path.join(target, "bin/run.js"), "hello", ...args],
      {
        cwd: parent,
        env: { GREETING_LANGUAGE: language, DEBUG: language === "ro" ? hook : "" },
      }
    );
  const english = await hello("en");
  expect(english, output(english)).toMatchObject({ exitCode: 0, stdout: "Hello\n", stderr: "" });
  const help = await hello("en", "--help");
  expect(help.exitCode, output(help)).toBe(0);
  expect(help.stdout).toContain("greeting hello");
  const rejected = await hello("en", "--json");
  expect(rejected.exitCode, output(rejected)).toBe(2);
  expect(rejected.stderr).toContain("Nonexistent flag: --json");

  const romanian = await hello("ro");
  expect(romanian, output(romanian)).toMatchObject({ exitCode: 0, stdout: "Bună\n" });
  const discovery = path.join(target, "dist/cli.js");
  expect(romanian.stderr).toContain(`${hook} start (import) ${discovery}`);
  expect(romanian.stderr.split(`${hook} done`)).toHaveLength(2);

  // A successful greeting alone cannot detect a lost application hook.
  const manifest = path.join(target, "package.json");
  const pkg = JSON.parse(metadata);
  delete pkg.oclif.hooks;
  await writeFile(manifest, JSON.stringify(pkg));
  const missing = await hello("ro");
  expect(missing, output(missing)).toMatchObject({ exitCode: 0, stdout: "Bună\n" });
  expect(missing.stderr).not.toContain(`${hook} done`);
  await writeFile(manifest, metadata);
  await rm(discovery);
  const undiscoverable = await hello("en");
  expect(undiscoverable.exitCode, output(undiscoverable)).not.toBe(0);
  expect(undiscoverable.stderr).toContain("MODULE_NOT_FOUND");
  expect(undiscoverable.stdout.trim()).toBe("");
}

async function runInstalledCommand(
  input: InstalledExampleInput,
  nx: RunNx,
  environment: NodeJS.ProcessEnv
) {
  const { root, run, version } = input;
  const hello = (language?: string, ...args: string[]) =>
    run("bun", [`${app}/dist/src/index.js`, "hello", ...args], {
      cwd: root,
      env: { ...environment, GREETING_LANGUAGE: language },
      timeoutMs: 30_000,
    });
  // Exercise the artifacts produced by the consumer's own CI, before rebuilding anything.
  await checkRuntime(root, hello);
  await checkRelocatedGreeting(input);
  const rejected = await hello("en", "--json");
  expect(rejected.exitCode, output(rejected)).toBe(2);
  expect(rejected.stderr).toContain("Nonexistent flag: --json");
  // Oclif prints a blank line with usage. The command must not print a greeting.
  expect(rejected.stdout.trim()).toBe("");

  // The original rejected French. Try the extension straight from the installed guide.
  const guide = await readFile(path.join(root, "node_modules/@habitat-ai/cli/README.md"), "utf8");
  const presets = guide.split(/\s+/u).filter((arg) => arg.startsWith("--preset="));
  expect(new Set(presets)).toEqual(new Set([`--preset=@habitat-ai/cli@${version}`]));
  const section = guide.split(/^### Add French\r?$/mu)[1]?.split(/^#/mu)[0];
  const snippet = section?.match(/^```ts\r?\n([\s\S]+?)\r?\n```\r?$/mu)?.[1];
  if (!snippet) throw new Error("Expected a French dictionary example in the installed CLI guide.");
  const profile = path.join(root, app, "runtime/profiles/local.ts");
  const source = await readFile(profile, "utf8");
  const selection = /^const language =[\s\S]*?(?=^export const profile =)/mu;
  expect(source).toMatch(selection);
  await writeFile(
    profile,
    source.replace(selection, () => snippet + "\n\n")
  );
  // Move the only command below two groups. Its ID and the app's source bundle stay fixed.
  const topicSource = path.join(root, topic, "src");
  const command = path.join(topicSource, "commands/hello.ts");
  const commands = path.join(root, topic, "dist/commands");
  expect(await readdir(commands)).toEqual(expect.arrayContaining(["hello.js", "hello.d.ts"]));
  const index = path.join(topicSource, "index.ts");
  const plain = await readFile(command, "utf8");
  const group = path.join(topicSource, "commands/world/greetings");
  await mkdir(group, { recursive: true });
  await writeFile(
    path.join(group, "hello.ts"),
    plain
      .replace('"../services.js"', '"../../../services.js"')
      .replace('id: "hello",', 'id: "hello",\n  enableJsonFlag: true,')
  );
  await rm(command);
  await writeFile(
    index,
    (await readFile(index, "utf8")).replace(
      "./commands/hello.js",
      "./commands/world/greetings/hello.js"
    )
  );
  const built = await nx([
    "nx",
    "run-many",
    "-p",
    "@example/greeting-topic",
    "@example/greeting-app",
    "-t",
    "build",
    "check:policy",
    "--outputStyle=static",
  ]);
  expect(built.exitCode, output(built)).toBe(0);
  expect(built.stdout).toContain("plugin_cli_topic_v3_structure");
  const previous = await readdir(commands);
  expect(previous).not.toContain("hello.js");
  expect(previous).not.toContain("hello.d.ts");
  expect(await readdir(path.join(commands, "world/greetings"))).toEqual(
    expect.arrayContaining(["hello.js", "hello.d.ts"])
  );
  for (const [language, greeting] of Object.entries({ en: "Hello", ro: "Bună", fr: "Bonjour" })) {
    const result = await hello(language);
    expect(result, output(result)).toMatchObject({
      exitCode: 0,
      stdout: `${greeting}\n`,
      stderr: "",
    });
  }
  const json = await hello("fr", "--json");
  expect(json, output(json)).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(json.stdout)).toEqual({ message: "Bonjour" });
  const invalid = await hello("zz");
  expect(invalid.exitCode, output(invalid)).not.toBe(0);
  expect(invalid.stderr).toContain("Invalid GREETING_LANGUAGE");
  expect(invalid.stdout).toBe("");

  // The extra reader and plugin packages change the lockfile for every project.
  await checkDeclarationConsumer(input);
}

async function adoptWorkspace({ root, run, version }: InstalledExampleInput, nx: RunNx) {
  await mkdir(root);
  await writeFile(path.join(root, ".gitignore"), "node_modules/\ndist/\n.nx/\n.habitat/cache/\n");
  await writeFile(path.join(root, ".nxignore"), `${hiddenTest}\n`);
  await writeFile(path.join(root, "nx.json"), "{}\n");
  await writeFile(path.join(root, "README.md"), "Existing application notes.\n");
  await writeFile(
    path.join(root, "tsconfig.base.json"),
    JSON.stringify({
      compilerOptions: {
        composite: true,
        declarationMap: true,
        declarationDir: "shared-types",
        emitDeclarationOnly: true,
        mapRoot: "maps",
      },
    })
  );
  const rootManifest = path.join(root, "package.json");
  await writeFile(
    rootManifest,
    JSON.stringify({
      name: "example-consumer",
      private: true,
      type: "module",
      packageManager: "bun@1.5.0",
      workspaces: ["packages/*"],
      devDependencies: { nx: "24.2.1" },
    })
  );
  const git = await run("git", ["init", "--quiet"], { cwd: root });
  expect(git.exitCode, output(git)).toBe(0);
  const install = await run("bun", ["install", "--ignore-scripts"], { cwd: root });
  expect(install.exitCode, output(install)).toBe(0);
  const added = await nx(["nx", "add", `@habitat-ai/cli@${version}`, "--no-interactive"]);
  expect(added.exitCode, output(added)).toBe(0);
}

async function generateExample(
  { root, run, assertCandidateLockfile }: InstalledExampleInput,
  nx: RunNx
) {
  const generate = ["nx", "generate", "@habitat-ai/cli:example", "--no-interactive"];
  async function refuses(before: Record<string, string>, diagnostic: RegExp) {
    const refused = await nx(generate);
    expect(refused.exitCode, output(refused)).not.toBe(0);
    expect(output(refused).replaceAll("\\", "/")).toMatch(diagnostic);
    expect(await snapshot(root)).toEqual(before);
  }

  const rootManifest = path.join(root, "package.json");
  const original = await readFile(rootManifest, "utf8");
  const conflicting = JSON.parse(original);
  conflicting.devDependencies["@habitat-ai/sdk"] = "0.0.0";
  try {
    await writeFile(rootManifest, JSON.stringify(conflicting));
    await refuses(await snapshot(root), /@habitat-ai\/sdk@.*Align package\.json.*bun install/u);
  } finally {
    await writeFile(rootManifest, original);
  }

  // Seed just one destination so a partial write elsewhere has a visible effect.
  await mkdir(path.join(root, "services"), { recursive: true });
  await mkdir(path.join(root, service));
  try {
    await writeFile(path.join(root, service, "user-notes.txt"), "Preexisting service notes.\n");
    await refuses(
      await snapshot(root),
      /Cannot generate the greeting example[^\n]*services\/greeting/u
    );
  } finally {
    await rm(path.join(root, service), { recursive: true });
  }

  const before = await snapshot(root);
  const dry = await nx([...generate, "--dry-run"]);
  expect(dry.exitCode, output(dry)).toBe(0);
  for (const destination of [app, service, topic, words]) {
    expect(dry.stdout.replaceAll("\\", "/")).toContain(`CREATE ${destination}/package.json`);
  }
  expect(await snapshot(root)).toEqual(before);

  const generated = await nx(generate);
  expect(generated.exitCode, output(generated)).toBe(0);
  const policyPath = "scripts/habitat/required-policy.json";
  const { "bun.lock": originalLock, [policyPath]: originalPolicy, ...priorFiles } = before;
  const after = await snapshot(root);
  expect(after).toMatchObject(priorFiles);
  expect(after["bun.lock"]).not.toBe(originalLock);
  expect(originalPolicy).toBeDefined();
  expect(after[policyPath]).not.toBe(originalPolicy);
  const selection = JSON.parse(await readFile(path.join(root, policyPath), "utf8"));
  const packages = [
    "@example/greeting-app",
    "@example/greeting-service",
    "@example/greeting-topic",
    "@example/words",
  ];
  expect(selection.owners.map(({ owner }: { owner: string }) => owner)).toEqual([
    ...packages,
    "provider-words-dictionary",
  ]);
  expect(selection.owners).toContainEqual(
    expect.objectContaining({
      owner: "@example/greeting-app",
      instance: expect.objectContaining({
        blueprint: "app",
        version: 3,
        source: "@habitat-ai/sdk",
      }),
    })
  );
  expect(selection.owners).toContainEqual(
    expect.objectContaining({
      owner: "@example/greeting-service",
      instance: expect.objectContaining({
        blueprint: "service",
        version: 12,
        source: "@habitat-ai/sdk",
      }),
    })
  );
  expect(selection.owners).toContainEqual(
    expect.objectContaining({
      owner: "@example/greeting-topic",
      instance: expect.objectContaining({ blueprint: "plugin-cli-topic", version: 3 }),
    })
  );
  const required = packages.flatMap((project) => [
    { project, target: "typecheck" },
    { project, preset: "diagnostics:effect" },
  ]);
  expect(selection.requiredTargets).toHaveLength(required.length);
  expect(selection.requiredTargets).toEqual(expect.arrayContaining(required));
  const providerProject = path.join(root, words, "providers/dictionary/project.json");
  expect(JSON.parse(await readFile(providerProject, "utf8"))).toMatchObject({
    name: "provider-words-dictionary",
  });
  await assertCandidateLockfile(root);

  const entrypoint = path.join(root, app, "src/index.ts");
  await writeFile(entrypoint, "// Edited after generation.\n", { flag: "a" });
  await refuses(await snapshot(root), /Cannot generate the greeting example/u);

  const replay = await run("bun", ["install", "--frozen-lockfile"], { cwd: root });
  expect(replay.exitCode, output(replay)).toBe(0);
  expect((await snapshot(root))["bun.lock"]).toBe(after["bun.lock"]);
}

async function checkResolvedPackages(root: string, version: string) {
  const lockPath = path.join(root, "bun.lock");
  const lock = ts.parseConfigFileTextToJson(lockPath, await readFile(lockPath, "utf8"));
  expect(lock.error).toBeUndefined();
  const { packages } = lock.config as { packages: Record<string, readonly [string, ...unknown[]]> };
  const orpc = Object.values(packages)
    .map(([resolved]) => resolved)
    .filter((resolved) => resolved.startsWith("@orpc/"))
    .sort();
  const expectedOrpc = [
    "client",
    "contract",
    "effect",
    "json-schema",
    "openapi",
    "opentelemetry",
    "server",
    "shared",
  ];
  const appRequire = createRequire(path.join(root, app, "package.json"));
  const cli = JSON.parse(
    await readFile(appRequire.resolve("@habitat-ai/cli/package.json"), "utf8")
  );
  const orpcVersion = cli.dependencies["@orpc/contract"];
  expect(orpc).toEqual(expectedOrpc.map((name) => `@orpc/${name}@${orpcVersion}`));
  const workspace = await realpath(root);
  for (const name of ["@habitat-ai/cli", "@habitat-ai/sdk"]) {
    expect(packages[name]?.[0]).toBe(`${name}@${version}`);
    const installed = await realpath(appRequire.resolve(`${name}/package.json`));
    const relative = path.relative(workspace, installed);
    const segments = relative.split(path.sep);
    expect(path.isAbsolute(relative), installed).toBe(false);
    expect(segments, installed).not.toContain("..");
    expect(segments, installed).toContain("node_modules");
    expect(JSON.parse(await readFile(installed, "utf8"))).toMatchObject({ name, version });
  }

  const cliRequire = createRequire(
    await realpath(appRequire.resolve("@habitat-ai/cli/package.json"))
  );
  const sdkRequire = createRequire(
    await realpath(appRequire.resolve("@habitat-ai/sdk/package.json"))
  );
  for (const owner of [app, topic]) {
    const manifest = JSON.parse(await readFile(path.join(root, owner, "package.json"), "utf8"));
    expect(manifest, owner).not.toHaveProperty("dependencies.effect");
    expect(manifest, owner).not.toHaveProperty("devDependencies.effect");
  }
  const serviceRequire = createRequire(path.join(root, service, "package.json"));
  expect(serviceRequire("./package.json").dependencies["@orpc/client"]).toBe(orpcVersion);
  const effectRequire = createRequire(
    await realpath(cliRequire.resolve("@orpc/effect/extensions/effect"))
  );
  for (const name of ["@orpc/server", "@orpc/contract"]) {
    const manifest = `${name}/package.json`;
    const resolved = await realpath(serviceRequire.resolve(manifest));
    for (const owner of [cliRequire, sdkRequire, effectRequire]) {
      expect(await realpath(owner.resolve(manifest))).toBe(resolved);
    }
  }
  const sdk = "@habitat-ai/sdk/package.json";
  for (const owner of [serviceRequire, cliRequire]) {
    expect(await realpath(owner.resolve(sdk))).toBe(await realpath(appRequire.resolve(sdk)));
  }
}

async function expectPlacementFailures(
  { root, run }: InstalledExampleInput,
  env: NodeJS.ProcessEnv,
  placementIssues: readonly { code: string; path: string; message: unknown }[],
  via: "check" | "pre-push" = "check"
) {
  const options = { cwd: root, env, timeoutMs: 120_000 };
  const standalone = await run("bun", ["node_modules/@habitat-ai/cli/bin/run.js", "check"], {
    ...options,
    timeoutMs: 60_000,
  });
  expect(standalone.exitCode, output(standalone)).toBe(1);
  const report = JSON.parse(standalone.stdout);
  expect(report).toMatchObject({ _tag: "Completed", ok: false, placementIssues });
  const scheduled =
    via === "pre-push"
      ? await run("git", ["hook", "run", "pre-push", "--", "origin"], options)
      : await run("bun", ["run", "check", "--parallel=2", "--outputStyle=static"], options);
  const diagnostics = output(scheduled);
  expect(scheduled.exitCode, diagnostics).not.toBe(0);
  for (const issue of report.placementIssues) {
    expect(diagnostics).toContain(issue.path);
    expect(diagnostics).toContain(issue.message);
  }
  return diagnostics;
}

// Test root package registrations before there are application projects to rebuild.
async function checkPackageEntries(input: InstalledExampleInput, env: NodeJS.ProcessEnv) {
  const { root, run } = input;
  const manifest = path.join(root, "package.json");
  const before = await readFile(manifest, "utf8");
  const target = "scripts/habitat/check.mjs";
  const vendor = path.join(root, "vendor");
  await mkdir(vendor);
  try {
    await writeFile(
      manifest,
      JSON.stringify({
        ...JSON.parse(before),
        bin: { greet: target },
        exports: { "./check": `./${target}`, "./tools/*": "./scripts/habitat/*.mjs" },
      })
    );
    await expectPlacementFailures(input, env, [
      {
        code: "authority-package-command",
        path: "package.json",
        message: expect.stringContaining(target),
      },
      {
        code: "authority-package-entry",
        path: "package.json",
        message: expect.stringContaining(`exports[./check] targets ${target}`),
      },
      {
        code: "authority-package-entry",
        path: "package.json",
        message: expect.stringContaining(`exports[./tools/*] targets ${target}`),
      },
    ]);

    // Expose just the vendor file. The workspace has no application caller.
    await writeFile(path.join(vendor, "marker.mjs"), 'console.log("vendor marker");\n');
    await writeFile(
      manifest,
      JSON.stringify({ ...JSON.parse(before), exports: { "./proof": "./vendor/marker.mjs" } })
    );
    const options = { cwd: root, env, timeoutMs: 60_000 };
    const loaded = await run("bun", ["-e", 'import "example-consumer/proof"'], options);
    expect(loaded, output(loaded)).toMatchObject({ exitCode: 0, stdout: "vendor marker\n" });
    const issue = {
      code: "authority-package-entry",
      path: "package.json",
      message:
        "exports[./proof] targets vendor/marker.mjs but vendor files have no production owner. Point it to a public module of a selected production project or remove the entry.",
    };
    const resolved = await run(
      "bun",
      ["node_modules/@habitat-ai/cli/bin/run.js", "resolve", "--placement"],
      options
    );
    expect(resolved, output(resolved)).toMatchObject({
      exitCode: 1,
      stdout: `${issue.path} [${issue.code}] ${issue.message}\n`,
    });
    const diagnostics = await expectPlacementFailures(input, env, [issue]);
    expect(diagnostics).toContain(`${issue.path}: ${issue.message}`);

    // Removing only the export must repair the warm check with the file still present.
    await writeFile(manifest, before);
    const repaired = await run("bun", ["run", "check"], options);
    expect(repaired.exitCode, output(repaired)).toBe(0);
    expect(repaired.stdout).toContain("Habitat verified the check graph for 0 reviewed owners.");
  } finally {
    await writeFile(manifest, before);
    await rm(vendor, { recursive: true });
  }
}

async function checkPlacementLimit(
  { root, run }: InstalledExampleInput,
  env: NodeJS.ProcessEnv,
  fullCheck: () => Promise<CommandResult>
) {
  const directory = path.join(root, "detached");
  const files = Array.from({ length: 101 }, (_, i) => `detached/${1000 + i}.mjs`);
  const notice =
    "1 more placement finding omitted. Fix the listed findings and rerun the same command.";
  await mkdir(directory);
  try {
    for (const file of files) await writeFile(path.join(root, file), "export {};\n");
    // One repair reveals the omitted file without changing the warm project graph.
    for (const remaining of [101, 100, 0]) {
      if (remaining === 100) await rm(path.join(root, files[0]));
      if (remaining === 0) await rm(directory, { recursive: true });
      const listed = files.slice(files.length - remaining).slice(0, 100);
      const cli = async (...args: string[]) => {
        const result = await run("bun", ["node_modules/@habitat-ai/cli/bin/run.js", ...args], {
          cwd: root,
          env,
          timeoutMs: 60_000,
        });
        expect(result.exitCode, output(result)).toBe(remaining ? 1 : 0);
        return result.stdout;
      };

      const checked = JSON.parse(await cli("check", "--json"));
      const resolved = JSON.parse(await cli("resolve", "--placement", "--json"));
      expect(checked).toMatchObject({ _tag: "Completed", ok: remaining === 0 });
      expect(resolved._tag).toBe("Resolved");
      expect(resolved.catalog.applications.length).toBeGreaterThan(0);
      expect(resolved.placementIssues).toEqual(checked.placementIssues);
      expect(checked.placementIssues?.map((issue: { path: string }) => issue.path) ?? []).toEqual(
        listed
      );
      const lines = (await cli("resolve", "--placement")).trim().split("\n");
      const scheduled = await fullCheck();
      const diagnostics = output(scheduled);
      expect(scheduled.exitCode, diagnostics).toBe(remaining ? 1 : 0);
      expect(diagnostics.includes("detached/1100.mjs")).toBe(remaining === 100);
      if (remaining > 100) {
        expect(checked.placementTruncation).toEqual({ omittedCount: 1, message: notice });
        expect(lines.pop()).toBe(notice);
        expect(diagnostics).toContain(notice);
      } else {
        expect(checked).not.toHaveProperty("placementTruncation");
        expect(diagnostics).not.toContain("placement finding omitted");
      }
      expect(resolved.placementTruncation).toEqual(checked.placementTruncation);
      expect(lines).toEqual(
        remaining
          ? listed.map((file) => expect.stringContaining(`${file} [authority-unowned-source]`))
          : ["No placement issues found."]
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkDirectoryEntry(
  input: InstalledExampleInput,
  env: NodeJS.ProcessEnv,
  fullCheck: () => Promise<Readonly<CommandResult>>
) {
  const { root, run } = input;
  const caller = `${app}/src/uses-fixture.ts`;
  const fixtureDirectory = path.join(root, app, "test");

  // Only main changes. The directory has a safe declaration and no index.
  const lib = path.join(root, app, "src/lib");
  const declaration = path.join(root, app, "src/api.d.ts");
  const production = path.join(root, app, "src/public.ts");
  const support = `${app}/test/index.ts`;
  await mkdir(lib);
  try {
    await mkdir(fixtureDirectory);
    await writeFile(path.join(root, caller), 'import "./lib";\n');
    await writeFile(declaration, "export type Result = string;\n");
    await writeFile(production, 'console.log("production");\n');
    await writeFile(path.join(root, support), 'console.log("test");\n');

    const selectEntry = async (main: string, marker: string) => {
      const manifest = { types: "../api.d.ts", main };
      await writeFile(path.join(lib, "package.json"), `${JSON.stringify(manifest)}\n`);
      const executed = await run("bun", [caller], { cwd: root, env });
      expect(executed.exitCode, output(executed)).toBe(0);
      expect(executed.stdout.trim()).toBe(marker);
    };
    const checkProduction = async () => {
      await selectEntry("../public.ts", "production");
      const checked = await fullCheck();
      expect(checked.exitCode, output(checked)).toBe(0);
    };

    await checkProduction();
    await selectEntry("../../test/index.ts", "test");
    const diagnostics = await expectPlacementFailures(input, env, [
      {
        code: "authority-source-reference",
        path: caller,
        message: expect.stringContaining(`./lib resolves to ${support}`),
      },
    ]);
    expect(diagnostics).toContain("Reference a source file in a selected production project");
    await checkProduction();
  } finally {
    await rm(path.join(root, caller), { force: true });
    await rm(declaration, { force: true });
    await rm(production, { force: true });
    await rm(lib, { recursive: true });
    await rm(fixtureDirectory, { recursive: true, force: true });
  }
}

async function checkConsumerGates(
  input: InstalledExampleInput,
  nx: RunNx,
  env: NodeJS.ProcessEnv,
  workspace: (command: "ci" | "check") => Promise<Readonly<CommandResult>>
) {
  const { root, run } = input;

  // None of these sources adds a graph node or changes the reviewed owners.
  const extra = "resources/words/providers/backup";
  const directory = path.join(root, extra);
  const retired = "apps/retired/worker.ts";
  const orphan = path.join(root, retired);
  const detached = ["renamed/worker.ts", "src/worker.ts"];
  await mkdir(directory);
  await mkdir(path.dirname(orphan));
  for (const file of detached) await mkdir(path.dirname(path.join(root, file)));
  try {
    await writeFile(path.join(directory, "index.ts"), "export {};\n");
    await writeFile(orphan, "export {};\n");
    for (const file of detached) await writeFile(path.join(root, file), "export {};\n");
    // The installed hook runs the ordinary check on this same warm workspace.
    expect(await readFile(path.join(root, ".husky/pre-push"), "utf8")).toMatch(/^bun run check$/mu);
    const hook = await expectPlacementFailures(
      input,
      env,
      [
        {
          code: "authority-project-placement",
          path: retired,
          message: expect.stringContaining("apps/*"),
        },
        {
          code: "authority-unowned-source",
          path: detached[0],
          message: expect.stringContaining("sourceRole"),
        },
        {
          code: "authority-project-placement",
          path: extra,
          message: expect.stringContaining("provider blueprint from the SDK"),
        },
        {
          code: "authority-unowned-source",
          path: detached[1],
          message: expect.stringContaining("Root src/"),
        },
      ],
      "pre-push"
    );
    expect(hook).toContain(`${extra}/habitat.toml`);
  } finally {
    for (const file of detached) await rm(path.dirname(path.join(root, file)), { recursive: true });
    await rm(path.dirname(orphan), { recursive: true });
    await rm(directory, { recursive: true });
  }
  const appManifest = path.join(root, app, "package.json");
  const beforeApp = await readFile(appManifest, "utf8");
  const appConfig = path.join(root, app, "tsconfig.json");
  const beforeConfig = await readFile(appConfig, "utf8");
  const appBuild = path.join(root, app, "tsconfig.build.json");
  const beforeBuild = await readFile(appBuild, "utf8");
  const caller = `${app}/src/uses-fixture.ts`;
  const fixture = `${app}/test/example.mjs`;
  const fixtureDirectory = path.join(root, app, "test");
  await mkdir(fixtureDirectory);
  try {
    // The public build entry and internal imports expose the same private module.
    await writeFile(path.join(root, fixture), "export {};\n");
    const build = JSON.parse(beforeBuild);
    build.compilerOptions.allowJs = true;
    build.files = ["test/example.mjs"];
    await writeFile(appBuild, JSON.stringify(build));
    const pkg = JSON.parse(beforeApp);
    await writeFile(
      appManifest,
      JSON.stringify({
        ...pkg,
        exports: {
          ...pkg.exports,
          "./example": { browser: "./dist/test/example.mjs", default: "./dist/cli.js" },
        },
        imports: {
          ...pkg.imports,
          "#example": { types: "./src/index.ts", default: "./test/example.mjs" },
        },
      })
    );
    const config = JSON.parse(beforeConfig);
    config.compilerOptions.paths = {
      ...config.compilerOptions.paths,
      "@fixture/example": ["./test/example.mjs"],
    };
    await writeFile(appConfig, JSON.stringify(config));
    await writeFile(
      path.join(root, caller),
      'import "#example";\nimport "../test/example.mjs";\nimport "../test/example.mjs?worker";\nimport "@fixture/example";\n'
    );
    await expectPlacementFailures(input, env, [
      {
        code: "authority-package-entry",
        path: `${app}/package.json`,
        message: expect.stringContaining(fixture),
      },
      {
        code: "authority-source-reference",
        path: caller,
        message: expect.stringContaining(`#example resolves to ${fixture}`),
      },
      {
        code: "authority-source-reference",
        path: caller,
        message: expect.stringContaining(`../test/example.mjs resolves to ${fixture}`),
      },
      {
        code: "authority-source-reference",
        path: caller,
        message: expect.stringContaining(`../test/example.mjs?worker resolves to ${fixture}`),
      },
      {
        code: "authority-source-reference",
        path: caller,
        message: expect.stringContaining(`@fixture/example resolves to ${fixture}`),
      },
    ]);
  } finally {
    await rm(path.join(root, caller), { force: true });
    await rm(fixtureDirectory, { recursive: true });
    await writeFile(appManifest, beforeApp);
    await writeFile(appConfig, beforeConfig);
    await writeFile(appBuild, beforeBuild);
  }
  // Other owners still schedule habitat:lint. Only the verifier loses its edge.
  const tooling = path.join(root, "scripts/habitat/project.json");
  const original = await readFile(tooling, "utf8");
  try {
    const config = JSON.parse(original);
    config.targets.check.dependsOn = ["check:boundaries"];
    await writeFile(tooling, JSON.stringify(config));
    const disconnected = await workspace("check");
    expect(disconnected.exitCode, output(disconnected)).not.toBe(0);
    expect(output(disconnected)).toContain("Restore habitat:lint. Add");
    expect(output(disconnected)).toContain("to dependsOn for habitat:check.");
  } finally {
    await writeFile(tooling, original);
  }
  try {
    const config = JSON.parse(original);
    config.targets.check.executor = "nx:noop";
    await writeFile(tooling, JSON.stringify(config));
    const lost = await workspace("check");
    expect(lost.exitCode, output(lost)).not.toBe(0);
    expect(output(lost)).toContain("Habitat did not receive workspace verification.");
  } finally {
    await writeFile(tooling, original);
  }

  // The visible dictionary entry keeps both boundary tasks in the warm graph.
  const hidden = path.join(root, hiddenTest);
  await mkdir(path.dirname(hidden), { recursive: true });
  try {
    await writeFile(hidden, "export {};\n");
    const omitted = await workspace("check");
    expect(omitted.exitCode, output(omitted)).toBe(1);
    expect(output(omitted)).toContain(`provider-words-dictionary (${hiddenTest})`);
    expect(output(omitted)).toContain(".nxignore");
  } finally {
    await rm(path.join(root, words, "providers/dictionary/test"), { recursive: true });
  }

  // A test outside src must invalidate a warm check even when tsc accepts it.
  const tests = path.join(root, topic, "test");
  const probe = path.join(tests, "discard.test.ts");
  const dropped = [
    'import type { TelemetryResource } from "@habitat-ai/sdk/telemetry";',
    "export function read(telemetry: TelemetryResource) {",
    "  telemetry.readDiagnostics();",
    "}",
    "",
  ].join("\n");
  await mkdir(tests);
  try {
    await writeFile(probe, dropped);
    const broken = await nx(["nx", "run", "@example/greeting-topic:check", "--outputStyle=static"]);
    expect(broken.exitCode, output(broken)).not.toBe(0);
    expect(output(broken)).toMatch(/discard\.test\.ts[^\n]*TS377001/u);
    await writeFile(probe, dropped.replace("  telemetry.", "  return telemetry."));
    // Warm CI includes the repaired topic check and requires the restored verifier.
    const repaired = await workspace("ci");
    expect(repaired.exitCode, output(repaired)).toBe(0);
    expect(repaired.stdout).toContain("existing outputs match the cache");
    expect(repaired.stdout).toContain("Habitat verified the check graph for 5 reviewed owners.");
  } finally {
    await rm(tests, { recursive: true });
  }

  const providerPath = path.join(root, words, "providers/dictionary/index.ts");
  const provider = await readFile(providerPath, "utf8");
  try {
    // The preceding CI run primed the resource. Only its nested provider changes.
    await writeFile(providerPath, provider.replace("@example/words/contract", "../../contract.js"));
    const parent = await nx([
      "nx",
      "run",
      "@example/words:check:boundaries",
      "--outputStyle=static",
    ]);
    expect(parent.exitCode, output(parent)).toBe(1);
    expect(output(parent)).toContain("@nx/enforce-module-boundaries");

    await writeFile(providerPath, provider + "\nexport const broken: string = 1;\n");
    const stale = await nx(["nx", "run", "@example/words:typecheck", "--outputStyle=static"]);
    expect(stale.exitCode, output(stale)).not.toBe(0);
    expect(output(stale)).toContain("TS2322");
  } finally {
    await writeFile(providerPath, provider);
  }

  const handler = path.join(root, service, "src/service/modules/greeting/router/greet.ts");
  const valid = await readFile(handler, "utf8");
  try {
    await writeFile(
      handler,
      valid.replace("context.greeting.say()", "context.deps.greeting.say()")
    );
    const policy = await nx([
      "nx",
      "run",
      "@example/greeting-service:check:policy",
      "--outputStyle=static",
    ]);
    expect(policy.exitCode, output(policy)).not.toBe(0);
    expect(output(policy)).toMatch(/"ruleId": "service_v12_context_funnel"[^}]*"status": "fail"/u);
  } finally {
    await writeFile(handler, valid);
  }
}

async function checkRuntime(
  root: string,
  hello: (language?: string) => Promise<Readonly<CommandResult>>
) {
  for (const [language, greeting] of [
    [undefined, "Hello"],
    ["en", "Hello"],
    ["ro", "Bună"],
  ] as const) {
    const result = await hello(language);
    expect(result, output(result)).toMatchObject({
      exitCode: 0,
      stdout: `${greeting}\n`,
      stderr: "",
    });
  }

  const dictionary = path.join(root, words, "dist/providers/dictionary/index.js");
  const profile = path.join(root, app, "dist/runtime/profiles/local.js");
  const [dictionarySource, profileSource] = await Promise.all([
    readFile(dictionary, "utf8"),
    readFile(profile, "utf8"),
  ]);
  const acquisition = /acquire:\s*providerFx\.succeed\(\{\s*say:\s*\(\)\s*=>\s*value\s*\}\),/u;
  const release = /release:\s*\(\)\s*=>\s*providerFx\.succeed\(undefined\),/u;
  const selection = /providers:\s*\[providerSelection\(\{\s*provider\s*\}\)\],/u;
  expect(dictionarySource).toMatch(acquisition);
  expect(dictionarySource).toMatch(release);
  expect(profileSource).toMatch(selection);

  // The same probe proves the selected provider is acquired and supplies the output.
  const acquired = "acceptance: acquired dictionary\n";
  const called = "acceptance: called dictionary\n";
  const released = "acceptance: released dictionary\n";
  const substitute = "Acceptance dictionary greeting\n";
  try {
    await writeFile(
      dictionary,
      dictionarySource
        .replace(
          acquisition,
          `acquire: providerFx.tryPromise({
          try: () => {
            process.stderr.write(${JSON.stringify(acquired)});
            return { say: () => {
              process.stderr.write(${JSON.stringify(called)});
              return ${JSON.stringify(substitute.trimEnd())};
            } };
          },
          catch: (cause) => cause,
        }),`
        )
        .replace(
          release,
          `release: () => {
        process.stderr.write(${JSON.stringify(released)});
        return providerFx.succeed(undefined);
      },`
        )
    );
    const substituted = await hello("en");
    expect(substituted, output(substituted)).toMatchObject({
      exitCode: 0,
      stdout: substitute,
      stderr: acquired + called + released,
    });

    const invalid = await hello("fr");
    expect(invalid.exitCode, output(invalid)).not.toBe(0);
    expect(invalid.stdout).toBe("");
    expect(invalid.stderr).toContain("Invalid GREETING_LANGUAGE");
    expect(invalid.stderr).not.toContain("acceptance:");

    await writeFile(profile, profileSource.replace(selection, "providers: [],"));
    const unbound = await hello("en");
    expect(unbound.exitCode, output(unbound)).not.toBe(0);
    expect(unbound.stdout).toBe("");
    expect(unbound.stderr).toContain("A required resource has no provider.");
    expect(unbound.stderr).not.toContain("acceptance:");
  } finally {
    await Promise.all([writeFile(dictionary, dictionarySource), writeFile(profile, profileSource)]);
  }
}

// Even a strict reader can resolve an undeclared package from a workspace ancestor.
// Scan declaration imports, including inline import("…") types, without a second program.
async function checkPluginImports(root: string, producer: string, files: readonly string[]) {
  const directory = path.join(root, producer);
  const manifest = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
  const dependencies = Object.keys(manifest.dependencies);
  const leaks: string[] = [];
  for (const file of files) {
    const text = await readFile(path.join(directory, "dist", file), "utf8");
    const { importedFiles } = ts.preProcessFile(text);
    const imports = new Set(importedFiles.map(({ fileName }) => fileName));
    for (const specifier of imports) {
      const parts = specifier.replaceAll("\\", "/").split("/");
      const name = parts.slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
      const local = specifier.startsWith("./") || specifier.startsWith("../");
      const physical =
        parts.some((part) => ["node_modules", ".bun"].includes(part)) ||
        (local && path.posix.join(path.posix.dirname(file), specifier).startsWith("../"));
      const privateService =
        name === "@example/greeting-service" && specifier !== "@example/greeting-service/client";
      if (physical || privateService || (!local && !dependencies.includes(name))) {
        leaks.push(`${file}: ${specifier}`);
      }
    }
  }
  expect(leaks, `${producer} declarations must use public, declared dependencies`).toEqual([]);
}

async function checkDeclarationConsumer({
  root,
  run,
  version,
  assertCandidateLockfile,
}: InstalledExampleInput) {
  const caller = "apps/greeting-reader";
  await mkdir(path.join(root, caller), { recursive: true });
  // Require real workspace resolution in the app for each newly covered path.
  const pluginDependencies: Record<string, string> = {};
  for (const lane of [
    "web/app",
    "server/internal",
    "server/mcp",
    "async/consumers",
    "agent/tools",
    "desktop/background",
  ]) {
    const directory = path.join(root, "plugins", lane, "reader");
    const name = `@example/reader-${lane.replace("/", "-")}`;
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, "package.json"),
      JSON.stringify({
        name,
        private: true,
        type: "module",
        exports: "./index.ts",
      })
    );
    await writeFile(path.join(directory, "index.ts"), `export const id = "${lane}";\n`);
    pluginDependencies[name] = "workspace:*";
  }

  // The app must read the service map from the plugin's own declaration.
  const local = "plugins/server/local/reader";
  const servicePackage = JSON.parse(
    await readFile(path.join(root, service, "package.json"), "utf8")
  );
  await mkdir(path.join(root, local), { recursive: true });
  await writeFile(
    path.join(root, local, "package.json"),
    JSON.stringify({
      name: "@example/reader-server-local",
      private: true,
      type: "module",
      exports: { ".": { types: "./dist/index.d.ts", default: "./dist/index.js" } },
      dependencies: {
        "@example/greeting-service": "workspace:*",
        "@habitat-ai/sdk": version,
        effect: servicePackage.dependencies.effect,
      },
    })
  );
  await writeFile(
    path.join(root, local, "index.ts"),
    `
import { greetingService } from "@example/greeting-service/client";
import { defineServerLocalPlugin, useService } from "@habitat-ai/sdk/plugins/server/local";
import type { ServiceUse } from "@habitat-ai/sdk/service";
import { Effect, Queue } from "effect";

const services: { readonly greetings: ServiceUse<typeof greetingService> } = {
  greetings: useService(greetingService),
};
export const localGreeting = defineServerLocalPlugin({
  capability: "greeting",
  services,
  subscribe: () => Effect.acquireRelease(Queue.sliding<void>(1), Queue.shutdown),
  run: ({ clients }) => clients.greetings.withInvocation({}).greeting.greet({}),
});
`
  );
  const manifest = {
    name: "@example/greeting-reader",
    private: true,
    type: "module",
    dependencies: {
      "@example/greeting-topic": "workspace:*",
      "@example/reader-server-local": "workspace:*",
      "@example/greeting-service": "workspace:*",
      "@example/words": "workspace:*",
      "@habitat-ai/sdk": version,
      ...pluginDependencies,
    },
  };
  await writeFile(path.join(root, caller, "package.json"), JSON.stringify(manifest));
  const source = `${caller}/index.ts`;
  await writeFile(
    path.join(root, source),
    `
import { createClient } from "@example/greeting-service/client";
import { greeting } from "@example/greeting-topic";
import { localGreeting } from "@example/reader-server-local";
import type { Words } from "@example/words/contract";
import type { HabitatEffect } from "@habitat-ai/sdk/effect";
import type { ServiceClients } from "@habitat-ai/sdk/service";

declare const clients: ServiceClients<typeof greeting.services>;
declare const localClients: ServiceClients<typeof localGreeting.services>;

const { id } = await import("@example/reader-server-mcp");
if (id !== "server/mcp") throw new Error("Missing MCP package");

const words: Words = { say: () => "From the caller" };
const client = createClient({ deps: { greeting: words }, scope: {}, config: {} });
const result = await client.greeting.greet({});
const message: string = result.message;
// @ts-expect-error The result cannot degrade to any.
const wrong: number = result.message;
if (false) {
  const reply = clients.greetings.withInvocation({}).greeting.greet({});
  const valid: HabitatEffect<{ message: string }, unknown, unknown> = reply;
  // @ts-expect-error The topic must preserve the service result through its public index.
  const invalid: HabitatEffect<{ message: number }, unknown, unknown> = reply;
  const api = localClients.greetings.withInvocation({}).greeting;
  const localReply: HabitatEffect<{ message: string }, unknown, unknown> = api.greet({});
  const signaled = api.greet({}, { signal: new AbortController().signal });
  // @ts-expect-error The exported plugin preserves the message type.
  const wrongReply: HabitatEffect<{ message: number }, unknown, unknown> = signaled;
  // @ts-expect-error Call options must be an object.
  api.greet({}, 42);
  // @ts-expect-error A signal must be an AbortSignal.
  api.greet({}, { signal: 42 });
  // @ts-expect-error Greeting requires an object input.
  api.greet(42);
  // @ts-expect-error Only the declared method is available.
  api.unknown({});
  // @ts-expect-error The reader must not get an ambient oRPC client from the workspace.
  await import("@orpc/client");
  // @ts-expect-error The service contract is private.
  await import("@example/greeting-service/contract");
  // @ts-expect-error The dictionary is required.
  createClient({ deps: {}, scope: {}, config: {} });
  // @ts-expect-error Only the client is public.
  await import("@example/greeting-service/service/router");
}
if (localGreeting.id !== "server.local.greeting") throw new Error("Missing local plugin");
const topicId: "cli.topic.greeting" = greeting.id;
if (topicId !== "cli.topic.greeting" || greeting.commands.length !== 1) throw new Error("Missing greeting topic");
console.log(message);
`
  );
  const install = await run("bun", ["install"], { cwd: root });
  expect(install.exitCode, install.stderr || install.stdout).toBe(0);
  await assertCandidateLockfile(root);
  const compiler = [
    "--no-install",
    "tsc",
    "--strict",
    "--moduleResolution",
    "bundler",
    "--module",
    "esnext",
    "--target",
    "es2022",
    "--lib",
    "es2022",
    "--types",
    "node",
  ];
  const tsc = (...args: string[]) =>
    run("bunx", [...compiler, ...args], { cwd: root, timeoutMs: 60_000 });
  const built = await tsc(
    "--declaration",
    "--skipLibCheck",
    "--outDir",
    `${local}/dist`,
    `${local}/index.ts`
  );
  expect(built.exitCode, output(built)).toBe(0);
  const command = "commands/world/greetings/hello.d.ts";
  await checkPluginImports(root, topic, ["services.d.ts", "index.d.ts", command]);
  await checkPluginImports(root, local, ["index.d.ts"]);
  // The topic index can inline the command type. Check the moved declaration in the same program.
  const checked = await tsc(
    "--noEmit",
    "--skipLibCheck",
    "false",
    "--listFiles",
    source,
    `${topic}/dist/${command}`
  );
  expect(checked.exitCode, checked.stderr || checked.stdout).toBe(0);
  const files = checked.stdout.replaceAll("\\", "/").split(/\r?\n/u);
  for (const entry of [`${topic}/dist/${command}`, `${local}/dist/index.d.ts`]) {
    expect(
      files.some((file) => file === entry || file.endsWith(`/${entry}`)),
      entry
    ).toBe(true);
  }
  for (const producer of [service, topic, local, words]) {
    const declarations = files.filter((file) => file.includes(`/${producer}/`));
    expect(declarations.length, producer).toBeGreaterThan(0);
    for (const file of declarations) expect(file).toMatch(/\/dist\/.+\.d\.ts$/u);
  }
  const called = await run("bun", [source], { cwd: root });
  expect(called, called.stderr).toMatchObject({ exitCode: 0, stdout: "From the caller\n" });
}

async function snapshot(root: string): Promise<Record<string, string>> {
  const entries: Record<string, string> = {};
  async function visit(directory: string) {
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      if ([".git", ".nx", "node_modules"].includes(entry.name)) continue;
      const relative = path.posix.join(directory, entry.name);
      const absolute = path.join(root, relative);
      if (entry.isDirectory()) {
        entries[relative] = "directory";
        await visit(relative);
      } else if (entry.isSymbolicLink()) {
        entries[relative] = `symlink:${await readlink(absolute)}`;
      } else {
        entries[relative] = createHash("sha256")
          .update(await readFile(absolute))
          .digest("hex");
      }
    }
  }
  await visit("");
  return entries;
}
