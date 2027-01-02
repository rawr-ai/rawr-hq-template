import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const gritEntrypoint = require.resolve("@getgrit/cli/run-grit.js");
const repositoryRoot = path.resolve(import.meta.dir, "../../../../../..");

function sourceBoundaryFiles() {
  return {
    "valid/src/client.ts": `
      import type { Inventory } from "@habitat-ai/resource-source-inventory";
      import type { Client } from "@example/catalog-service/client";
    `,
    "valid/src/service/modules/records/router/read.ts": `
      import { readPolicy } from "../model/policy/index.js";
      import { sharedPolicy } from "../../../model/policy/index.js";
      export const read = module.read.handler(() => ({ readPolicy, sharedPolicy }));
    `,
    "valid/src/service/db/stores/records.ts": `import { schema } from "../schema/records.js";`,
    "valid/src/service/middleware/stores.ts": `import { store } from "../db/stores/records.js";`,
    "valid-provider-module/src/service/router.ts": `
      import { router as providers } from "./modules/providers/router";
      export const router = impl.router({ providers });
    `,
    "nx-owned-provider-edge/src/service/base.ts": `
      import { make } from "@example/resource/providers/node";
      export const base = make();
    `,
    "effect-owned-extension/src/service/base.ts": `
      import "@orpc/experimental-effect/extensions/effect";
      export const base = os.$context<Context>();
    `,
    "effect-owned-terminal/src/service/modules/records/router/read.ts": `
      import { Effect } from "effect";
      export const read = module.read.handler(() => Effect.runPromise(program));
    `,
    "computed-source/src/service/base.ts": `
      const platform = "node:fs";
      export const load = () => import(platform);
    `,
    "invalid-sibling-root/src/service/modules/records/module.ts": `
      import { preview } from "../preview/module.js";
    `,
    "src/service/modules/records/router/read.ts": `
      import { preview } from "../../preview/model/policy/index.js";
    `,
    "invalid-sibling-model/src/service/modules/records/model/policy/read.ts": `
      import { preview } from "../../../preview/model/policy/index.js";
    `,
    "invalid-db-client/src/client.ts": `
      export { records } from "./service/db/stores/records.js";
    `,
    "invalid-db-root/src/service/base.ts": `
      import { records } from "./db/stores/records.js";
    `,
    "invalid-db-module/src/service/modules/records/router/read.ts": `
      const records = require("../../../db/stores/records.js");
    `,
    "invalid-proof/src/service/router.ts": `
      import { fixture } from "../../test/support/service/fixture.js";
    `,
    "invalid-proof-deep/src/service/modules/records/router/read.ts": `
      const fixture = import("../../../../../test/support/modules/records.js");
    `,
    "invalid-platform-node/src/service/base.ts": `
      import { readFile } from "node:fs";
    `,
    "invalid-platform-path/src/service/router.ts": `
      export { join } from "path";
    `,
    "invalid-platform-bun/src/client.ts": `
      const test = import("bun:test");
    `,
    "invalid-platform-effect/src/service/impl.ts": `
      const platform = require("@effect/platform-node/NodeContext");
    `,
  };
}

const expectedPaths = [
  "invalid-db-client/src/client.ts",
  "invalid-db-module/src/service/modules/records/router/read.ts",
  "invalid-db-root/src/service/base.ts",
  "invalid-platform-bun/src/client.ts",
  "invalid-platform-effect/src/service/impl.ts",
  "invalid-platform-node/src/service/base.ts",
  "invalid-platform-path/src/service/router.ts",
  "invalid-proof-deep/src/service/modules/records/router/read.ts",
  "invalid-proof/src/service/router.ts",
  "invalid-sibling-model/src/service/modules/records/model/policy/read.ts",
  "invalid-sibling-root/src/service/modules/records/module.ts",
  "src/service/modules/records/router/read.ts",
];

test("service@1 source boundary rejects only service-local lexical import direction violations", async () => {
  const findings = await checkLaw(1, sourceBoundaryFiles());
  expect([...new Set(findings.map((row) => row.path))].sort()).toEqual(expectedPaths);
}, 30_000);

