import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const workspaceRoot = resolve(import.meta.dirname, "../../../../..");
const workspaceRequire = createRequire(join(workspaceRoot, "package.json"));
const execute = promisify(execFile);
const nativePackages = [
  "@orpc/client",
  "@orpc/contract",
  "@orpc/effect",
  "@orpc/openapi",
  "@orpc/server",
  "effect",
  "elysia",
  "inngest",
  "typebox",
] as const;

/** Build ordinary installed-package children outside the repository's Nx project graph. */
export async function prepareProcessIsolation(): Promise<{
  root: string;
  serverEntry: string;
  asyncEntry: string;
  cleanup: () => Promise<void>;
}> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "habitat-process-isolation-")));
  const appRoot = join(root, "app");
  const cleanup = () => rm(root, { recursive: true, force: true });
  try {
    await cp(join(import.meta.dirname, "process-isolation"), appRoot, { recursive: true });
    await mkdir(join(root, "artifacts"));
    await mkdir(join(root, "build"));
    await mkdir(join(root, ".habitat"));
    await run(
      [
        "bun",
        "pm",
        "pack",
        "--ignore-scripts",
        "--quiet",
        "--filename",
        join(root, "artifacts/sdk.tgz"),
      ],
      join(workspaceRoot, "packages/core/sdk")
    );

    const versions: Record<string, string> = {};
    for (const name of [...nativePackages, "typescript", "@types/node"]) {
      const manifest = JSON.parse(
        await readFile(workspaceRequire.resolve(`${name}/package.json`), "utf8")
      ) as { version: string };
      versions[name] = manifest.version;
    }
    const workspace = JSON.parse(await readFile(join(workspaceRoot, "package.json"), "utf8")) as {
      packageManager: string;
    };
    const apps = [
      { id: "process-isolation", path: "app" },
      { id: "calendar", path: "restricted/app" },
    ];
    const local = {
      name: "habitat-process-isolation-proof",
      private: true,
      type: "module",
      packageManager: workspace.packageManager,
      dependencies: {
        "@habitat-ai/sdk": "file:./artifacts/sdk.tgz",
        "@orpc/contract": versions["@orpc/contract"],
        "@orpc/server": versions["@orpc/server"],
        effect: versions.effect,
        ...(await stageRestrictedExample(root)),
      },
      devDependencies: {
        typescript: versions.typescript,
        "@types/node": versions["@types/node"],
      },
    };
    const files: Record<string, string> = {
      "package.json": JSON.stringify(local),
      ".gitignore": "node_modules/\nbuild/\nartifacts/\n.habitat/cache/\n",
      ".habitat/index.json": JSON.stringify({
        schemaVersion: 2,
        ownerRoots: Object.fromEntries(apps.map(({ id, path }) => [id + "-app", path])),
      }),
    };
    for (const { id, path } of apps) {
      const name = id + "-app";
      files[join(path, "package.json")] = JSON.stringify({ name, private: true, type: "module" });
      files[join(path, "project.json")] = JSON.stringify({
        name,
        projectType: "application",
        sourceRoot: path + "/src",
      });
      files[join(path, "habitat.toml")] = [
        "schemaVersion = 1",
        `id = "${id}"`,
        `ownerProject = "${name}"`,
        'blueprint = "app"',
        "blueprintVersion = 2",
        "[roots]",
        `project = "${path}"`,
        "[selections]",
        "",
      ].join("\n");
      files[join(path, "tsconfig.json")] = JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "Bundler",
          lib: ["ESNext", "DOM"],
          types: ["node"],
          strict: true,
          skipLibCheck: false,
          noEmit: true,
        },
        include: ["**/*.ts"],
      });
    }
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(root, name), `${content}\n`);
    }
    await run(["bun", "install", "--ignore-scripts"], root);

    // Qualify the local app before adding any peers for the native children below.
    const localRequire = createRequire(join(root, "restricted/app/package.json"));
    const localSdk = createRequire(localRequire.resolve("@habitat-ai/sdk/package.json"));
    for (const resolveFrom of [localRequire, localSdk]) {
      assert.throws(() => resolveFrom.resolve("inngest"), { code: "MODULE_NOT_FOUND" });
    }
    await run(
      [
        "bun",
        "node_modules/typescript/bin/tsc",
        "-p",
        "restricted/app/tsconfig.json",
        "--exactOptionalPropertyTypes",
        "--noUncheckedIndexedAccess",
      ],
      root
    );
    await run(["bun", "--no-env-file", "--no-install", "restricted/verify.ts"], root);

    await writeFile(
      join(root, "package.json"),
      JSON.stringify({
        ...local,
        dependencies: {
          ...local.dependencies,
          ...Object.fromEntries(nativePackages.map((name) => [name, versions[name]])),
        },
      })
    );
    await run(["bun", "install", "--ignore-scripts"], root);
    const appRequire = createRequire(join(appRoot, "package.json"));
    const sdkManifest = await realpath(appRequire.resolve("@habitat-ai/sdk/package.json"));
    assert(
      !relative(root, sdkManifest).startsWith(".."),
      "SDK must be an isolated package artifact"
    );
    const sdkRequire = createRequire(sdkManifest);
    for (const name of nativePackages) {
      const appPath = await realpath(appRequire.resolve(`${name}/package.json`));
      assert.equal(await realpath(sdkRequire.resolve(`${name}/package.json`)), appPath, name);
      assert.equal(JSON.parse(await readFile(appPath, "utf8")).version, versions[name], name);
    }

    // The pinned native CLI evaluates this exact packed packet, not a copied source evaluator.
    await cp(
      join(dirname(sdkManifest), "dist/blueprints/app/versions/2"),
      join(root, ".habitat/blueprints/app"),
      { recursive: true }
    );
    await run(["git", "init", "--quiet"], root);
    for (const { id } of apps) {
      const report = JSON.parse(
        await run(
          [join(workspaceRoot, "node_modules/.bin/habitat"), "check", "--instance", id],
          root
        )
      ) as {
        _tag: string;
        ok: boolean;
        applications: { instanceId: string; ruleId: string; status: string; findings: unknown[] }[];
      };
      assert.equal(report._tag, "Completed");
      assert.equal(report.ok, true, JSON.stringify(report.applications));
      assert.deepEqual(
        report.applications
          .map(({ instanceId, ruleId, status, findings }) => ({
            instanceId,
            ruleId,
            status,
            findings,
          }))
          .sort((left, right) => left.ruleId.localeCompare(right.ruleId)),
        ["app_v2_selection", "app_v2_structure"].map((ruleId) => ({
          instanceId: id,
          ruleId,
          status: "pass",
          findings: [],
        }))
      );
    }

    // The mutation copy duplicates an app manifest. Stage it after catalog validation.
    await verifyMembershipFailures(root);
    await verifyServerBundleIsolation(join(root, "build"));
    await verifyInstalledLocalRuntime(root, dirname(sdkManifest));

    for (const role of ["server", "async"] as const) {
      await writeFile(
        join(root, `tsconfig.${role}.json`),
        JSON.stringify({
          extends: "./app/tsconfig.json",
          files: [`./app/${role}.ts`],
          include: [],
        })
      );
      await run(["bun", "node_modules/typescript/bin/tsc", "-p", `tsconfig.${role}.json`], root);
      await run(
        [
          "bun",
          "build",
          `./app/${role}.ts`,
          "--target=bun",
          "--format=esm",
          "--packages=external",
          `--outfile=build/${role}.js`,
        ],
        root
      );
    }
    return {
      root,
      serverEntry: join(root, "build/server.js"),
      asyncEntry: join(root, "build/async.js"),
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// In the installed copy, consume both private adapters as real packages.
// The standalone example keeps ordinary relative imports for a one-step build.
async function stageRestrictedExample(root: string) {
  const dir = join(root, "restricted");
  await cp(join(import.meta.dirname, "restricted-build"), dir, { recursive: true });
  const dependencies: Record<string, string> = {};
  for (const side of ["peer", "writer"]) {
    const name = "calendar-" + side + "-only";
    const pkg = join(root, name);
    const adapter = join(dir, "app/src", side + "-dep.ts");
    await mkdir(pkg);
    await cp(adapter, join(pkg, "index.ts"));
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({
        name,
        version: "1.0.0",
        type: "module",
        exports: "./index.ts",
      })
    );
    dependencies[name] = "file:./" + name;
    await writeFile(adapter, `export { render } from "${name}";\n`);
  }
  return dependencies;
}

