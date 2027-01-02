import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

const workspaceRoot = resolve(import.meta.dirname, "../../../../..");
const workspaceRequire = createRequire(join(workspaceRoot, "package.json"));
const execute = promisify(execFile);
export async function run(file: string, args: string[], cwd: string, env = process.env) {
  const result = await execute(file, args, {
    cwd,
    env: { ...env, NO_COLOR: "1" },
    timeout: 120_000,
    killSignal: "SIGKILL",
    maxBuffer: 10 * 1024 * 1024,
  });
  return result.stdout;
}
export async function prepareWeb(root: string, fixture: "web-native" | "mac-menu") {
  await cp(join(import.meta.dirname, fixture), join(root, "source"), { recursive: true });
  const source = join(workspaceRoot, "packages/core/sdk");
  const version = JSON.parse(await readFile(join(source, "package.json"), "utf8")).version;
  const published = process.env.HABITAT_ACCEPTANCE_REGISTRY_VERSION?.trim();
  if (published !== undefined) {
    assert.equal(published, version, "Test the SDK release matching this checkout");
  } else {
    await mkdir(join(root, "artifacts"));
    await run(
      "bun",
      ["pm", "pack", "--ignore-scripts", "--quiet", "--filename", join(root, "artifacts/sdk.tgz")],
      source
    );
  }
  const versions: Record<string, string> = {};
  for (const name of [
    "effect",
    "typescript",
    "@types/node",
    "elysia",
    "@orpc/client",
    "@orpc/server",
  ]) {
    versions[name] = JSON.parse(
      await readFile(workspaceRequire.resolve(`${name}/package.json`), "utf8")
    ).version;
  }
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "habitat-web-native-proof",
      private: true,
      type: "module",
      dependencies: {
        "@habitat-ai/sdk": published ?? "file:./artifacts/sdk.tgz",
        effect: versions.effect,
        elysia: versions.elysia,
        "@orpc/client": versions["@orpc/client"],
        "@orpc/server": versions["@orpc/server"],
      },
      devDependencies: { typescript: versions.typescript, "@types/node": versions["@types/node"] },
    })
  );
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({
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
      include: ["source/**/*.ts"],
    })
  );
  await run("bun", ["install", "--ignore-scripts"], root);
  const localRequire = createRequire(join(root, "package.json"));
  const sdkManifest = await realpath(localRequire.resolve("@habitat-ai/sdk/package.json"));
  assert.equal(JSON.parse(await readFile(sdkManifest, "utf8")).version, version);
  assert(!relative(root, sdkManifest).startsWith(".."), "SDK must be an isolated artifact");
  assert.equal(
    await realpath(createRequire(sdkManifest).resolve("effect/package.json")),
    await realpath(localRequire.resolve("effect/package.json")),
    "One ordinary native Effect dependency realm"
  );
  if (fixture === "mac-menu") {
    // Compile the guide exactly as a reader receives it. The middle snippet
    // demonstrates sharing an existing listener and is exercised by the trial.
    const guide = await readFile(join(dirname(sdkManifest), "dist/guides/mac-menu.md"), "utf8");
    const [installed, , pack] = [...guide.matchAll(/^```ts\r?\n([\s\S]*?)^```\r?$/gm)];
    assert(installed && pack, "Expected the installed helper and packager in the Mac guide");
    const example = join(root, "source/example");
    await mkdir(example);
    await writeFile(join(example, "installed.ts"), installed[1]);
    await writeFile(join(example, "package.ts"), pack[1]);
    await writeFile(join(example, "board.ts"), 'export const title = "Board";');
  }
  await run("bun", ["node_modules/typescript/bin/tsc", "-p", "tsconfig.json"], root);
}