test("service@12 preserves service@11 rule declarations, structure and unguarded programs", async () => {
  const versions = path.join(repositoryRoot, ".habitat/blueprints/service/versions");
  const inventory = (version: number) =>
    [
      ...new Bun.Glob("**/*").scanSync({
        cwd: path.join(versions, String(version)),
        dot: true,
        onlyFiles: true,
      }),
    ].sort();
  const files = inventory(11);
  expect(files).toHaveLength(10);
  expect(inventory(12)).toEqual(files);

  // The two native matrices compare these programs on the same inputs.
  for (const file of files) {
    if (
      file === "components/funnel/effect-bridge.md" ||
      file === "components/funnel/source-boundary.md"
    ) {
      continue;
    }
    let expected = await readFile(path.join(versions, "11", file), "utf8");
    if (file === "blueprint.toml") {
      expected = expected
        .replace(/^version = 11$/mu, "version = 12")
        .replace(/^(id|patternName) = "service_v11_/gmu, '$1 = "service_v12_');
    } else if (file.endsWith(".md")) {
      expected = expected.replaceAll("service_v11_", "service_v12_");
    }
    expect(await readFile(path.join(versions, "12", file), "utf8"), file).toBe(expected);
  }
});

test("service@12 preserves service@11 source boundary findings and ranges", async () => {
  const moved = 'import { readFile } from "node:fs";';
  const controls = {
    ...sourceBoundaryFiles(),
    "database/src/service/db/stores/records.ts":
      'import { schema } from "../../db/schema/records.js";',
    "empty/src/service/base.ts": "// No module edge.",
    "lookalikes/src/service/base.ts": [
      'import "fs-extra";',
      'import "@effect/platform-nodekit";',
      'import { make } from "@example/resource/providers/node";',
      'import type { Host } from "./model/ports/index.js";',
      'import "../testing/fixture.js";',
      'import "./dbish/stores/records.js";',
      'const specifier = "node:fs";',
      "const example = 'require(\"node:fs\")';",
      "const computed = () => import(specifier);",
      'const member = () => loader.require("node:fs");',
      "export type { Host };",
      "export { computed, example, make, member };",
    ].join("\n"),
    // The matcher sees identical bytes in both roles. Normal acquisition excludes proof.
    "move/src/service/base.ts": moved,
    "move/test/support/service/base.ts": moved,
    "platform/src/service/base.ts": [
      "// Unicode before these matches: 🌱",
      'import type { Stats } from "node:fs";',
      'export type { Stats as OtherStats } from "node:fs";',
      'export * from "path";',
      'export const loadBun = () => import("bun:test");',
      'export const loadPlatform = () => require("@effect/platform-node-shared");',
    ].join("\r\n"),
    "sibling/src/service/modules/records/model/policy/read.ts": [
      'import type { Preview } from "../../../preview/model/policy/index.js";',
      'import type { Shared } from "../../../../model/policy/index.js";',
    ].join("\n"),
    "sibling/src/service/modules/records/router/read.ts": [
      'import { readPolicy } from "../model/policy/index.js";',
      'import { sharedPolicy } from "../../../model/policy/index.js";',
      'export { preview } from "../../preview/model/policy/index.js";',
      'const readFixture = () => import("../../../../../test/support/modules/records.js");',
    ].join("\n"),
    "typescript-shapes/src/service/base.ts": [
      'type ImportedStats = import("node:fs").Stats;',
      'type ImportedModule = typeof import("node:fs");',
      'import nativeFs = require("node:fs");',
      "const templated = () => import(`node:fs`);",
      'const optional = () => require?.("node:fs");',
      'const withOptions = () => import("node:fs", { with: { type: "json" } });',
    ].join("\n"),
  };
  const previous = await checkLaw(11, controls);
  const current = await checkLaw(12, controls);
  // Ignore worker order only. Repeated hits, raw paths, messages and ranges must survive.
  const records = (rows: typeof current) => rows.map((row) => JSON.stringify(row)).sort();
  expect(records(current)).toEqual(records(previous));
  expect(current.map((row) => row.path).sort()).toEqual(
    [
      ...expectedPaths,
      "move/src/service/base.ts",
      ...Array<string>(5).fill("platform/src/service/base.ts"),
      "sibling/src/service/modules/records/model/policy/read.ts",
      ...Array<string>(2).fill("sibling/src/service/modules/records/router/read.ts"),
      ...Array<string>(2).fill("typescript-shapes/src/service/base.ts"),
    ].sort()
  );
}, 30_000);

async function checkLaw(version: 1 | 11 | 12, files: Readonly<Record<string, string>>) {
  const ruleId = `service_v${version}_source_boundary`;
  const base =
    version === 1
      ? ".habitat/blueprints/service"
      : `.habitat/blueprints/service/versions/${version}`;
  const patternPath = `${base}/components/funnel/source-boundary.md`;
  const name = version === 1 ? ruleId : "habitat_rule_evaluation_0";
  const root = await mkdtemp(path.join(tmpdir(), "service-source-boundary-"));
  try {
    const gritDirectory = path.join(root, ".grit");
    await mkdir(gritDirectory);
    for (const [relativePath, contents] of Object.entries(files)) {
      const absolutePath = path.join(root, relativePath);
      await mkdir(path.dirname(absolutePath), { recursive: true });
      await writeFile(absolutePath, contents);
    }
    const markdown = await readFile(path.join(repositoryRoot, patternPath), "utf8");
    const program = markdown.match(/```grit\r?\n([\s\S]*?)\r?\n```/u)?.[1];
    if (program === undefined) throw new Error(`Missing Grit program for ${ruleId}`);
    await writeFile(
      path.join(gritDirectory, "grit.yaml"),
      `${JSON.stringify({ version: "0.0.2", patterns: [{ name, level: "error", body: program }] })}\n`
    );
    const child = Bun.spawn(
      [
        gritEntrypoint,
        "--json",
        "check",
        "--no-cache",
        "--grit-dir",
        gritDirectory,
        ...Object.keys(files),
      ],
      { cwd: root, env: gritEnv(), stdout: "pipe", stderr: "pipe" }
    );
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 25_000);
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]).finally(() => clearTimeout(timer));
    if (timedOut) throw new Error(`Grit timed out for ${ruleId}`);
    if (exitCode !== 0) throw new Error(`Grit failed for ${ruleId}: ${stderr || stdout}`);
    const report = parseReport(ruleId, stderr, stdout) as {
      paths: string[];
      results: readonly { path: string }[];
    };
    expect(report.paths.sort()).toEqual(Object.keys(files).sort());
    return report.results;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function gritEnv() {
  return {
    ...Bun.env,
    CLICOLOR: "0",
    FORCE_COLOR: "0",
    GRIT_DOWNLOADS_DISABLED: "true",
    GRIT_TELEMETRY_DISABLED: "true",
    NO_COLOR: "1",
  };
}

function parseReport(ruleId: string, ...outputs: string[]): unknown {
  const line = outputs
    .flatMap((output) => output.split(/\r?\n/u))
    .map((item) => item.trim())
    .find((item) => item.startsWith("{") && item.endsWith("}"));
  if (line === undefined) throw new Error(`Grit emitted no JSON report for ${ruleId}`);
  return JSON.parse(line);
}