async function verifyMembershipFailures(root: string) {
  // Mutate only an extra scratch copy. The full app must fail before the first output.
  const dir = join(root, "invalid");
  await cp(join(root, "restricted"), dir, { recursive: true });
  const runtime = join(dir, "app/runtime");
  const barrel = join(runtime, "members.ts");
  const original = await readFile(barrel, "utf8");
  await cp(join(runtime, "writer.ts"), join(runtime, "replacement.ts"));
  for (const [changed, expected] of [
    [original.replace("...writer]", "...writer, ...writer]"), /ambiguous process plugin identity/],
    [original.replace("./writer.js", "./replacement.js"), /writer: expected the exact app member/],
  ] as const) {
    assert.notEqual(changed, original);
    await writeFile(barrel, changed);
    await assert.rejects(
      run(["bun", "--no-env-file", "--no-install", "build.ts", "out"], dir),
      expected
    );
    await assert.rejects(realpath(join(dir, "out")), { code: "ENOENT" });
  }
}

async function verifyInstalledLocalRuntime(root: string, sdkRoot: string): Promise<void> {
  const files = ["local-runtime.ts", "local-runtime.types.ts", "shared-local-runtime.ts"];
  for (const file of files) await cp(join(import.meta.dirname, file), join(root, file));

  // Exercise the first TypeScript example exactly as the SDK reader saves it.
  const readme = await readFile(join(sdkRoot, "README.md"), "utf8");
  const greeting = /^```ts\r?\n([\s\S]*?)^```\r?$/m.exec(readme)?.[1];
  assert(greeting, "Missing first TypeScript example in the installed SDK README");
  await writeFile(join(root, "greeting.ts"), greeting);
  files.push("greeting.ts");

  for (const file of [
    "calendar-local.ts",
    "calendar.ts",
    "http.ts",
    "http-handler.ts",
    "stdio.ts",
  ]) {
    const shipped = await readFile(join(sdkRoot, "dist/examples", file), "utf8");
    assert.equal(
      shipped,
      await readFile(join(import.meta.dirname, "examples", file), "utf8"),
      file
    );
    // The SDK workspace typechecks stdio with the separately installed @effect/platform-node.
    if (file === "stdio.ts") continue;
    await writeFile(join(root, file), shipped);
    files.push(file);
  }

  await writeFile(
    join(root, "tsconfig.local.json"),
    JSON.stringify({ extends: "./app/tsconfig.json", files, include: [] })
  );
  await run(["bun", "node_modules/typescript/bin/tsc", "-p", "tsconfig.local.json"], root);
  const bun = ["bun", "--no-env-file", "--no-install"];
  const imports = [
    'import assert from "node:assert/strict";',
    'import { greeting } from "./greeting.ts";',
    'import { launch } from "./calendar.ts";',
    'assert.equal(greeting.serviceId, "greeting");',
    'assert.equal(typeof launch, "function");',
  ].join("\n");
  assert.equal(await run([...bun, "-e", imports], root), "", "Import ran an example");
  assert.equal((await run([...bun, "./greeting.ts"], root)).trim(), "Hello, Ada!");
  const dates = (await run([...bun, "./calendar-local.ts"], root)).trim().split(/\r?\n/);
  assert.equal(dates.length, 2);
  for (const date of dates) assert.match(date, /^\d{2}\/\d{2}\/\d{4}$/);
  const attached = await run([...bun, "./http-handler.ts"], root);
  assert.deepEqual(attached.trim().split(/\r?\n/), ["401", "read_date", "404", "ok"]);
  assert.equal((await run(["bun", "./local-runtime.ts"], root)).trim(), "local fixture complete");
  assert.equal(
    (await run(["bun", "./shared-local-runtime.ts"], root)).trim(),
    "shared local fixture complete"
  );
}

