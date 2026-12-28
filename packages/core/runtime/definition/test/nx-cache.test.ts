import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

type CommandResult = Readonly<{
  exitCode: number;
  stderr: string;
  stdout: string;
}>;

const FIXTURE_PREFIX = "runtime-definition-nx-cache-";
const workspaceRoot = fileURLToPath(new URL("../../../../..", import.meta.url));
const definitionPath = "packages/core/runtime/definition";
const schemaPath = "packages/core/runtime/schema";
const nx = path.join(workspaceRoot, "node_modules/nx/dist/bin/nx.js");
const temporaryParent = await realpath(tmpdir());

test("restores both builds and preserves schema outputs when definition rebuilds", async () => {
  const fixtureRoot = await createFixture();
  const ownerRoot = path.join(fixtureRoot, definitionPath);
  const configPath = path.join(ownerRoot, "tsdown.config.ts");
  const bunfigPath = path.join(fixtureRoot, "bunfig.toml");
  const packagePath = path.join(fixtureRoot, "package.json");
  const outputPath = path.join(ownerRoot, "dist/index.js");
  const schemaDist = path.join(fixtureRoot, schemaPath, "dist");

  try {
    const originalConfig = await readFile(configPath, "utf8");
    const originalBunfig = await readFile(bunfigPath, "utf8");
    const originalPackage = await readFile(packagePath, "utf8");
    const first = await runBuild(fixtureRoot);
    expect(first, first.stderr || first.stdout).toMatchObject({ exitCode: 0 });
    expect(cacheHit(first)).toBe(false);
    expect(cacheHit(first, "runtime-schema")).toBe(false);
    const expectedOutput = await readFile(outputPath);
    const coldSchema = await outputHashes(schemaDist);
    expect(coldSchema["index.d.ts"]).toBeDefined();

    await rm(schemaDist, { recursive: true, force: false });
    await rm(path.dirname(outputPath), { recursive: true, force: false });
    const restored = await runBuild(fixtureRoot);
    expect(restored, restored.stderr || restored.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(cacheHit(restored), `${restored.stdout}\n${restored.stderr}`).toBe(true);
    expect(cacheHit(restored, "runtime-schema")).toBe(true);
    expect(await readFile(outputPath)).toEqual(expectedOutput);
    const restoredSchema = await outputHashes(schemaDist);
    expect(restoredSchema).toEqual(coldSchema);

    await writeFile(configPath, `${originalConfig}\n// Relevant Nx cache input.\n`);
    await rm(path.dirname(outputPath), { recursive: true, force: false });
    const invalidated = await runBuild(fixtureRoot);
    expect(invalidated, invalidated.stderr || invalidated.stdout).toMatchObject({ exitCode: 0 });
    expect(cacheHit(invalidated, "runtime-schema")).toBe(true);
    expect(cacheHit(invalidated)).toBe(false);
    expect(await readFile(outputPath)).toEqual(expectedOutput);
    expect(await outputHashes(schemaDist)).toEqual(restoredSchema);

    // Without the root module type, tsdown emits the ESM bundle as index.mjs.
    const { type, ...withoutType } = JSON.parse(originalPackage);
    expect(type).toBe("module");
    await writeFile(packagePath, JSON.stringify(withoutType));
    await rm(path.dirname(outputPath), { recursive: true, force: false });
    const packageInvalidated = await runBuild(fixtureRoot);
    expect(
      packageInvalidated,
      packageInvalidated.stderr || packageInvalidated.stdout
    ).toMatchObject({
      exitCode: 0,
    });
    expect(cacheHit(packageInvalidated)).toBe(false);
    expect(await readFile(path.join(ownerRoot, "dist/index.mjs"))).toEqual(expectedOutput);
    await writeFile(packagePath, originalPackage);

    await writeFile(bunfigPath, `${originalBunfig}\n# Nx cache input probe.\n`);
    await rm(path.dirname(outputPath), { recursive: true, force: false });
    const bunfigInvalidated = await runBuild(fixtureRoot);
    expect(bunfigInvalidated, bunfigInvalidated.stderr || bunfigInvalidated.stdout).toMatchObject({
      exitCode: 0,
    });
    expect(cacheHit(bunfigInvalidated)).toBe(false);
    expect(await readFile(outputPath)).toEqual(expectedOutput);

    const schemaEntry = path.join(fixtureRoot, schemaPath, "src/index.ts");
    await writeFile(
      schemaEntry,
      `${await readFile(schemaEntry, "utf8")}\nexport const cacheProbe = 1;\n`
    );
    const changed = await runBuild(fixtureRoot);
    expect(changed, changed.stderr || changed.stdout).toMatchObject({ exitCode: 0 });
    expect(cacheHit(changed, "runtime-schema")).toBe(false);
    expect(cacheHit(changed)).toBe(false);
    expect(await readFile(path.join(schemaDist, "index.js"), "utf8")).toContain("cacheProbe");
  } finally {
    await removeFixture(fixtureRoot);
  }
}, 120_000);

async function outputHashes(root: string) {
  const hashes: Record<string, string> = {};
  for (const relative of (await readdir(root, { recursive: true })).sort()) {
    const file = path.join(root, relative);
    if ((await lstat(file)).isFile()) {
      hashes[relative] = createHash("sha256")
        .update(await readFile(file))
        .digest("hex");
    }
  }
  return hashes;
}

async function createFixture(): Promise<string> {
  const fixtureRoot = await realpath(await mkdtemp(path.join(temporaryParent, FIXTURE_PREFIX)));

  try {
    for (const relativePath of [definitionPath, schemaPath]) {
      const source = path.join(workspaceRoot, relativePath);
      const destination = path.join(fixtureRoot, relativePath);
      await mkdir(path.dirname(destination), { recursive: true });
      await cp(source, destination, {
        recursive: true,
        filter: (entry) => {
          const relative = path.relative(source, entry);
          return relative === "" || !relative.split(path.sep).includes("dist");
        },
      });
    }

    for (const file of [
      ".gitignore",
      "bun.lock",
      "bunfig.toml",
      "package.json",
      "tsconfig.base.json",
    ]) {
      await copyFile(path.join(workspaceRoot, file), path.join(fixtureRoot, file));
    }

    await writeNxConfig(fixtureRoot);
    for (const dependency of [
      "@orpc/contract",
      "@orpc/server",
      "@standard-schema/spec",
      "@types/node",
      "bun-types",
      "nx",
      "tsdown",
      "inngest",
      "typebox",
      "typescript",
    ]) {
      await linkDependency(fixtureRoot, dependency);
    }
    await symlink(
      path.join(workspaceRoot, "node_modules/.bin"),
      path.join(fixtureRoot, "node_modules/.bin"),
      process.platform === "win32" ? "junction" : "dir"
    );

    return fixtureRoot;
  } catch (error) {
    await removeFixture(fixtureRoot);
    throw error;
  }
}

async function writeNxConfig(fixtureRoot: string): Promise<void> {
  const source = JSON.parse(await readFile(path.join(workspaceRoot, "nx.json"), "utf8")) as {
    namedInputs?: Readonly<Record<string, unknown>>;
    targetDefaults?: Readonly<Record<string, unknown>>;
  };
  const required = (value: unknown, name: string) => {
    if (value === undefined) throw new Error(`Repository nx.json is missing ${name}.`);
    return value;
  };
  const config = {
    $schema: "./node_modules/nx/schemas/nx-schema.json",
    neverConnectToCloud: true,
    namedInputs: {
      default: required(source.namedInputs?.default, "namedInputs.default"),
      production: required(source.namedInputs?.production, "namedInputs.production"),
      compileToolchain: required(
        source.namedInputs?.compileToolchain,
        "namedInputs.compileToolchain"
      ),
      bunToolchain: required(source.namedInputs?.bunToolchain, "namedInputs.bunToolchain"),
      typescriptRuntime: required(
        source.namedInputs?.typescriptRuntime,
        "namedInputs.typescriptRuntime"
      ),
    },
    plugins: [],
    targetDefaults: {
      build: required(source.targetDefaults?.build, "targetDefaults.build"),
    },
  };
  await writeFile(path.join(fixtureRoot, "nx.json"), `${JSON.stringify(config, null, 2)}\n`);
}

async function linkDependency(fixtureRoot: string, dependency: string): Promise<void> {
  const destination = path.join(fixtureRoot, "node_modules", dependency);
  await mkdir(path.dirname(destination), { recursive: true });
  await symlink(
    path.join(workspaceRoot, "node_modules", dependency),
    destination,
    process.platform === "win32" ? "junction" : "dir"
  );
}

async function runBuild(fixtureRoot: string): Promise<CommandResult> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    INIT_CWD: fixtureRoot,
    NO_COLOR: "1",
    NX_CACHE_DIRECTORY: path.join(fixtureRoot, ".nx/cache"),
    NX_COMPILE_CACHE: "false",
    NX_DAEMON: "false",
    NX_ISOLATE_PLUGINS: "false",
    NX_NATIVE_FILE_CACHE_DIRECTORY: path.join(fixtureRoot, ".nx/native-file-cache"),
    NX_SKIP_REMOTE_CACHE: "true",
    NX_TASKS_RUNNER_DYNAMIC_OUTPUT: "false",
    NX_WORKSPACE_DATA_DIRECTORY: path.join(fixtureRoot, ".nx/workspace-data"),
    PWD: fixtureRoot,
  };
  for (const name of [
    "FORCE_COLOR",
    "NX_DISABLE_NX_CACHE",
    "NX_DRY_RUN",
    "NX_PROJECT_GRAPH_CACHE_DIRECTORY",
    "NX_SKIP_NX_CACHE",
    "NX_WORKSPACE_ROOT_PATH",
  ]) {
    delete env[name];
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [nx, "run", "runtime-definition:build", "--outputStyle=static"],
      { cwd: fixtureRoot, env }
    );
    const stdout: string[] = [];
    const stderr: string[] = [];
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => stdout.push(chunk));
    child.stderr.on("data", (chunk: string) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      resolve({
        exitCode: code ?? 1,
        stderr: stderr.join(""),
        stdout: stdout.join(""),
      })
    );
  });
}

function cacheHit(
  result: CommandResult,
  project: "runtime-schema" | "runtime-definition" = "runtime-definition"
): boolean {
  return new RegExp(`nx run ${project}:build\\s+\\[local cache\\]`, "iu").test(
    `${result.stdout}\n${result.stderr}`
  );
}

async function removeFixture(root: string): Promise<void> {
  const stats = await lstat(root);
  const canonical = await realpath(root);
  const name = path.basename(canonical);
  const suffix = name.slice(FIXTURE_PREFIX.length);
  if (
    !stats.isDirectory() ||
    stats.isSymbolicLink() ||
    canonical !== root ||
    path.dirname(canonical) !== temporaryParent ||
    !name.startsWith(FIXTURE_PREFIX) ||
    suffix.length !== 6 ||
    !/^[A-Za-z0-9]+$/u.test(suffix)
  ) {
    throw new Error(`Refusing to remove unexpected runtime-definition Nx fixture: ${root}`);
  }
  await rm(canonical, { recursive: true, force: false });
}