async function verifyServerBundleIsolation(buildRoot: string): Promise<void> {
  const nativeMcpModule = /(?:^|\/)effect\/dist\/ai\/(?:Mcp[^/]*|internal\/mcp.*)\.js$/;
  const scan = new Bun.Transpiler({ loader: "js", target: "bun" });
  const probes = [
    ["async-harness", "@habitat-ai/sdk/runtime/harnesses/inngest", ["createInngestHarness"], false],
    ["local-builder", "@habitat-ai/sdk/plugins/server/local", ["defineServerLocalPlugin"], false],
    ["local-harness", "@habitat-ai/sdk/runtime/harnesses/local", ["createLocalHarness"], false],
    ["mcp-builder", "@habitat-ai/sdk/plugins/server/mcp", ["defineServerMcpPlugin"], true],
    ["mcp-harness", "@habitat-ai/sdk/runtime/harnesses/mcp", ["createMcpHarness"], true],
    ["native-mcp", "effect/ai", ["McpServer", "McpSchema"], true],
    ["app", "", [], false],
    ["cli-topic", "@habitat-ai/sdk/plugins/cli", ["defineCliTopicPlugin"], false],
    ["server-api", "@habitat-ai/sdk/plugins/server", ["defineServerApiPlugin"], false],
  ] as const;

  for (const [name, specifier, symbols, expectsMcp] of probes) {
    const entry = join(buildRoot, `probe-${name}.ts`);
    const reexports = ['export { startApp } from "@habitat-ai/sdk/app";'];
    if (specifier) reexports.push(`export { ${symbols.join(", ")} } from "${specifier}";`);
    await writeFile(entry, `${reexports.join("\n")}\n`);

    const result = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "esm",
      packages: "bundle",
      splitting: false,
      minify: true,
      metafile: true,
      throw: false,
    });
    assert(result.success, `${name} bundle failed\n${result.logs.join("\n")}`);
    assert(result.metafile, `${name} bundle is missing its metafile`);
    const outputs = Object.values(result.metafile.outputs);
    assert.equal(outputs.length, 1, `${name} must emit one unsplit output`);
    const [output] = outputs;
    assert(output.bytes > 0, `${name} bundle is empty`);
    assert.deepEqual(
      [...output.exports].sort(),
      ["startApp", ...symbols].sort(),
      `${name} bundle must retain the public re-exports`
    );

    const code = await result.outputs[0].text();
    assert(!code.includes("--mcp-server-url"), `${name} bundled the local test proxy`);
    const expectsInngest = name === "async-harness";
    const emitsInngest = Object.entries(output.inputs).some(
      ([path, input]) =>
        input.bytesInOutput > 0 && /(?:^|\/)@?inngest\//.test(path.replaceAll("\\", "/"))
    );
    assert.equal(emitsInngest, expectsInngest, `${name} Inngest dependency isolation`);
    assert.equal(
      code.includes("habitat.native-invocation"),
      expectsInngest,
      `${name} Inngest middleware isolation`
    );
    assert.deepEqual(
      scan.scan(code).imports.filter(({ path }) => /^(?:inngest(?:\/|$)|@inngest\/)/.test(path)),
      [],
      `${name} external Inngest import`
    );
    const emitsLocalHost = Object.entries(output.inputs).some(
      ([path, input]) => input.bytesInOutput > 0 && path.endsWith("/runtime/harnesses/local.js")
    );
    assert.equal(emitsLocalHost, name === "local-harness", `${name} local host isolation`);
    const nativeMcp = Object.entries(output.inputs).filter(
      ([path, input]) => input.bytesInOutput > 0 && nativeMcpModule.test(path)
    );
    if (expectsMcp) {
      for (const module of ["McpServer", "McpSchema"]) {
        assert(
          nativeMcp.some(([path]) => path.endsWith(`/ai/${module}.js`)),
          `${name} must emit native ${module} bytes. Found ${JSON.stringify(nativeMcp)}`
        );
      }
    } else {
      assert.deepEqual(nativeMcp, [], `${name} bundle emitted native Effect MCP bytes`);
    }
  }
}

async function run(command: string[], cwd: string): Promise<string> {
  const [file, ...args] = command;
  assert(file);
  const { stdout } = await execute(file, args, {
    cwd,
    env: { ...process.env, NO_COLOR: "1", GRIT_TELEMETRY_DISABLED: "true" },
    timeout: 120_000,
    killSignal: "SIGKILL",
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout;
}
