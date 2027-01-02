import { describe, expect, test } from "bun:test";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import type {
  RuleEvaluationFinding,
  RuleEvaluationRequest,
  RuleEvaluationResource,
  RuleEvaluationResult,
} from "@habitat-ai/resource-rule-evaluation";
import {
  MAX_SOURCE_INVENTORY_ENTRIES,
  type ObserveSourceInventoryInput,
  type SourceInventoryResource,
  type SourceInventoryResult,
} from "@habitat-ai/resource-source-inventory";
import { Effect, FileSystem, Path, PlatformError } from "effect";
import { type Client, createClient, parseResolveResult } from "../../../../src/client";
import {
  MAX_ROOT_PATTERN_ACQUISITION_COMMAND_LINE_UNITS,
  MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS,
} from "../../../../src/service/modules/catalog/model/dto/catalog";

type CheckInput = Parameters<Client["catalog"]["check"]>[0];
type Evaluation = ReturnType<RuleEvaluationResource<never>["evaluate"]>;
type EvaluationHandler = (input: RuleEvaluationRequest, index: number) => Evaluation;
type InventoryObservation = ReturnType<SourceInventoryResource<never>["observe"]>;
type InventoryHandler = (input: ObserveSourceInventoryInput, index: number) => InventoryObservation;

type RecordingRuleEvaluation = {
  readonly calls: RuleEvaluationRequest[];
  readonly resource: RuleEvaluationResource<never>;
  readonly inventory: RecordingSourceInventory;
};

type RecordingSourceInventory = {
  readonly calls: ObserveSourceInventoryInput[];
  readonly resource: SourceInventoryResource<never>;
};

type Fixture = {
  readonly files: Readonly<Record<string, string>>;
  readonly workspaceCheckCaller?: string;
  readonly policyPack?: {
    readonly packageJson?: string;
    readonly manifest?: string;
  };
  readonly directories?: readonly string[];
  readonly symlinks?: readonly {
    readonly path: string;
    readonly target: "directory" | "file";
    readonly targetPath?: string;
    readonly contents?: string;
  }[];
  readonly onWorkspaceRoot?: (workspaceRoot: string) => void;
  readonly clientFileSystem?: (
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    workspaceRoot: string
  ) => FileSystem.FileSystem;
};

type RuleSpec = {
  readonly id: string;
  readonly lane?: "enforced" | "advisory";
  readonly runner?: "grit" | "structure";
  readonly acquisition?: "check" | "apply-dry-run";
  readonly rootRoles?: readonly string[];
  readonly rootPatterns?: readonly string[];
  readonly patternContents?: string;
  readonly structureContents?: string;
};

type BlueprintSpec = {
  readonly id: string;
  readonly rules: readonly RuleSpec[];
};

type InstanceSpec = {
  readonly id: string;
  readonly ownerProject: string;
  readonly blueprint: string;
  readonly projectPath: string;
};

describe("Habitat catalog check", () => {
  test("accepts independent selections, family helpers, service namespaces and local tooling", async () => {
    const fixture = placementFixture({
      "resources/mail": "resource",
      "resources/mail/providers/disk": "provider",
      "services/messages/inbox": "service",
      "services/outbox": "service",
      "tools/review": "review",
    });
    const { result, inventoryCalls } = await checkFixture(fixture, {});
    expect(inventoryCalls).toHaveLength(1);
    expect(result).toMatchObject({ _tag: "Completed", ok: true });
    expect(result).not.toHaveProperty("placementIssues");
    if (result._tag === "Completed") expect(result.applications).toHaveLength(5);
  });

  test("full placement reports the production helper that reaches support and unowned sources", async () => {
    const helper = "apps/demo/src/private/helper.ts";
    const fixture = commandFixture(
      {
        "apps/demo/src/main.ts": 'import "./private/helper.js";',
        [helper]: [
          'import "../../test/data.js";',
          'import type { Alias as Name } from "../../../../misc/name.js";',
          'export * from "../support/run.js";',
        ].join("\n"),
        "apps/demo/test/data.ts": 'import "../src/private/helper.js";',
        "misc/name.d.ts": "export type Alias = string;",
        "apps/demo/src/support/run.ts": "",
      },
      { "apps/demo/src/support": "review" }
    );
    await withFixture(fixture, async (client) => {
      const result = await client.catalog.check({});
      expect(result).toMatchObject({ _tag: "Completed", ok: false });
      if (result._tag !== "Completed") return;
      expect(result.placementIssues).toHaveLength(4);
      expect(result.placementIssues).toContainEqual({
        code: "authority-unowned-source",
        path: "misc/name.d.ts",
        message: expect.stringContaining("sourceRole"),
      });
      for (const message of [
        /\.\.\/\.\.\/test\/data\.js.*apps\/demo\/test\/data\.ts.*support.*production/iu,
        /\.\.\/\.\.\/\.\.\/\.\.\/misc\/name\.js.*misc\/name\.d\.ts.*no selected.*production/iu,
        /\.\.\/support\/run\.js.*apps\/demo\/src\/support\/run\.ts.*review.*production/iu,
      ]) {
        expect(result.placementIssues).toContainEqual({
          code: "authority-source-reference",
          path: helper,
          message: expect.stringMatching(message),
        });
      }
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        _tag: "Resolved",
        placementIssues: result.placementIssues,
      });
    });
  });

  test("compiler paths resolve a used type at the declaring base and respect a nearer override", async () => {
    const origin = "apps/demo/src/public.ts";
    const fixture = commandFixture({
      "settings/base.json": JSON.stringify({
        compilerOptions: { paths: { "@mail/*": ["../missing/*", "../resources/mail/test/*"] } },
      }),
      "tsconfig.json": JSON.stringify({ extends: ["./settings/base"] }),
      "apps/demo/tsconfig.json": '{ "extends": "../../tsconfig.json", /* project */ }',
      [origin]: 'export type { Flag } from "@mail/extra";',
      "apps/demo/src/nested/tsconfig.json": JSON.stringify({
        extends: "../../tsconfig.json",
        compilerOptions: { paths: { "@mail/extra": ["../../../../resources/mail/contract.ts"] } },
      }),
      "apps/demo/src/nested/index.ts": 'import type { Flag } from "@mail/extra";',
      "resources/mail/contract.ts": "export type Flag = true;",
      "resources/mail/test/extra.d.ts": "export type Flag = true;",
    });
    const { result, inventoryCalls } = await checkFixture(fixture, {});
    expect(inventoryCalls).toHaveLength(1);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-source-reference",
          path: origin,
          message: expect.stringMatching(
            /@mail\/extra.*resources\/mail\/test\/extra\.d\.ts.*production/u
          ),
        },
      ],
    });
  });

  test("compiler paths prefer the exact alias and use baseUrl for unprefixed names", async () => {
    const origin = "apps/demo/src/start.ts";
    const { result } = await checkFixture(
      commandFixture({
        "apps/demo/tsconfig.json": JSON.stringify({
          compilerOptions: {
            baseUrl: "./src",
            paths: {
              "@demo/*": ["../test/*"],
              "@demo/main": ["./main"],
              "never-used": ["../test/main.ts"],
            },
          },
        }),
        [origin]: 'import "src-env"; import "@demo/main"; import "@demo/mock"; import "external";',
        "apps/demo/src/src-env.ts": "",
        "apps/demo/src/main.ts": "",
        "apps/demo/test/main.ts": "",
        "apps/demo/test/mock.ts": "",
        "resources/mail/tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: "." } }),
        "resources/mail/client.ts": 'import "test/cover";',
        "resources/mail/test/cover.ts": "",
      }),
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          path: origin,
          message: expect.stringContaining("@demo/mock resolves to apps/demo/test/mock.ts"),
        },
        {
          path: "resources/mail/client.ts",
          message: expect.stringContaining("test/cover resolves to resources/mail/test/cover.ts"),
        },
      ],
    });
  });

  test("compiler paths follow executable fallbacks only for value references", async () => {
    const origin = "apps/demo/src/load.ts";
    const { result } = await checkFixture(
      commandFixture({
        "apps/demo/tsconfig.json": JSON.stringify({
          compilerOptions: { paths: { "@local/*": ["./src/*.d.ts", "./test/*.ts"] } },
        }),
        [origin]: 'export { read } from "@local/feature";',
        "apps/demo/src/types.ts": 'export type { Entry } from "@local/feature";',
        "apps/demo/src/feature.d.ts":
          "export declare function read(): void; export type Entry = string;",
        "apps/demo/src/feature.ts": "export function read() {}",
        "apps/demo/test/feature.ts": "export function read() {}",
      }),
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          path: origin,
          message: expect.stringContaining("@local/feature resolves to apps/demo/test/feature.ts"),
        },
      ],
    });
  });

  test("compiler paths read each participating config once on full placement and never for discovery or repair", async () => {
    const reads: string[] = [];
    const fixture = commandFixture({
      "config/shared.json":
        '{ "compilerOptions": { "paths": { "mail": ["../resources/mail/contract"] } } }',
      "apps/demo/tsconfig.json": '{ "extends": "../../config/shared" }',
      "resources/mail/tsconfig.json": '{ "extends": "../../config/shared" }',
      "tools/review/tsconfig.json": "not a config",
      "apps/demo/test/tsconfig.json": "not a config",
      "resources/mail/contract.ts": "",
      "apps/demo/src/public.ts": 'import "mail";',
      "apps/demo/src/second.ts": 'import "mail";',
    });
    await withFixture(
      {
        ...fixture,
        clientFileSystem: (fs) =>
          FileSystem.makeNoop({
            ...fs,
            readFileString: (file, options) => {
              if (file.endsWith("/tsconfig.json") || file.endsWith("/shared.json"))
                reads.push(file);
              return fs.readFileString(file, options);
            },
          }),
      },
      async (client) => {
        await client.catalog.resolve({});
        await client.catalog.check({ selectors: { rule: "review_rule" } });
        expect(reads).toEqual([]);
        expect(await client.catalog.check({})).toMatchObject({ _tag: "Completed", ok: true });
        expect(reads.sort(textOrder)).toEqual([
          expect.stringContaining("apps/demo/tsconfig.json"),
          expect.stringContaining("config/shared.json"),
          expect.stringContaining("resources/mail/tsconfig.json"),
        ]);
      }
    );
  });

  test("compiler paths load the exact relative base and ignore unrelated file lists", async () => {
    const origin = "apps/demo/src/start.ts";
    const { result } = await checkFixture(
      commandFixture({
        "apps/demo/tsconfig.json": JSON.stringify({ extends: ".\\settings.jsonc" }),
        "apps/demo/settings.jsonc": JSON.stringify({ extends: "./base" }),
        "apps/demo/base": JSON.stringify({
          include: [42],
          compilerOptions: { paths: { mapped: ["./test/proof"] } },
        }),
        "apps/demo/base.json": JSON.stringify({
          compilerOptions: { paths: { mapped: ["./src/start"] } },
        }),
        [origin]: 'import "mapped";',
        "apps/demo/test/proof.ts": "",
      }),
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          path: origin,
          message: expect.stringContaining("mapped resolves to apps/demo/test/proof.ts"),
        },
      ],
    });
  });

  test("compiler paths keep a chosen JSON file and an erased private name ahead of unused fallbacks", async () => {
    const { result } = await checkFixture(
      commandFixture({
        "apps/demo/tsconfig.json": JSON.stringify({
          compilerOptions: {
            resolveJsonModule: true,
            paths: { "#local": ["./src/public.ts"], data: ["./src/data.json", "./test/other.ts"] },
          },
        }),
        "apps/demo/package.json": JSON.stringify({ imports: { "#local": "./test/hidden.d.ts" } }),
        "apps/demo/src/reader.ts": 'import "data"; export type { Flag } from "#local";',
        "apps/demo/src/data.json": "{}",
        "apps/demo/src/public.ts": "export type Flag = true;",
        "apps/demo/test/other.ts": "",
        "apps/demo/test/hidden.d.ts": "export type Flag = false;",
      }),
      {}
    );
    expect(result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("compiler paths respect an explicit reset and terminate on local inheritance cycles", async () => {
    const origin = "apps/demo/src/reader.ts";
    const { result } = await checkFixture(
      commandFixture({
        "apps/demo/tsconfig.json": JSON.stringify({ extends: "./shared" }),
        "apps/demo/shared.json": JSON.stringify({
          extends: "./tsconfig",
          compilerOptions: { baseUrl: ".", paths: { mapped: ["./test/proof.ts"] } },
        }),
        [origin]: 'import "mapped";',
        "apps/demo/src/sub/tsconfig.json": JSON.stringify({
          extends: "../../tsconfig",
          compilerOptions: { baseUrl: null, paths: null },
        }),
        "apps/demo/src/sub/reset.ts": 'import "mapped";',
        "apps/demo/test/proof.ts": "",
      }),
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          path: origin,
          message: expect.stringContaining("mapped resolves to apps/demo/test/proof.ts"),
        },
      ],
    });
  });

  test("compiler paths reject linked and ignored bases without reading through them", async () => {
    const names = ["apps/demo/ignored.json", "apps/demo/linked.json"];
    const fixture = commandFixture({
      "apps/demo/tsconfig.json": JSON.stringify({ extends: ["./ignored", "./linked"] }),
      "apps/demo/src/reader.ts": 'import "mapped";',
      [names[0]]: "{}",
    });
    const reads: string[] = [];
    const { result } = await checkFixture(
      {
        ...fixture,
        symlinks: [{ path: names[1], target: "file", contents: "{}" }],
        clientFileSystem: (fs) =>
          FileSystem.makeNoop({
            ...fs,
            readFileString: (file, options) => {
              if (names.some((name) => file.endsWith(name))) reads.push(file);
              return fs.readFileString(file, options);
            },
          }),
      },
      {},
      undefined,
      () =>
        Effect.succeed({
          paths: [...defaultInventory(fixture).paths.filter((name) => name !== names[0]), names[1]],
          trackedNonFilePaths: [],
        })
    );
    expect(reads).toEqual([]);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: names.map((path) => ({
        code: "authority-source-reference",
        path,
        message: expect.stringMatching(/restore.*canonical/iu),
      })),
    });
  });

  test("compiler paths report an unusable alias table at the config without a defect", async () => {
    const config = "apps/demo/tsconfig.json";
    const { result } = await checkFixture(
      commandFixture({
        [config]: JSON.stringify({ compilerOptions: { paths: { "demo/*": [null] } } }),
        "apps/demo/src/a.ts": 'import "demo/a";',
        "apps/demo/src/b.ts": 'import "demo/b";',
      }),
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-source-reference",
          path: config,
          message: expect.stringMatching(/paths.*(?:repair|fix|restore)/iu),
        },
      ],
    });
  });

  test("used private imports follow local implementations even with approved types", async () => {
    const origin = "apps/demo/src/start.ts";
    const imports = {
      "#name": { types: "./src/api.d.ts", import: "./test/main.js", require: "./test/unneeded.js" },
      "#mode/*": { bun: "./test/*.mjs", default: "./src/start.ts" },
      "#side": { node: { require: "./src/start.ts" }, default: "./test/data.js?worker" },
      "#args": ["external", "./test/cjs.cjs"],
      "#repeat/*": "./test/*-*.ts",
      "#inline": { types: "./src/api.d.ts", default: "./test/inline.ts" },
      "#/foo": "./test/hello.ts",
    };
    const fixture = commandFixture({
      [origin]: [
        'import { name } from "#name";',
        'import("#mode/worker");',
        'export * from "#side";',
        'import args = require("#args");',
        'import "#repeat/$&";',
        'import { type T } from "#inline";',
        'import "#/foo";',
      ].join("\n"),
      "apps/demo/package.json": JSON.stringify({ imports }),
      "apps/demo/src/api.d.ts": "export declare const name: string; export type T = string;",
      "apps/demo/test/main.ts": "",
      "apps/demo/test/unneeded.js": "",
      "apps/demo/test/worker.mts": "",
      "apps/demo/test/data.ts": "",
      "apps/demo/test/cjs.cts": "",
      "apps/demo/test/$&-$&.ts": "",
      "apps/demo/test/inline.ts": "",
      "apps/demo/test/hello.ts": "",
    });
    const { result, inventoryCalls } = await checkFixture(fixture, {});
    expect(inventoryCalls).toHaveLength(1);
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    const expected = [
      ["#name", "main.ts"],
      ["#mode/worker", "worker.mts"],
      ["#side", "data.ts"],
      ["#args", "cjs.cts"],
      ["#repeat/$&", "$&-$&.ts"],
      ["#inline", "inline.ts"],
      ["#/foo", "hello.ts"],
    ];
    expect(result.placementIssues).toHaveLength(expected.length);
    for (const [name, target] of expected) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-source-reference",
        path: origin,
        message: expect.stringContaining(`${name} resolves to apps/demo/test/${target} `),
      });
    }
  });

  test("private imports use the nearest scope and the most specific mapping, including null", async () => {
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({
        imports: {
          "#*": "./test/fail.ts",
          "#unused": "./test/fail.ts",
          "#alias/*": "./test/fail.ts",
          "#alias/x*": "./test/fail.ts",
          "#alias/x*.js": "./src/*.ts",
          "#alias/x-one.js": null,
          "#exact": "./src/ok.ts",
          "#package": "external",
          "#cycle": "#cycle",
          "#cjs": { import: "./test/fail.ts", require: "./src/ok.ts" },
        },
      }),
      "apps/demo/src/ok.ts": "export {};",
      "apps/demo/src/from.ts": [
        'import "#alias/xok.js";',
        'import "#alias/x-one.js";',
        'import "#exact";',
        'import "#package";',
        'import "#cycle";',
        'import cjs = require("#cjs");',
      ].join("\n"),
      "apps/demo/src/other/package.json": "{}",
      "apps/demo/src/other/index.ts": 'import "#unused";',
      "apps/demo/test/fail.ts": 'import "#unused";',
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("private imports preserve different Bun and Node pattern and module choices", async () => {
    const origin = "apps/demo/src/main.cts";
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({
        imports: {
          "#*": "./test/node.ts",
          "#api*": "./test/other*.js",
          "#api/*": "./test/nested*.js",
          "#mixed": { import: "./test/imp.js", require: "./src/good.ts" },
          "#escaped": "./%74est/with%20space.js",
          "#asset": "./test/asset.ts",
        },
      }),
      [origin]: [
        'import "#api";',
        'import "#api/";',
        'export * from "#mixed";',
        'import "#escaped";',
        'import "#asset?raw";',
      ].join("\n"),
      "apps/demo/src/good.ts": "",
      "apps/demo/test/node.ts": "",
      "apps/demo/test/other.ts": "",
      "apps/demo/test/nested.ts": "",
      "apps/demo/test/imp.ts": "",
      "apps/demo/test/with space.ts": "",
      "apps/demo/test/asset.ts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    for (const [name, target] of [
      ["#api", "node.ts"],
      ["#api", "other.ts"],
      ["#api/", "nested.ts"],
      ["#mixed", "imp.ts"],
      ["#escaped", "with space.ts"],
      ["#asset?raw", "asset.ts"],
    ]) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-source-reference",
        path: origin,
        message: expect.stringContaining(`${name} resolves to apps/demo/test/${target} `),
      });
    }
  });

  test("private imports erased by TypeScript check the declaration alone", async () => {
    const origin = "apps/demo/src/types.ts";
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({
        imports: {
          "#ok": { types: "./src/api.d.ts", default: "./test/runtime.ts" },
          "#bad": { types: "./test/api.d.ts", default: "./src/api.d.ts" },
          "#cycle": "#cycle",
        },
      }),
      [origin]: [
        'import type { X } from "#ok";',
        'export type { Y } from "#ok";',
        'type Z = import("#ok").Z;',
        'import type value = require("#ok");',
        'import type { W } from "#bad";',
        'import type { Cycle } from "#cycle";',
        'declare module "#ok" { export interface Extra { key: string } }',
      ].join("\n"),
      "apps/demo/src/api.d.ts": 'export * from "#ok";',
      "apps/demo/test/api.d.ts": "",
      "apps/demo/test/runtime.ts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toEqual([
      {
        code: "authority-source-reference",
        path: origin,
        message: expect.stringContaining("#bad resolves to apps/demo/test/api.d.ts "),
      },
    ]);
  });

  test("module URLs keep the written reference and the actual workspace source", async () => {
    const origin = "apps/demo/src/main.ts";
    const targets = [
      ["../test/worker.mjs?worker", "worker.mjs"],
      ["../test/data.mjs#revision", "data.mjs"],
      ["../test/%64ata.mjs", "data.mjs"],
      ["../test/with%23hash.ts?v=2", "with#hash.ts"],
      ["../test/entry.js?raw", "entry.ts"],
      ["../test/dir?version=1", "dir/index.ts"],
    ] as const;
    const fixture = commandFixture({
      [origin]: targets.map(([name]) => `import "${name}";`).join("\n"),
      ...Object.fromEntries(targets.map(([, file]) => [`apps/demo/test/${file}`, ""])),
    });
    await withFixture(fixture, async (client, recording) => {
      const result = await client.catalog.check({});
      expect(recording.inventory.calls).toHaveLength(1);
      expect(result).toMatchObject({ _tag: "Completed", ok: false });
      if (result._tag !== "Completed") return;
      expect(result.placementIssues).toHaveLength(targets.length);
      for (const [reference, file] of targets) {
        expect(result.placementIssues).toContainEqual({
          code: "authority-source-reference",
          path: origin,
          message: expect.stringContaining(`${reference} resolves to apps/demo/test/${file}`),
        });
      }
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        placementIssues: result.placementIssues,
      });
    });
  });

  test("module URLs preserve owned code and never manufacture a path separator", async () => {
    const fixture = commandFixture({
      "apps/demo/src/main.ts": [
        'export * from "./h%65lper.mjs#public";',
        'import("./helper.mjs?v=2");',
        'import "../test/parts%2Ffile.mjs";',
        'import "../test/missing%.ts";',
        'import "./helper.mjs?target=../test/data.mjs";',
      ].join("\n"),
      "apps/demo/src/helper.mjs": "",
      "apps/demo/test/parts/file.mjs": "",
      "apps/demo/test/data.mjs": "",
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("Bun source substitutions coexist with compiler declarations and exact implementations", async () => {
    const fixture = commandFixture({
      "apps/demo/src/main.ts": [
        'import "../test/worker.js?worker";',
        'import("../test/item.jsx");',
        'import "../test/side.cjs";',
        'import "../test/real.mjs";',
      ].join("\n"),
      "apps/demo/test/worker.d.ts": "",
      "apps/demo/test/worker.mts": "",
      "apps/demo/test/item.mts": "",
      "apps/demo/test/side.cts": "",
      "apps/demo/test/real.mjs": "",
      "apps/demo/test/real.mts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    const expected = ["item.mts", "real.mjs", "real.mts", "side.cts", "worker.d.ts", "worker.mts"];
    expect(result.placementIssues).toHaveLength(expected.length);
    for (const file of expected) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-source-reference",
        path: "apps/demo/src/main.ts",
        message: expect.stringContaining(`resolves to apps/demo/test/${file} `),
      });
    }
  });

  test("a directory without an index follows main independently of its public declaration", async () => {
    const origin = "apps/demo/src/uses-fixture.ts";
    const manifest = "apps/demo/src/lib/package.json";
    const entry = (main: string) => JSON.stringify({ types: "../api.d.ts", main });
    const fixture = commandFixture({
      [origin]: 'import "./lib";',
      [manifest]: entry("../public.ts"),
      "apps/demo/src/api.d.ts": "",
      "apps/demo/src/public.ts": "",
      "apps/demo/test/index.ts": 'throw new Error("placement must not execute the entry");',
    });
    await withFixture(fixture, async (client, recording, root) => {
      expect(await client.catalog.check({})).toMatchObject({ ok: true });
      await writeFile(join(root, manifest), entry("../../test/index.ts"));
      expect(await failedPlacement(client)).toEqual([
        {
          code: "authority-source-reference",
          path: origin,
          message: expect.stringContaining("./lib resolves to apps/demo/test/index.ts "),
        },
      ]);
      await writeFile(join(root, manifest), entry("../public.ts"));
      expect(await client.catalog.check({})).toMatchObject({ ok: true });
      expect(recording.inventory.calls).toHaveLength(4);
    });
  });

  test("a relative directory import selects only the live entry or fallback", async () => {
    const origin = "apps/demo/src/main.ts";
    const manifest = "apps/demo/test/package.json";
    const fixture = commandFixture({
      [origin]: 'import "../test";',
      [manifest]: "{}",
      "apps/demo/src/api.d.ts": "",
      "apps/demo/test/index.js": "",
      "apps/demo/test/index.ts": "",
      "apps/demo/test/leaf.js": "",
      "apps/demo/test/leaf.ts": "",
      "apps/demo/test/leaf/index.ts": "",
      "apps/demo/test/leaf/package.json": '{"main":"../wrong.ts"}',
      "apps/demo/test/nested/index.ts": "",
      "apps/demo/test/empty/package.json": '{"main":"../wrong.ts"}',
      "apps/demo/test/wrong.ts": "",
      "apps/demo/test/mod.ts": "",
    });
    await withFixture(fixture, async (client, _, root) => {
      for (const [fields, expected] of [
        [{}, "index.ts"],
        [{ main: "missing" }, "index.ts"],
        [{ main: "leaf", module: "./mod.ts" }, "leaf.js"],
        [{ main: "./leaf.ts" }, "leaf.ts"],
        [{ main: "./mod.js" }, "mod.ts"],
        [{ main: "./nested" }, "nested/index.ts"],
        [{ main: "./empty" }, "index.ts"],
        [{ main: "./leaf/" }, "leaf/index.ts"],
        [{ module: "./mod.ts" }, "index.js"],
        [{ main: "./missing", module: "./mod.ts" }, "mod.ts"],
        [{ main: "./missing", module: "./missing" }, "index.ts"],
      ] as const) {
        await writeFile(
          join(root, manifest),
          JSON.stringify({ types: "../src/api.d.ts", ...fields })
        );
        expect(await failedPlacement(client), JSON.stringify(fields)).toEqual([
          {
            code: "authority-source-reference",
            path: origin,
            message: expect.stringContaining(`../test resolves to apps/demo/test/${expected} `),
          },
        ]);
      }
    });
  });

  test("a sibling file wins unless the relative import ends in a slash", async () => {
    const fixture = commandFixture({
      "apps/demo/src/main.ts": 'import "./lib"; import("./lib/");',
      "apps/demo/src/lib.ts": "",
      "apps/demo/src/lib/package.json": '{"types":"../api.d.ts","module":"../../test/mod.ts"}',
      "apps/demo/src/api.d.ts": "",
      "apps/demo/test/mod.ts": "",
    });
    expect(await withFixture(fixture, failedPlacement)).toEqual([
      {
        code: "authority-source-reference",
        path: "apps/demo/src/main.ts",
        message: expect.stringContaining("./lib/ resolves to apps/demo/test/mod.ts "),
      },
    ]);
  });

  test("only explicitly erased relative imports and exports skip the runtime directory", async () => {
    const fixture = commandFixture({
      "apps/demo/src/types.ts": [
        'import type { A } from "../test";',
        'export type { B } from "../test";',
        'import { type C, type D } from "../test";',
        'export { type E } from "../test";',
      ].join("\n"),
      "apps/demo/src/empty.ts": 'import {} from "../test";',
      "apps/demo/src/export.ts": 'export {} from "../test";',
      "apps/demo/src/default.ts": 'import value, { type A } from "../test"; void value;',
      "apps/demo/src/mixed.ts": 'export { type B, value } from "../test";',
      "apps/demo/test/package.json": '{"types":"../src/api.d.ts"}',
      "apps/demo/src/api.d.ts": "",
      "apps/demo/test/index.ts": "",
    });
    const issues = await withFixture(fixture, failedPlacement);
    expect(issues.map((issue) => issue.path).sort()).toEqual([
      "apps/demo/src/default.ts",
      "apps/demo/src/empty.ts",
      "apps/demo/src/export.ts",
      "apps/demo/src/mixed.ts",
    ]);
  });

  test("erased relative references never substitute a runtime sibling for a directory", async () => {
    const fixture = commandFixture({
      "apps/demo/src/types.ts": [
        'import type { T } from "../test/lib.js";',
        'export type { T } from "../test/lib.js";',
        'import { type T as Alias } from "../test/lib.js";',
        'export { type T as Public } from "../test/lib.js";',
      ].join("\n"),
      "apps/demo/src/value.ts": 'import {} from "../test/lib.js";',
      "apps/demo/test/lib.js/package.json": '{"types":"../../src/api.d.ts"}',
      "apps/demo/src/api.d.ts": "export type T = string;",
      "apps/demo/test/lib.mts": "",
    });
    expect(await withFixture(fixture, failedPlacement)).toEqual([
      {
        code: "authority-source-reference",
        path: "apps/demo/src/value.ts",
        message: expect.stringContaining("../test/lib.js resolves to apps/demo/test/lib.mts "),
      },
    ]);
  });

  test("a relative directory keeps import and require index order alongside its declaration", async () => {
    const fixture = commandFixture({
      "apps/demo/src/import.js": 'import "../test";',
      "apps/demo/src/require.js": 'require("../test");',
      "apps/demo/test/package.json": '{"types":"../src/api.d.ts"}',
      "apps/demo/src/api.d.ts": "",
      "apps/demo/test/index.mts": "",
      "apps/demo/test/index.ts": "",
    });
    const issues = await withFixture(fixture, failedPlacement);
    expect(issues).toHaveLength(2);
    for (const [caller, file] of [
      ["import.js", "index.mts"],
      ["require.js", "index.ts"],
    ]) {
      expect(issues).toContainEqual({
        code: "authority-source-reference",
        path: `apps/demo/src/${caller}`,
        message: expect.stringContaining(`../test resolves to apps/demo/test/${file} `),
      });
    }
  });

  test("directory metadata can redirect to or away from test support", async () => {
    const origin = "apps/demo/src/main.ts";
    const fixture = commandFixture({
      [origin]: 'import "./lib"; import "../test";',
      "apps/demo/src/lib/package.json": JSON.stringify({ types: "../../test/mock.d.ts" }),
      "apps/demo/src/lib/index.ts": "",
      "apps/demo/test/mock.d.ts": "",
      "apps/demo/test/package.json": JSON.stringify({
        types: "../src/public.d.ts",
        main: "../src/public.ts",
      }),
      "apps/demo/src/public.ts": "",
      "apps/demo/test/index.ts": "",
      "apps/demo/src/public.d.ts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({
      ok: false,
      placementIssues: [
        {
          code: "authority-source-reference",
          path: origin,
          message: expect.stringContaining("./lib resolves to apps/demo/test/mock.d.ts"),
        },
      ],
    });
  });

  test("absolute addresses do not name files under a synthetic compiler root", async () => {
    const fixture = commandFixture({
      "apps/demo/src/main.ts": [
        '/// <reference path="/workspace/apps/demo/test/mock.d.ts" />',
        'import "/workspace/apps/demo/test/mock.js";',
      ].join("\n"),
      "apps/demo/test/mock.d.ts": "",
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({ ok: true });
  });

  test("relative directives cannot include proof declarations", async () => {
    const origin = "apps/demo/src/types.d.ts";
    const fixture = commandFixture({
      [origin]: [
        '/// <reference path="../test/mock.d.ts" />',
        '/// <reference path="../test/other" />',
        '/// <reference types="../test/types" />',
        '/// <reference path="../test/not-a-module" />',
      ].join("\n"),
      "apps/demo/test/mock.d.ts": "",
      "apps/demo/test/other.d.ts": "",
      "apps/demo/test/types.d.ts": "",
      "apps/demo/test/not-a-module/index.ts": "",
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({
      ok: false,
      placementIssues: [
        {
          code: "authority-source-reference",
          path: origin,
          message: expect.stringContaining("apps/demo/test/mock.d.ts"),
        },
        { path: origin, message: expect.stringContaining("apps/demo/test/other.d.ts") },
        { path: origin, message: expect.stringContaining("apps/demo/test/types.d.ts") },
      ],
    });
  });

  test("only full placement reads production sources and accepts a provider importing its resource", async () => {
    const reads: string[] = [];
    const fixture = commandFixture({
      "resources/mail/providers/disk/index.ts": 'import "../../contract.js";',
      "resources/mail/contract.ts": `export const example = 'import "./test/mock.js";';`,
      "resources/mail/test/mock.ts": 'import "../contract.js";',
      ...reviewTool("tools/review/run.ts"),
      "tools/review/run.ts": 'import "../../resources/mail/test/mock.js";',
      "resources/mail/dist/out.js": "",
      "resources/mail/node_modules/example/index.js": "",
    });
    await withFixture(
      {
        ...fixture,
        clientFileSystem: (fs) =>
          FileSystem.makeNoop({
            ...fs,
            readFileString: (file, options) => {
              if (/\.[jt]s$/u.test(file)) reads.push(file);
              return fs.readFileString(file, options);
            },
          }),
      },
      async (client) => {
        await client.catalog.resolve({});
        await client.catalog.check({ selectors: { rule: "review_rule" } });
        expect(reads).toEqual([]);
        expect(await client.catalog.check({})).toMatchObject({ _tag: "Completed", ok: true });
        expect(reads.sort(textOrder)).toEqual([
          expect.stringContaining("/resources/mail/contract.ts"),
          expect.stringContaining("/resources/mail/providers/disk/index.ts"),
          expect.stringContaining("/resources/mail/providers/shared.ts"),
        ]);
      }
    );
  });

  test("an unreadable production source needs repair at its own path", async () => {
    const origin = "apps/demo/src/private.ts";
    const { result } = await checkFixture(
      {
        ...commandFixture({ [origin]: "" }),
        clientFileSystem: (fs) =>
          FileSystem.makeNoop({
            ...fs,
            readFileString: (file, options) =>
              file.endsWith(`/${origin}`)
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "readFileString",
                      pathOrDescriptor: file,
                      cause: { code: "EIO" },
                    })
                  )
                : fs.readFileString(file, options),
          }),
      },
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-source-reference",
          path: origin,
          message: expect.stringMatching(/read/iu),
        },
      ],
    });
  });

  test("a type substitute cannot hide the live JavaScript implementation", async () => {
    const origin = "apps/demo/src/main.ts";
    const fixture = commandFixture({
      [origin]: 'export { run } from "./run.js";',
      "apps/demo/src/run.d.ts": "export declare function run(): string;",
      "apps/demo/src/run.js": "export const run = () => 'runtime';",
    });
    const { result } = await checkFixture(fixture, {}, undefined, () =>
      Effect.succeed({
        paths: defaultInventory(fixture).paths.filter((name) => !name.endsWith("/run.js")),
        trackedNonFilePaths: [],
      })
    );
    expect(result).toMatchObject({
      ok: false,
      placementIssues: [
        {
          code: "authority-source-reference",
          path: origin,
          message: expect.stringMatching(/\.\/run\.js.*apps\/demo\/src\/run\.js.*ignored/u),
        },
      ],
    });
  });

  test("counts only distinct placement findings beyond the first 100", async () => {
    const caller = "apps/demo/src/check.ts";
    const references = Array.from({ length: 113 }, (_, i) => `${1000 + i}.ts`);
    for (const count of [100, 101, 113]) {
      const selected = references.slice(0, count);
      // The same caller reports every reference twice, in different orders.
      const imports = [...selected].reverse().concat(selected);
      const fixture = commandFixture({
        [caller]: imports.map((name) => `import "../test/${name}";`).join("\n"),
        ...Object.fromEntries(selected.map((name) => [`apps/demo/test/${name}`, ""])),
      });
      await withFixture(fixture, async (client) => {
        const checked = await client.catalog.check({});
        const resolved = await client.catalog.resolve({ placement: true });
        expect(checked).toMatchObject({ _tag: "Completed", ok: false });
        expect(resolved._tag).toBe("Resolved");
        if (checked._tag !== "Completed" || resolved._tag !== "Resolved") return;
        expect(checked.placementIssues).toHaveLength(100);
        expect(checked.placementIssues).toMatchObject(
          references.slice(0, 100).map((name) => ({
            path: caller,
            code: "authority-source-reference",
            message: expect.stringContaining(`../test/${name} resolves to`),
          }))
        );
        expect(resolved.placementIssues).toEqual(checked.placementIssues);
        expect(resolved).not.toHaveProperty("sourceCandidates");
        for (const report of [checked, resolved]) {
          if (count === 100) expect(report).not.toHaveProperty("placementTruncation");
          else
            expect(report).toMatchObject({
              placementTruncation: {
                omittedCount: count - 100,
                message: expect.stringContaining("rerun the same command"),
              },
            });
        }
        const scoped = await client.catalog.check({ selectors: { owner: "apps-demo" } });
        expect(scoped).toMatchObject({ _tag: "Completed", ok: true });
        expect(scoped).not.toHaveProperty("placementIssues");
        expect(scoped).not.toHaveProperty("placementTruncation");
        expect(await client.catalog.resolve({})).not.toHaveProperty("placementTruncation");
      });
    }
  });

  test("repository scopes admit only named files and leave detached workers visible", async () => {
    const orphans = [
      "detached/worker.ts",
      "renamed/worker.ts",
      "scripts/habitat/worker.ts",
      "src/worker.ts",
      "test/worker.test.ts",
      "tools/doc/worker.mjs",
      "worker.ts",
    ];
    const fixture = repositoryFixture({
      "tools/doc/render.mjs": 'import "./worker.mjs";',
      ...Object.fromEntries(orphans.map((path) => [path, "export {};"])),
    });
    await withFixture(fixture, async (client) => {
      expect(await client.catalog.resolve({})).not.toHaveProperty("placementIssues");
      expect(await client.catalog.check({ selectors: { rule: "app_rule" } })).toMatchObject({
        _tag: "Completed",
        ok: true,
      });
      const result = await client.catalog.check({});
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: orphans.map((path) => ({ code: "authority-unowned-source", path })),
      });
      if (result._tag !== "Completed") return;
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        _tag: "Resolved",
        placementIssues: result.placementIssues,
      });
    });
  });

  test("removing detached workers leaves a closed repository tool and exact config file", async () => {
    const { result } = await checkFixture(repositoryFixture({}), {});
    expect(result).toMatchObject({ _tag: "Completed", ok: true });
  });

  describe("private source", () => {
    test("only explicit placement projects reviewed members, including an unused fourth file", async () => {
      for (const fourth of [false, true]) {
        const fixture = fourth
          ? privateFixture({
              scope: privateScope.replace('"usage.ts"', '"usage.ts", "sweep.ts"'),
              files: { "extensions/command/src/sweep.ts": "export {};" },
            })
          : privateFixture();
        await withFixture(fixture, async (client, recording) => {
          const discovery = await client.catalog.resolve({});
          expect(discovery._tag).toBe("Resolved");
          expect(discovery).not.toHaveProperty("privateSources");
          expect(recording.inventory.calls).toHaveLength(0);
          const result = await client.catalog.check({});
          expect(result).toMatchObject({
            _tag: "Completed",
            ok: true,
            applications: expect.arrayContaining([
              expect.objectContaining({ ruleId: "docs_structure", ownerProject: "habitat" }),
            ]),
          });
          expect(result).not.toHaveProperty("privateSources");
          const placement = await client.catalog.resolve({ placement: true });
          expect(placement).not.toHaveProperty("placementIssues");
          expect(placement).toHaveProperty(
            "sourceCandidates",
            expect.arrayContaining(["extensions/command/src/switch.tsx"])
          );
          expect(placement).toHaveProperty("privateSources", [
            {
              name: "command",
              root: "extensions/command",
              members: [
                "extensions/command/src/accounts.ts",
                ...(fourth ? ["extensions/command/src/sweep.ts"] : []),
                "extensions/command/src/switch.tsx",
                "extensions/command/src/usage.ts",
              ],
            },
          ]);
          expect(recording.inventory.calls).toHaveLength(2);
        });
      }
    });

    test("lists exact nested modules across sibling directories and rechecks new source beside CSS", async () => {
      const fixture = privateFixture(nestedApplication);
      const extra = "extensions/command/src/assets/unused.ts";
      let inventory = defaultInventory(fixture);
      await withFixture(
        fixture,
        async (client, _, root) => {
          const expectReviewed = async () => {
            expect(await client.catalog.check({})).toMatchObject({ ok: true });
            expect(await client.catalog.resolve({ placement: true })).toHaveProperty(
              "privateSources",
              [
                {
                  name: "command",
                  root: "extensions/command",
                  members: [
                    "extensions/command/src/app/(guest)/[id].tsx",
                    "extensions/command/src/ui/Card.tsx",
                    "extensions/command/src/ui/format.js",
                    "extensions/command/src/vite-env.d.ts",
                  ],
                },
              ]
            );
          };
          expect(await client.catalog.resolve({})).not.toHaveProperty("privateSources");
          await expectReviewed();

          await writeFile(root + "/" + extra, "export {};");
          inventory = defaultInventory({ files: { ...fixture.files, [extra]: "" } });
          expect(await failedPlacement(client)).toEqual([
            expect.objectContaining({
              code: "authority-project-placement",
              path: extra,
              message: expect.stringContaining('add "assets/unused.ts" to members'),
            }),
          ]);
          await unlink(root + "/" + extra);
          inventory = defaultInventory(fixture);
          await expectReviewed();
        },
        undefined,
        () => Effect.succeed(inventory)
      );
    });

    test("route brackets name one file and member spelling must match the inventory", async () => {
      const neighbor = "extensions/command/src/app/(guest)/i.tsx";
      const { scope } = nestedApplication;
      for (const [path, fixture] of [
        [neighbor, privateFixture({ ...nestedApplication, files: { [neighbor]: "export {};" } })],
        [
          "extensions/command/src/ui/card.tsx",
          privateFixture({
            ...nestedApplication,
            scope: scope.replace("ui/Card.tsx", "ui/card.tsx"),
          }),
        ],
      ] as const) {
        const issues = await withFixture(fixture, failedPlacement);
        expect(issues).toContainEqual(expect.objectContaining({ path }));
      }
    });

    test("only open private directories admit a distinct list of safe module paths", async () => {
      const { scope } = nestedApplication;
      for (const invalid of [
        scope.replace("open", "closed"),
        scope.replace('sourceRole = "private"', ""),
        scope.replace('"private"', '"repository"'),
        scope.replace(/members = .+/u, "members = []"),
        scope + 'required = ["ui"]',
        scope + 'allowed = ["*"]',
        scope + 'forbidden = ["*.map"]',
        scope + "allowEmpty = true",
        ...[
          "ui/*.tsx",
          "ui/?.tsx",
          "../Card.tsx",
          "/ui/Card.tsx",
          "ui//Card.tsx",
          "ui/format.js",
          "assets/theme.css",
          "dist/Card.tsx",
        ].map((path) => scope.replace("ui/Card.tsx", path)),
      ]) {
        const fixture = privateFixture({ ...nestedApplication, scope: invalid });
        expect(await withFixture(fixture, failedPlacement)).toContainEqual(
          expect.objectContaining({
            code: "authority-unowned-source",
            path: "extensions/command/src/app/(guest)/[id].tsx",
          })
        );
      }
    });

    test("an ordinary scope still checks direct asset children alongside private members", async () => {
      const path = "extensions/command/src/assets/theme.css.map";
      const scope =
        nestedApplication.scope +
        "allowEmpty = false\n" +
        `
[[scopes]]
name = "assets"
root = "extensions/command/src/assets"
kind = "directory"
mode = "closed"
required = ["*.css"]
allowed = ["*.png"]
forbidden = ["*.map"]
`;
      const fixture = privateFixture({ ...nestedApplication, scope, files: { [path]: "{}" } });
      const { result } = await checkFixture(fixture, {});
      expect(result).not.toHaveProperty("placementIssues");
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: expect.arrayContaining([
          expect.objectContaining({
            ruleId: "docs_structure",
            findings: [expect.objectContaining({ code: "forbidden-child", path })],
          }),
        ]),
      });
    });

    test("a nested member cannot cross a package, project or tracked non-file ancestor", async () => {
      const directory = "extensions/command/src/ui";
      const path = directory + "/Card.tsx";
      for (const [manifest, contents] of [
        ["package.json", '{"name":"@demo/ui","private":true}'],
        ["project.json", '{"name":"ui","projectType":"library"}'],
      ]) {
        const fixture = privateFixture({
          ...nestedApplication,
          files: { [directory + "/" + manifest]: contents },
        });
        expect(await withFixture(fixture, failedPlacement)).toContainEqual(
          expect.objectContaining({ path, message: expect.stringContaining(manifest) })
        );
      }
      const fixture = privateFixture(nestedApplication);
      const inventory = defaultInventory(fixture);
      const issues = await withFixture(fixture, failedPlacement, undefined, () =>
        Effect.succeed({
          paths: [...inventory.paths, directory].sort(textOrder),
          trackedNonFilePaths: [directory],
        })
      );
      expect(issues).toContainEqual(
        expect.objectContaining({ path, message: expect.stringContaining(directory) })
      );
    });

    test("a linked directory cannot supply a nested member", async () => {
      const fixture = privateFixture(nestedApplication);
      const directory = "extensions/command/src/app/(guest)";
      const path = directory + "/[id].tsx";
      const { [path]: route, ...remaining } = fixture.files;
      const issues = await withFixture(
        {
          ...fixture,
          files: { ...remaining, "outside/[id].tsx": route },
          symlinks: [{ path: directory, target: "directory", targetPath: "outside" }],
        },
        failedPlacement,
        undefined,
        () => Effect.succeed(defaultInventory(fixture))
      );
      expect(issues).toContainEqual(expect.objectContaining({ path }));
    });

    test("nested members stay private to their application and cannot import repository tools", async () => {
      const caller = "apps/demo/src/main.ts";
      const target = "extensions/command/src/ui/Card.tsx";
      const tool = "tools/doc/render.mjs";
      const fixture = privateFixture({
        ...nestedApplication,
        files: {
          [caller]: 'import "../../../extensions/command/src/ui/Card.js";',
          [target]: 'import "../../../../tools/doc/render.mjs";',
          "package.json": JSON.stringify({ exports: "./" + target }),
        },
      });
      const issues = await withFixture(fixture, failedPlacement);
      for (const [path, code, destination] of [
        [caller, "authority-source-reference", target],
        [target, "authority-source-reference", tool],
        ["package.json", "authority-package-entry", target],
      ] as const) {
        expect(issues).toContainEqual({
          path,
          code,
          message: expect.stringContaining(destination),
        });
      }
    });

    test("a runtime import cannot expose a private index or a file beside a package", async () => {
      const caller = "apps/demo/src/main.ts";
      const fixture = privateFixture({
        ...nestedApplication,
        scope: nestedApplication.scope.replace(
          '"ui/Card.tsx"',
          '"ui/Card.tsx", "ui/index.mjs", "fixtures.mjs"'
        ),
        files: {
          [caller]: [
            'import "../../../extensions/command/src/ui";',
            'import "../../../extensions/command/src/fixtures";',
          ].join("\n"),
          "extensions/command/src/ui/index.mjs": 'export { format } from "./format.js";',
          "extensions/command/src/fixtures.mjs": 'export * from "./ui";',
        },
      });
      const issues = await withFixture(fixture, failedPlacement);
      expect(issues).toHaveLength(2);
      for (const target of ["ui/index.mjs", "fixtures.mjs"]) {
        expect(issues).toContainEqual({
          path: caller,
          code: "authority-source-reference",
          message: expect.stringContaining("extensions/command/src/" + target),
        });
      }
    });

    test("a directory-valued package entry cannot publish a private index", async () => {
      for (const [field, entry, file] of [
        ["main", "./extensions/command/src/ui", "index.js"],
        ["main", "./extensions/command/src/ui/", "index.ts"],
        ["module", "./extensions/command/src/ui", "index.mjs"],
      ]) {
        const target = "extensions/command/src/ui/" + file;
        const fixture = privateFixture({
          ...nestedApplication,
          scope: nestedApplication.scope.replace('"ui/Card.tsx"', `"ui/Card.tsx", "ui/${file}"`),
          files: {
            [target]: 'export { format } from "./format.js";',
            "package.json": JSON.stringify({ [field]: entry }),
          },
        });
        expect(await withFixture(fixture, failedPlacement)).toContainEqual({
          path: "package.json",
          code: "authority-package-entry",
          message: expect.stringContaining(target),
        });
      }
    });

    test("truncated placement withholds an otherwise valid private declaration", async () => {
      const files = Object.fromEntries(
        Array.from({ length: 101 }, (_, i) => [`detached/worker-${i}.ts`, "export {};"])
      );
      await withFixture(privateFixture({ files }), async (client) => {
        const result = await client.catalog.resolve({ placement: true });
        expect(result).toMatchObject({
          _tag: "Resolved",
          placementTruncation: { omittedCount: 1 },
        });
        expect(result).not.toHaveProperty("privateSources");
      });
    });

    test("an unknown role, an unmarked scope and coverage alone grant no private role", async () => {
      await withFixture(repositoryFixture({}), async (client) => {
        expect(await client.catalog.resolve({ placement: true })).not.toHaveProperty(
          "privateSources"
        );
      });
      for (const fixture of [
        privateFixture({ scope: privateScope.replace('"private"', '"other"') }),
        privateFixture({ scope: privateScope.replace('sourceRole = "private"', "") }),
        privateFixture({ scope: "" }),
      ]) {
        const issues = await withFixture(fixture, failedPlacement);
        expect(issues).toContainEqual(
          expect.objectContaining({
            code: "authority-unowned-source",
            path: "extensions/command/src/accounts.ts",
          })
        );
      }
    });

    test("only an enforced local rule can grant membership", async () => {
      const fixture = privateFixture();
      const path = ".habitat/overlays/repository/rules/docs_structure/rule.json";
      const files = { ...fixture.files };
      files[path] = JSON.stringify({ ...JSON.parse(files[path]), lane: "advisory" });
      await withFixture({ ...fixture, files }, async (client) => {
        expect((await client.catalog.resolve({ placement: true }))._tag).toBe("Rejected");
        expect((await client.catalog.check({}))._tag).toBe("CatalogRejected");
      });
      delete files[path];
      await withFixture({ ...fixture, files }, failedPlacement);
    });

    test("rejects open, patterned, duplicate and non-source membership", async () => {
      for (const scope of [
        privateScope.replace("closed", "open"),
        privateScope.replace("command/src", "*/src"),
        privateScope.replace("usage.ts", "*.ts"),
        privateScope.replace("usage.ts", "accounts.ts"),
        privateScope.replace("usage.ts", "nested/usage.ts"),
        privateScope.replace("usage.ts", "README.md"),
        privateScope.replace(/required = .+/u, "required = []"),
        privateScope + 'allowed = ["*"]',
        privateScope + 'forbidden = ["*.js"]',
      ]) {
        const issues = await withFixture(privateFixture({ scope }), failedPlacement);
        expect(issues).toContainEqual(
          expect.objectContaining({
            code: "authority-unowned-source",
            path: "extensions/command/src/accounts.ts",
          })
        );
      }
    });

    test("rejects overlapping scopes and claims on selected, reserved or excluded trees", async () => {
      for (const role of ["repository", "private"]) {
        const duplicate = privateScope.replace("command_source", "other").replace("private", role);
        await withFixture(privateFixture({ scope: privateScope + duplicate }), failedPlacement);
      }
      for (const root of [
        "",
        "dist/command",
        "apps/demo",
        "apps/unselected",
        "resources/mail/providers/disk",
        "tools/review/child",
      ]) {
        const issues = await withFixture(privateFixture({ root }), failedPlacement);
        if (root === "apps/unselected") {
          expect(issues).toContainEqual(
            expect.objectContaining({
              code: "authority-project-placement",
              message: expect.stringContaining("apps/*"),
            })
          );
        }
      }
    });

    test.each(["project.json", "package.json", "src/usage.ts", "src/ui/Card.tsx"])(
      "requires live, canonical and Git-visible %s on every observation",
      async (relative) => {
        const fixture = privateFixture({
          ...(relative === "src/ui/Card.tsx" ? nestedApplication : {}),
          files: {
            "extensions/project.json": '{"name":"ancestor","projectType":"application"}',
            "extensions/package.json": '{"name":"@demo/ancestor","private":true}',
          },
        });
        const path = "extensions/command/" + relative;
        const files = { ...fixture.files };
        delete files[path];
        const inventory = defaultInventory(fixture);
        for (const symlinks of [
          [],
          [{ path, target: "file" as const, contents: fixture.files[path] }],
        ]) {
          const issues = await withFixture(
            { ...fixture, files, symlinks },
            failedPlacement,
            undefined,
            () => Effect.succeed(inventory)
          );
          expect(issues).toContainEqual(expect.objectContaining({ path }));
        }
        let ignored = false;
        await withFixture(
          fixture,
          async (client) => {
            expect(await client.catalog.check({})).toMatchObject({ ok: true });
            ignored = true;
            expect(await failedPlacement(client)).toContainEqual(expect.objectContaining({ path }));
            ignored = false;
            expect(await client.catalog.resolve({ placement: true })).toHaveProperty(
              "privateSources"
            );
          },
          undefined,
          () => Effect.succeed(ignored ? defaultInventory({ files }) : inventory)
        );
      }
    );

    test("requires a named application and private package at the immediate parent", async () => {
      for (const [path, invalid] of [
        [
          "extensions/command/project.json",
          ["{", '{"projectType":"application"}', '{"name":"command","projectType":"library"}'],
        ],
        [
          "extensions/command/package.json",
          ["{", '{"private":true}', '{"name":"command","private":false}'],
        ],
      ] as const) {
        for (const contents of invalid) {
          const issues = await withFixture(
            privateFixture({ files: { [path]: contents } }),
            failedPlacement
          );
          expect(issues).toContainEqual(expect.objectContaining({ path }));
        }
      }
    });

    test("placement rejects an undeclared child even outside the local rule coverage", async () => {
      const path = "extensions/command/src/extra.json";
      const fixture = privateFixture({ files: { [path]: "{}" } });
      const manifest = ".habitat/overlays/repository/rules/docs_structure/rule.json";
      const files = { ...fixture.files };
      files[manifest] = JSON.stringify({
        ...JSON.parse(files[manifest]),
        pathCoverage: [{ kind: "exact-path", patterns: ["tools/doc/**"] }],
      });
      expect(await withFixture({ ...fixture, files }, failedPlacement)).toContainEqual(
        expect.objectContaining({ path })
      );
    });

    test("a private application cannot reuse a selected project’s Nx identity", async () => {
      const path = "extensions/command/project.json";
      const fixture = privateFixture({
        files: { [path]: '{"name":"apps-demo","projectType":"application"}' },
      });
      expect(await withFixture(fixture, failedPlacement)).toContainEqual(
        expect.objectContaining({ path, message: expect.stringContaining("apps/demo") })
      );
    });

    test("separate applications cannot share an identity or each other's private helpers", async () => {
      const peer = "extensions/peer/src/task.ts";
      const scope =
        privateScope +
        privateScope
          .replace("command_source", "peer_source")
          .replace("command/src", "peer/src")
          .replace(/required = .+/u, 'required = ["task.ts"]');
      const fixture = (name: string, contents: string) =>
        privateFixture({
          scope,
          files: {
            "extensions/peer/project.json": JSON.stringify({ name, projectType: "application" }),
            "extensions/peer/package.json": JSON.stringify({ name: "@demo/peer", private: true }),
            [peer]: contents,
          },
        });
      expect((await checkFixture(fixture("peer", ""), {})).result).toMatchObject({ ok: true });
      const duplicate = await withFixture(fixture("command", ""), failedPlacement);
      expect(duplicate).toContainEqual(
        expect.objectContaining({ path: "extensions/peer/project.json" })
      );
      const foreign = await withFixture(
        fixture("peer", 'import "../../command/src/accounts";'),
        failedPlacement
      );
      expect(foreign).toMatchObject([{ path: peer, code: "authority-source-reference" }]);
    });

    test("checks private destinations before accepting another compiler input", async () => {
      const path = "apps/demo/src/main.ts";
      const target = "extensions/command/src/accounts.ts";
      const references = [
        "../../../extensions/command/src/accounts.js?raw",
        "#accounts",
        "@accounts",
      ];
      const fixture = privateFixture({
        files: {
          [path]: [
            `import("${references[0]}");`,
            'import "#accounts";',
            'import type { accounts } from "@accounts";',
            'import "@demo/command";',
          ].join("\n"),
          "package.json": JSON.stringify({ imports: { "#accounts": "./" + target } }),
          "tsconfig.json": JSON.stringify({
            compilerOptions: { paths: { "@accounts": ["./" + target] } },
          }),
        },
      });
      const issues = await withFixture(fixture, failedPlacement);
      expect(issues).toHaveLength(references.length);
      for (const reference of references) {
        expect(issues).toContainEqual({
          code: "authority-source-reference",
          path,
          message: expect.stringContaining(reference),
        });
      }
      for (const issue of issues) expect(issue.message).toContain(target);
    });

    test("private production callers may use siblings but cannot import tools or test support", async () => {
      const path = "extensions/command/src/usage.ts";
      const tool = "tools/doc/render.mjs";
      const support = "apps/demo/test/helper.ts";
      const fixture = privateFixture({
        files: {
          [path]: 'import "./accounts"; import "@render"; import "@test";',
          [support]: 'import "../../../extensions/command/src/usage";',
          "tsconfig.json": JSON.stringify({
            compilerOptions: { paths: { "@render": ["./" + tool], "@test": ["./" + support] } },
          }),
        },
      });
      const issues = await withFixture(fixture, failedPlacement);
      expect(issues).toHaveLength(2);
      for (const destination of [tool, support]) {
        expect(issues).toContainEqual({
          code: "authority-source-reference",
          path,
          message: expect.stringContaining(destination),
        });
      }
    });

    test("checked package commands and module entries cannot expose private files", async () => {
      const target = "extensions/command/src/accounts.ts";
      const fixture = privateFixture({
        files: {
          "package.json": JSON.stringify({
            bin: { accounts: "./" + target },
            exports: "./" + target,
          }),
          "apps/demo/package.json": JSON.stringify({ main: "../../" + target }),
          "packages/unselected/package.json": JSON.stringify({ types: "../../" + target }),
        },
      });
      const issues = await withFixture(fixture, failedPlacement);
      expect(issues).toContainEqual(
        expect.objectContaining({ path: "package.json", code: "authority-package-command" })
      );
      for (const path of [
        "package.json",
        "apps/demo/package.json",
        "packages/unselected/package.json",
      ]) {
        expect(issues).toContainEqual({
          path,
          code: "authority-package-entry",
          message: expect.stringContaining(target),
        });
      }
    });

    test.each([true, false])(
      "refuses private parent entries even without build outputs (compatibility owner %s)",
      async (registered) => {
        const manifest = "extensions/command/package.json";
        const files: Fixture["files"] = registered
          ? {
              ".habitat/index.json": JSON.stringify({
                schemaVersion: 2,
                ownerRoots: { habitat: "scripts/habitat", command: "extensions/command" },
              }),
            }
          : {};
        expect((await checkFixture(privateFixture({ files }), {})).result).toMatchObject({
          ok: true,
        });
        for (const key of [
          "exports",
          "main",
          "module",
          "browser",
          "types",
          "typings",
          "bin",
          "directories",
        ]) {
          const face = key === "directories" ? { bin: "./dist" } : "./dist/index.js";
          const pkg = JSON.stringify({ name: "@demo/command", private: true, [key]: face });
          const fixture = privateFixture({ files: { ...files, [manifest]: pkg } });
          const issues = await withFixture(fixture, failedPlacement);
          expect(issues).toContainEqual(
            expect.objectContaining({
              path: manifest,
              code: "authority-project-placement",
              message: expect.stringContaining(key),
            })
          );
        }
        for (const entry of ["index.json", "index.js", "index.node", "index.d.ts"]) {
          const index = "extensions/command/" + entry;
          const fixture = privateFixture({ files: { ...files, [index]: "{}" } });
          expect(await withFixture(fixture, failedPlacement)).toContainEqual(
            expect.objectContaining({ path: index, code: "authority-project-placement" })
          );
        }
      }
    );
  });

  test("placement notices a missing member even when the local rule's coverage omits it", async () => {
    const missing = "tools/doc/format.mjs";
    const fixture = repositoryFixture({});
    const files = { ...fixture.files };
    delete files[missing];
    const manifest = ".habitat/overlays/repository/rules/docs_structure/rule.json";
    files[manifest] = JSON.stringify({
      ...JSON.parse(files[manifest]),
      pathCoverage: [{ kind: "exact-path", patterns: ["tools/doc/render.mjs"] }],
    });
    const placementIssues = [
      {
        code: "authority-repository-source",
        path: missing,
        message: expect.stringContaining("Restore"),
      },
    ];
    await withFixture({ ...fixture, files }, async (client) => {
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        _tag: "Resolved",
        placementIssues,
      });
      expect(await client.catalog.check({})).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues,
      });
      expect(await client.catalog.check({ selectors: { rule: "docs_structure" } })).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [{ status: "fail" }],
      });
    });
  });

  test("a link replacing a declared tool needs one repair at the declared path", async () => {
    const fixture = repositoryFixture({});
    const file = "tools/doc/render.mjs";
    const files = { ...fixture.files };
    delete files[file];
    const { result } = await checkFixture(
      { ...fixture, files, symlinks: [{ path: file, target: "file" }] },
      {},
      undefined,
      () => Effect.succeed(defaultInventory(fixture))
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [{ code: "authority-repository-source", path: file }],
    });
  });

  test("placement keeps module names at and below replaced Git links", async () => {
    const file = "apps/demo/test/generated/link.ts";
    const directory = "apps/demo/test/generated/modules";
    const files = {
      "apps/demo/src/generated/types.d.ts": "",
      "apps/demo/test/generated/case.ts": "",
      [file]: "",
      [`${directory}/nested/module.mjs`]: "",
    };
    const candidates = [...Object.keys(files), "apps/demo/test/removed.cts"].sort(textOrder);
    const paths = [...candidates, directory, "apps/demo/test/data.json"].sort(textOrder);
    await withFixture(
      { files },
      async (client, recording) => {
        const discovery = await client.catalog.resolve({});
        expect(discovery._tag).toBe("Resolved");
        if (discovery._tag !== "Resolved") return;
        expect(discovery).not.toHaveProperty("sourceCandidates");
        expect(recording.inventory.calls).toHaveLength(0);
        const placement = await client.catalog.resolve({ placement: true });
        expect(placement).toEqual({ ...discovery, sourceCandidates: candidates });
        expect(recording.inventory.calls).toHaveLength(1);
        expect(await parseResolveResult(placement)).toEqual(placement);
        for (const invalid of [["../outside.ts"], ["/outside.ts"], ["a.ts", "a.ts"]]) {
          await expect(
            parseResolveResult({ ...placement, sourceCandidates: invalid })
          ).rejects.toThrow(TypeError);
        }
      },
      undefined,
      () => Effect.succeed({ paths, trackedNonFilePaths: [file, directory] })
    );
  });

  test("placement distinguishes an empty inventory from a failed observation", async () => {
    await withFixture(
      { files: {} },
      async (client, recording) => {
        const discovery = await client.catalog.resolve({});
        expect(discovery._tag).toBe("Resolved");
        if (discovery._tag !== "Resolved") return;
        expect(await client.catalog.resolve({ placement: true })).toEqual({
          ...discovery,
          sourceCandidates: [],
        });
        const failed = await client.catalog.resolve({ placement: true });
        expect(failed).toMatchObject({
          _tag: "Resolved",
          placementIssues: [{ code: "authority-placement-inventory" }],
        });
        expect(failed).not.toHaveProperty("sourceCandidates");
        expect(recording.inventory.calls).toHaveLength(2);
      },
      undefined,
      (_, index) =>
        index === 0
          ? Effect.succeed({ paths: [], trackedNonFilePaths: [] })
          : Effect.fail({
              _tag: "SourceInventoryFailure",
              reason: "CommandFailed",
              detail: "Git unavailable.",
            })
    );
  });

  test("discovery and placement each read structure once and skip tool contents", async () => {
    const reads: string[] = [];
    const structure = ".habitat/overlays/repository/rules/docs_structure/structure.toml";
    await withFixture(
      {
        ...repositoryFixture({}),
        clientFileSystem: (fs, path, root) =>
          FileSystem.makeNoop({
            ...fs,
            readFileString: (file, options) => {
              const relative = path.relative(root, file);
              if (relative === structure || relative.startsWith("tools/doc/")) reads.push(relative);
              return fs.readFileString(file, options);
            },
          }),
      },
      async (client, recording) => {
        const discovery = await client.catalog.resolve({});
        expect(discovery).toMatchObject({
          _tag: "Resolved",
          catalog: {
            compatibility: {
              rules: [{ ruleId: "docs_structure", runner: { literalInputPaths: ["tools/doc"] } }],
            },
          },
        });
        if (discovery._tag !== "Resolved") return;
        expect(recording.inventory.calls).toEqual([]);
        expect(recording.calls).toEqual([]);
        expect(reads).toEqual([structure]);
        await client.catalog.check({ selectors: { rule: "app_rule" } });
        expect(reads).toEqual([structure]);
        const before = recording.inventory.calls.length;
        expect(await client.catalog.check({})).toMatchObject({ _tag: "Completed", ok: true });
        expect(recording.inventory.calls).toHaveLength(before + 1);
        expect(reads).toEqual([structure, structure]);
        expect(await client.catalog.resolve({ placement: true })).toEqual({
          ...discovery,
          sourceCandidates: [
            "eslint.config.mjs",
            "resources/mail/providers/disk/index.ts",
            "resources/mail/providers/shared.ts",
            "tools/doc/format.mjs",
            "tools/doc/render.mjs",
          ],
        });
        expect(recording.inventory.calls).toHaveLength(before + 2);
        expect(reads).toEqual([structure, structure, structure]);
      }
    );
  });

  test("repository files cannot become production dependencies, exports or commands", async () => {
    const fixture = repositoryFixture({
      "apps/demo/src/main.ts": 'import "../../../tools/doc/render.mjs";',
      "package.json": JSON.stringify({
        exports: { "./docs": "./tools/doc/render.mjs" },
        bin: { docs: "./tools/doc/render.mjs" },
      }),
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        { code: "authority-source-reference", path: "apps/demo/src/main.ts" },
        { code: "authority-package-command", path: "package.json" },
        { code: "authority-package-entry", path: "package.json" },
      ],
    });
  });

  test("a repository declaration cannot claim a production owner or replace a missing one", async () => {
    for (const file of ["apps/demo/src/owned.ts", "apps/unselected/src/unclaimed.ts"]) {
      const fixture = commandFixture({ ...reviewTool(file), [file]: "" });
      const { result } = await checkFixture(fixture, {});
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [
          {
            code: "authority-project-placement",
            path: file,
            message: expect.stringContaining("app"),
          },
        ],
      });
    }
  });

  test("unsupported, open or nonliteral scopes grant no role even to a matching source", async () => {
    const file = "tools/review/render.mjs";
    const path = ".habitat/overlays/repository/rules/docs_structure/structure.toml";
    const base = reviewTool(file);
    const valid = base[path];
    for (const structure of [
      valid.replace("schemaVersion = 3", "schemaVersion = 1"),
      valid.replace("closed", "open"),
      valid.replace("render.mjs", "*.mjs"),
      valid.replace(file, `!${file}`),
      valid.replace(file, "src/render.mjs"),
      valid + "allowEmpty = true\n",
      valid.replace("/render.mjs", "").replace('kind = "file"', 'kind = "directory"') +
        'required = ["*.mjs"]\n',
    ]) {
      const { result } = await checkFixture(
        commandFixture({ ...base, [path]: structure, [file]: "" }),
        {}
      );
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [{ code: "authority-unowned-source", path: file }],
        applications: expect.arrayContaining([
          expect.objectContaining({
            ruleId: "docs_structure",
            status: "error",
            disposition: expect.objectContaining({ reason: "StructureInvalid" }),
          }),
        ]),
      });
    }
  });

  test("an allowed pattern cannot enroll other source files in a repository scope", async () => {
    const path = ".habitat/overlays/repository/rules/docs_structure/structure.toml";
    const fixture = repositoryFixture({ "tools/doc/worker.mjs": "" });
    const structure = fixture.files[path].replace(
      'name = "docs"',
      'name = "docs"\nallowed = ["*"]'
    );
    const { result } = await checkFixture(
      { ...fixture, files: { ...fixture.files, [path]: structure } },
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [{ code: "authority-unowned-source", path: "tools/doc/worker.mjs" }],
      applications: expect.arrayContaining([
        expect.objectContaining({ ruleId: "docs_structure", status: "pass" }),
      ]),
    });
  });

  test("only the installed caller and connected preset inputs receive their native roles", async () => {
    const caller = "scripts/habitat/check.mjs";
    const eslint = "eslint.config.mjs";
    const workspaceCheckCaller = "runCheck();\n";
    const files = {
      "nx.json": JSON.stringify({
        plugins: [
          "@habitat-ai/cli/nx-plugin",
          { plugin: "@nx/eslint/plugin", options: { targetName: "check:boundaries" } },
        ],
        targetDefaults: { check: { dependsOn: ["check:boundaries"] } },
      }),
      "scripts/habitat/project.json": JSON.stringify({
        name: "habitat",
        root: "scripts/habitat",
        targets: { check: { executor: "@habitat-ai/cli:verify-checks", cache: false } },
      }),
      [caller]: workspaceCheckCaller,
      [eslint]: "throw new Error('a check must not execute user configuration');",
    };
    const check = async (edits: Fixture["files"]) =>
      (
        await checkFixture(
          {
            ...commandFixture({ ...files, ...edits }),
            workspaceCheckCaller,
          },
          {}
        )
      ).result;
    expect(await check({})).toMatchObject({ _tag: "Completed", ok: true });
    const brokenCallers: Fixture["files"][] = [
      { [caller]: "runWorker();" },
      { "scripts/habitat/project.json": "{}" },
      { ...reviewTool(caller), [caller]: "runWorker();" },
    ];
    for (const changes of brokenCallers) {
      expect(await check(changes)).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [{ path: caller, message: expect.stringContaining("preset") }],
      });
    }
    expect(
      await check({ "nx.json": files["nx.json"].replace('["check:boundaries"]', "[]") })
    ).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [{ path: eslint }],
    });
    expect(await check({ "nx.json": "{" })).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [{ path: eslint }, { path: caller }],
    });
  });

  test("an unmarked compatibility scope and local Grit selection grant no repository role", async () => {
    const fixture = repositoryFixture({
      ".habitat/overlays/repository/rules/docs_structure/structure.toml": `schemaVersion = 1

[[scopes]]
name = "docs"
root = "tools/doc"
kind = "directory"
mode = "closed"
required = ["render.mjs", "format.mjs"]
`,
      "tools/review/run.ts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        "eslint.config.mjs",
        "tools/doc/format.mjs",
        "tools/doc/render.mjs",
        "tools/review/run.ts",
      ].map((path) => ({ code: "authority-unowned-source", path })),
    });
  });

  test("a shipped tooling project covers its own source and grants no production owner", async () => {
    const fixture = commandFixture(
      {
        "tools/generator/src/index.ts": "",
        "tools/neighbor.ts": "",
        "apps/demo/src/main.ts": 'import "../../../tools/generator/src/index.ts";',
      },
      { "tools/generator": "plugin-nx" }
    );
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        { code: "authority-source-reference", path: "apps/demo/src/main.ts" },
        { code: "authority-unowned-source", path: "tools/neighbor.ts" },
      ],
    });
  });

  test("unreferenced source needs a selected project even after all its metadata disappears", async () => {
    const missing = "apps/left/src/worker.mts";
    const sibling = "services/messages/search/src/query.ts";
    const orphan = "packages/unassigned.cjs";
    const fixture = commandFixture(
      {
        [missing]: "export {};",
        [sibling]: "",
        [orphan]: "",
        "apps/demo/src/main.tsx": "",
        "services/messages/inbox/src/index.ts": "",
        "services/outbox/src/modules/submit.ts": "",
        ...reviewTool(),
        "tools/review/render.mjs": "",
        "apps/AGENTS.md": "",
        "packages/empty/.gitkeep": "",
      },
      { "services/messages/inbox": "service", "services/outbox": "service" }
    );
    await withFixture(fixture, async (client, recording) => {
      expect(await client.catalog.resolve({})).not.toHaveProperty("placementIssues");
      expect(recording.inventory.calls).toHaveLength(0);
      const result = await client.catalog.check({});
      expect(recording.inventory.calls).toHaveLength(1);
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [
          {
            path: missing,
            code: "authority-project-placement",
            message: expect.stringMatching(/app.*habitat\.toml/u),
          },
          { path: orphan, message: expect.stringContaining("packages/*") },
          { path: sibling, message: expect.stringContaining("services/*/*") },
        ],
      });
      if (result._tag !== "Completed") return;
      expect(result.applications.every((entry) => entry.status === "pass")).toBe(true);
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        _tag: "Resolved",
        placementIssues: result.placementIssues,
      });
      expect(await client.catalog.check({ selectors: { rule: "app_rule" } })).toMatchObject({
        _tag: "Completed",
        ok: true,
      });
    });
  });

  test("a more specific production kind needs its own selection below a general package", async () => {
    const path = "packages/core/sdk/src/client.js";
    const files = { [path]: "", "packages/core/helper.d.ts": "" };
    const base = { "packages/core": "package" };
    const { result } = await checkFixture(commandFixture(files, base), {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [{ path, message: expect.stringContaining("terminal-sdk") }],
    });
    const repaired = commandFixture(files, { ...base, "packages/core/sdk": "terminal-sdk" });
    expect((await checkFixture(repaired, {})).result).toMatchObject({
      _tag: "Completed",
      ok: true,
    });
  });

  test("a project file groups repairs for one missing service without selecting it", async () => {
    const fixture = commandFixture(
      {
        "services/search/project.json": "{}",
        "services/search/test/proof.ts": "",
        "services/search/src/client.ts": "",
        "services/messages/project.json": "{}",
        "services/messages/inbox/src/client.ts": "",
        "services/messages/outbox/src/client.ts": "",
        "services/messages/history/src/client.ts": "",
      },
      { "services/messages/history": "service" }
    );
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        { path: "services/messages/inbox/src/client.ts" },
        { path: "services/messages/outbox/src/client.ts" },
        { path: "services/search/src/client.ts" },
      ],
    });
  });

  test("only live visible source occupies a primary location", async () => {
    const ignored = "packages/other/untracked.ts";
    const fixture = commandFixture({ [ignored]: "", "apps/gone/dist/out.js": "" });
    const visible = defaultInventory(fixture).paths.filter((path) => path !== ignored);
    const { result } = await checkFixture(fixture, {}, undefined, () =>
      Effect.succeed({
        paths: [...visible, "apps/gone/removed.ts"].sort(textOrder),
        trackedNonFilePaths: [],
      })
    );
    expect(result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("checks the placed child and its parent independently of passing local laws", async () => {
    const child = "resources/mail/providers/disk";
    for (const [selections, paths] of [
      [{ "resources/mail": "resource" }, [child]],
      [{ [child]: "provider" }, ["resources/mail"]],
      [{}, ["resources/mail", child]],
      [{ "resources/mail": "resource", [child]: "review" }, [child]],
      [{ "resources/mail": "review", [child]: "provider" }, ["resources/mail"]],
    ] as const) {
      const fixture = placementFixture(selections);
      await withFixture(fixture, async (client, recording) => {
        const discovery = await client.catalog.resolve({});
        expect(discovery._tag).toBe("Resolved");
        expect(discovery).not.toHaveProperty("placementIssues");
        expect(recording.inventory.calls).toHaveLength(0);

        const result = await client.catalog.check({ selectors: {} });
        expect(recording.inventory.calls).toHaveLength(1);
        expect(result).toMatchObject({ _tag: "Completed", ok: false });
        if (result._tag !== "Completed") return;
        expect(result.applications).toHaveLength(Object.keys(selections).length);
        for (const report of result.applications) expect(report.status).toBe("pass");
        expect(result.placementIssues?.map((issue) => issue.path)).toEqual([...paths]);
        for (const path of paths) {
          expect(result.placementIssues).toContainEqual({
            path,
            code: "authority-project-placement",
            message: expect.stringMatching(
              path === child
                ? /provider blueprint from the SDK.*habitat\.toml/u
                : /disk.*resource blueprint from the SDK.*habitat\.toml/u
            ),
          });
        }
        expect(await client.catalog.resolve({ placement: true })).toMatchObject({
          _tag: "Resolved",
          placementIssues: result.placementIssues,
        });
        expect(recording.inventory.calls).toHaveLength(2);
        if (Object.values(selections).includes("review")) {
          const scoped = await client.catalog.check({ selectors: { rule: "review_rule" } });
          expect(scoped).toMatchObject({
            _tag: "Completed",
            ok: true,
            applications: [{ status: "pass" }],
          });
          expect(scoped).not.toHaveProperty("placementIssues");
          expect(recording.inventory.calls).toHaveLength(2);
        }
      });
    }
  });

  test("a root command cannot promote a reviewed tool, while repair checks stay scoped", async () => {
    const fixture = commandFixture({
      "package.json": JSON.stringify({ private: true, bin: { docs: "./tools/review/render.mjs" } }),
      ...reviewTool(),
      "tools/review/render.mjs": "",
    });
    await withFixture(fixture, async (client, recording) => {
      expect(await client.catalog.resolve({})).not.toHaveProperty("placementIssues");
      expect(await client.catalog.check({ selectors: { rule: "review_rule" } })).toMatchObject({
        _tag: "Completed",
        ok: true,
      });
      expect(recording.inventory.calls).toHaveLength(0);
      const result = await client.catalog.check({});
      expect(recording.inventory.calls).toHaveLength(1);
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [
          {
            code: "authority-package-command",
            path: "package.json",
            message: expect.stringMatching(/docs.*tools\/review\/render\.mjs.*review.*app/u),
          },
        ],
      });
      if (result._tag !== "Completed") return;
      for (const report of result.applications) expect(report.status).toBe("pass");
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        _tag: "Resolved",
        placementIssues: result.placementIssues,
      });
      expect(recording.inventory.calls).toHaveLength(2);
    });
  });

  test("a public import cannot promote a tool even when the command registration also fails", async () => {
    const fixture = commandFixture({
      "package.json": JSON.stringify({
        private: true,
        bin: { docs: "./tools/review/render.mjs" },
        exports: { "./docs": "./tools/review/render.mjs" },
      }),
      ...reviewTool(),
      "tools/review/render.mjs": "",
    });
    await withFixture(fixture, async (client, recording) => {
      expect(await client.catalog.resolve({})).not.toHaveProperty("placementIssues");
      expect(await client.catalog.check({ selectors: { rule: "review_rule" } })).toMatchObject({
        ok: true,
      });
      expect(recording.inventory.calls).toHaveLength(0);
      const result = await client.catalog.check({});
      expect(recording.inventory.calls).toHaveLength(1);
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [
          { code: "authority-package-command", path: "package.json" },
          {
            code: "authority-package-entry",
            path: "package.json",
            message: expect.stringMatching(
              /exports.*docs.*tools\/review\/render\.mjs.*review.*production/u
            ),
          },
        ],
      });
      if (result._tag !== "Completed") return;
      expect(await client.catalog.resolve({ placement: true })).toMatchObject({
        _tag: "Resolved",
        placementIssues: result.placementIssues,
      });
      expect(result.applications.every((application) => application.status === "pass")).toBe(true);
    });
  });

  test("a root export alone exposes a vendor module until the entry is removed", async () => {
    const fixture = commandFixture({
      "package.json": "{}",
      "vendor/marker.mjs": "export const marker = true;",
      "vendor/package.json": "invalid JSON",
    });
    await withFixture(fixture, async (client, recording, root) => {
      const check = async () => {
        expect(await client.catalog.check({})).toMatchObject({ _tag: "Completed", ok: true });
        expect(await client.catalog.resolve({ placement: true })).not.toHaveProperty(
          "placementIssues"
        );
      };
      await check();
      const originalSubjects = recording.calls.map(({ subjects }) => subjects);
      await writeFile(
        root + "/package.json",
        JSON.stringify({ exports: { "./proof": "./vendor/marker.mjs" } })
      );
      expect(await failedPlacement(client)).toEqual([
        {
          code: "authority-package-entry",
          path: "package.json",
          message: expect.stringMatching(
            /exports\[\.\/proof\].*vendor\/marker\.mjs.*remove the entry/u
          ),
        },
      ]);
      expect(
        recording.calls.slice(originalSubjects.length).map(({ subjects }) => subjects)
      ).toEqual(originalSubjects);
      await writeFile(root + "/package.json", "{}");
      await check();
      expect(recording.inventory.calls).toHaveLength(6);
    });
  });

  test("vendor export patterns use live Git-visible files and concrete alternatives reach ignored files and links", async () => {
    const fixture = commandFixture({
      "package.json": JSON.stringify({
        exports: {
          "./modules/*": "./vendor/*.mjs",
          "./gone": "./vendor/deleted.mjs",
          "./proof": { default: "./vendor/ignored.mjs", browser: "./vendor/linked.js" },
        },
      }),
      "vendor/visible.mjs": "",
      "vendor/ignored.mjs": "",
    });
    // Model the provider's visible names. A deleted index entry survives, an ignored file does not.
    const inventory = defaultInventory(fixture);
    const paths = [
      ...inventory.paths.filter((path) => path !== "vendor/ignored.mjs"),
      "vendor/deleted.mjs",
    ].sort(textOrder);
    await withFixture(
      {
        ...fixture,
        symlinks: [{ path: "vendor/linked.js", target: "file", targetPath: "vendor/real.js" }],
      },
      async (client, recording) => {
        const issues = await failedPlacement(client);
        expect(recording.inventory.calls).toHaveLength(2);
        expect(issues).toHaveLength(3);
        for (const message of [
          /exports\[\.\/modules\/\*\].*vendor\/visible\.mjs/u,
          /exports\[\.\/proof\]\[default\].*vendor\/ignored\.mjs/u,
          /exports\[\.\/proof\]\[browser\].*vendor\/linked\.js/u,
        ]) {
          expect(issues).toContainEqual({
            code: "authority-package-entry",
            path: "package.json",
            message: expect.stringMatching(message),
          });
        }
      },
      undefined,
      () => Effect.succeed({ ...inventory, paths })
    );
  });

  test("a vendor implementation beside a declaration cannot inherit its app's production role", async () => {
    const caller = "apps/demo/src/index.ts";
    const fixture = commandFixture({
      [caller]: 'export * from "./vendor/marker.mjs";',
      "apps/demo/src/vendor/marker.d.mts": "export declare const marker: boolean;",
      "apps/demo/src/vendor/marker.mjs": "export const marker = true;",
    });
    await withFixture(fixture, async (client, recording, root) => {
      expect(await failedPlacement(client)).toContainEqual({
        code: "authority-source-reference",
        path: caller,
        message: expect.stringMatching(
          /\.\/vendor\/marker\.mjs.*apps\/demo\/src\/vendor\/marker\.mjs.*selected production project/u
        ),
      });
      await writeFile(root + "/" + caller, "export {};");
      expect(await client.catalog.check({})).toMatchObject({ _tag: "Completed", ok: true });
      expect(recording.inventory.calls).toHaveLength(3);
    });
  });

  test("relative vendor references reach runtime files even beside a declaration", async () => {
    const caller = "apps/demo/src/index.ts";
    const types = "apps/demo/src/types.ts";
    const fixture = commandFixture({
      [caller]: [
        'export * from "./vendor/probe";',
        'import "./vendor/nested";',
        'import "./vendor/nested/";',
        'import "./vendor/proof.min";',
        'import "./vendor/helper.js";',
        'export { marker } from "./vendor/marker";',
      ].join("\n"),
      [types]: 'import type { Marker } from "./vendor/marker";',
      "apps/demo/src/vendor/probe.mjs": "export const probe = true;",
      "apps/demo/src/vendor/nested/index.mjs": "export {};",
      "apps/demo/src/vendor/proof.min.mjs": "export {};",
      "apps/demo/src/vendor/helper.js.mjs": "export {};",
      "apps/demo/src/vendor/marker.js": "export const marker = true;",
      "apps/demo/src/vendor/marker.d.ts":
        "export type Marker = boolean; export declare const marker: Marker;",
    });
    await withFixture(fixture, async (client) => {
      const issues = await failedPlacement(client);
      for (const [reference, target] of [
        ["probe", "probe.mjs"],
        ["nested", "nested/index.mjs"],
        ["nested/", "nested/index.mjs"],
        ["proof.min", "proof.min.mjs"],
        ["helper.js", "helper.js.mjs"],
        ["marker", "marker.js"],
      ]) {
        expect(issues).toContainEqual({
          code: "authority-source-reference",
          path: caller,
          message: expect.stringContaining(
            `./vendor/${reference} resolves to apps/demo/src/vendor/${target}`
          ),
        });
      }
      expect(issues.filter(({ path }) => path === types)).toEqual([
        {
          code: "authority-source-reference",
          path: types,
          message: expect.stringContaining(
            "./vendor/marker resolves to apps/demo/src/vendor/marker.d.ts"
          ),
        },
      ]);
    });
  });

  test("an owned Vendor directory and a link to vendor have different placement", async () => {
    const caller = "apps/demo/src/index.ts";
    const fixture = commandFixture({
      [caller]: 'import "./Vendor/probe.mjs";',
      "apps/demo/vendor/probe.mjs": "export {};",
    });
    const owned = await checkFixture(
      {
        ...fixture,
        files: { ...fixture.files, "apps/demo/src/Vendor/probe.mjs": "export {};" },
      },
      {}
    );
    expect(owned.result).toMatchObject({ _tag: "Completed", ok: true });

    await withFixture(
      {
        ...fixture,
        symlinks: [
          { path: "apps/demo/src/Vendor", target: "directory", targetPath: "apps/demo/vendor" },
        ],
      },
      async (client) => {
        expect(await failedPlacement(client)).toContainEqual({
          code: "authority-source-reference",
          path: caller,
          message: expect.stringMatching(
            /\.\/Vendor\/probe\.mjs.*apps\/demo\/(?:src\/Vendor|vendor)\/probe\.mjs/u
          ),
        });
      }
    );
  });

  test("a warm vendor output keeps the decision for its explicit TypeScript producer", async () => {
    const manifest = "resources/mail/package.json";
    const fixture = commandFixture({
      [manifest]: JSON.stringify({
        scripts: { build: "tsc -p tsconfig.json" },
        exports: { "./contract": "./vendor/contract.js", "./proof": "./vendor/test/proof.js" },
      }),
      "resources/mail/tsconfig.json": JSON.stringify({
        compilerOptions: { rootDir: ".", outDir: "vendor" },
        include: ["contract.ts", "test/proof.ts"],
      }),
      "resources/mail/contract.ts": "export const contract = true;",
      "resources/mail/test/proof.ts": "export const proof = true;",
      "resources/mail/vendor/contract.js": "export const contract = true;",
      "resources/mail/vendor/test/proof.js": "export const proof = true;",
    });
    await withFixture(fixture, async (client, recording) => {
      expect(await failedPlacement(client)).toEqual([
        {
          code: "authority-package-entry",
          path: manifest,
          message: expect.stringMatching(
            /vendor\/test\/proof\.js.*resources\/mail\/test\/proof\.ts/u
          ),
        },
      ]);
      expect(recording.inventory.calls).toHaveLength(2);
    });
  });

  test("export patterns require owners for nested, repeated and substituted source addresses", async () => {
    const manifest = "apps/demo/package.json";
    const exports = {
      "./doc/*": { import: "./src/*.mjs", browser: [null, "./test/doc/*.mjs"] },
      "./doc/x": null,
      "./both/*.mjs": "./test/pairs/*-*.mjs",
      "./tail*": "./test/suffix*.js",
      "./coded/*": "./%74est/encoded/*.ts?rev",
      "./jobs/*": "./test/jobs/*.js",
      "./runner/*": "./test/run/*.mjs",
      "./bare/*": "./test/bare/*-*",
      "./nested/*": "./test/nested/*/run",
      "./slash/*": "./test//slash//*.mjs",
      "./suffix/*": "./test/*.config",
      "./cli": "./test/direct.cjs",
      "./fixed/*": "./test/constant.ts",
      "./generated/*": "./dist/*",
    };
    const expected = [
      ["./doc/*", "doc/.mjs"],
      ["./doc/*", "doc/x.mjs"],
      ["./tail*", "suffix.ts"],
      ["./doc/*", "doc/nested/y.mjs"],
      ["./both/*.mjs", "pairs/key-key.mjs"],
      ["./coded/*", "encoded/asset.ts"],
      ["./jobs/*", "jobs/worker.ts"],
      ["./runner/*", "run/worker.mts"],
      ["./bare/*", "bare/x-x.ts"],
      ["./nested/*", "nested/a/run.mts"],
      ["./slash/*", "slash/x.mjs"],
      ["./cli", "direct.cts"],
      ["./fixed/*", "constant.ts"],
    ] as const;
    const files = {
      "apps/demo/src/main.mjs": "",
      "apps/demo/test/pairs/a-b.mjs": "",
      "apps/demo/test/bare/x-y.ts": "",
      "apps/demo/test/vitest.config.ts": "",
      "apps/demo/test/pairs/-.mjs": "",
      "apps/demo/dist/generated.mjs": "",
      ...Object.fromEntries(expected.map(([, file]) => [`apps/demo/test/${file}`, ""])),
    };
    const fixture = commandFixture({ ...files, [manifest]: JSON.stringify({ exports }) });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(expected.length);
    for (const [key, file] of expected) {
      const issue = result.placementIssues?.find(({ message }) =>
        message.includes(`targets apps/demo/test/${file} `)
      );
      expect(issue).toMatchObject({
        code: "authority-package-entry",
        path: manifest,
        message: expect.stringContaining(`exports[${key}]`),
      });
    }
    const repaired = commandFixture({
      ...files,
      [manifest]: JSON.stringify({ exports: { "./doc/*": "./src/*.mjs", "./empty/*": null } }),
    });
    expect((await checkFixture(repaired, {})).result).toMatchObject({
      _tag: "Completed",
      ok: true,
    });
  });

  test("only a subpath pattern substitutes a raw target star", async () => {
    const manifest = "apps/demo/package.json";
    const files = {
      [manifest]: JSON.stringify({
        exports: { "./literal": "./test/*.mjs", "./encoded/*": "./test/%2A.mjs" },
      }),
      "apps/demo/test/other.mjs": "",
    };
    expect((await checkFixture(commandFixture(files), {})).result).toMatchObject({ ok: true });
    if (process.platform === "win32") return; // Windows forbids a literal star in a filename.
    const withStar = commandFixture({ ...files, "apps/demo/test/*.mjs": "" });
    const { result } = await checkFixture(withStar, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(2);
    for (const key of ["./literal", "./encoded/*"]) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-entry",
        path: manifest,
        message: expect.stringContaining(`exports[${key}] targets apps/demo/test/*.mjs `),
      });
    }
  });

  test("package entries keep independent provider sources, tool packages and generated targets", async () => {
    const fixture = commandFixture({
      "package.json": JSON.stringify({
        exports: { "./docs": null, "./app": "./apps/demo/src/test/worker.ts" },
        scripts: { docs: "bun tools/review/render.mjs" },
      }),
      "apps/demo/src/test/worker.ts": "",
      "apps/demo/test/fixture/package.json": JSON.stringify({ exports: "./gone.ts" }),
      "tools/review/package.json": JSON.stringify({ exports: "./render.mjs" }),
      ...reviewTool(),
      "tools/review/render.mjs": "",
      "resources/mail/package.json": JSON.stringify({
        main: "./dist/contract.js",
        exports: {
          ".": { types: "./dist/contract.d.ts", default: "./contract.ts" },
          "./providers/disk": "./providers/disk/index.ts",
          "./provider-info": "./providers/disk/info.ts",
          "./package.json": "./package.json",
        },
      }),
      "resources/mail/contract.ts": "",
      "resources/mail/dist/contract.js": "",
      "resources/mail/providers/disk/info.ts": "",
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test.each([
    "tsc -p tsconfig.build.json",
    "rm -rf dist && tsc -p tsconfig.build.json",
    `bun --eval 'await import("node:fs/promises").then(({ rm }) => rm("dist", { recursive: true, force: true }))' && tsc -p tsconfig.build.json`,
  ])("only exposing the compiled test makes it a public entry with %s", async (build) => {
    const manifest = "resources/mail/package.json";
    const files = {
      "resources/mail/tsconfig.json": JSON.stringify({
        compilerOptions: {
          rootDir: ".",
          outDir: "dist",
          declaration: true,
          declarationDir: "types",
        },
      }),
      "resources/mail/tsconfig.build.json": JSON.stringify({
        extends: "./tsconfig.json",
        include: ["contract.ts", "providers/**/*.ts", "test/**/*.ts"],
      }),
      "resources/mail/contract.ts": "export type Address = string;",
      "resources/mail/test/private.ts": "export const mock = true;",
    };
    const contract = { types: "./types/contract.d.ts", default: "./dist/contract.js" };
    const check = async (entry: Record<string, string>) => {
      const fixture = commandFixture({
        ...files,
        [manifest]: JSON.stringify({
          scripts: { build },
          exports: { "./contract": entry, "./providers/*": "./dist/providers/*/index.js" },
        }),
      });
      const { result, inventoryCalls } = await checkFixture(fixture, {});
      expect(inventoryCalls).toHaveLength(1);
      return result;
    };
    expect(await check(contract)).toMatchObject({ _tag: "Completed", ok: true });
    const result = await check({ browser: "./dist/test/private.js", ...contract });
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toEqual([
      {
        code: "authority-package-entry",
        path: manifest,
        message: expect.stringMatching(
          /browser.*dist\/test\/private\.js.*resources\/mail\/test\/private\.ts/u
        ),
      },
    ]);
    expect(await check(contract)).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("patterns and separate declarations identify the private source behind each output", async () => {
    const fixture = commandFixture({
      "resources/mail/package.json": JSON.stringify({
        scripts: { build: "tsc -p tsconfig.json" },
        exports: {
          "./items/*": "./dist/test/*.mjs",
          "./types": { types: "./types/test/item.d.mts" },
        },
      }),
      "resources/mail/tsconfig.json": JSON.stringify({
        compilerOptions: {
          rootDir: ".",
          outDir: "dist",
          declaration: true,
          declarationDir: "types",
        },
      }),
      "resources/mail/test/item.mts": "export const item = true;",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(2);
    for (const entry of [/items.*\.mjs/u, /types.*\.d\.mts/u]) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-entry",
        path: "resources/mail/package.json",
        message: expect.stringMatching(entry),
      });
    }
  });

  test("disabled JavaScript emission and other builders leave stale output unclaimed", async () => {
    for (const [build, options] of [
      ["tsc", { noEmit: true }],
      ["tsc", { declaration: true, emitDeclarationOnly: true }],
      ["tsdown", {}],
      ["custom-clean && tsc -p tsconfig.json", {}],
    ] as const) {
      const fixture = commandFixture({
        "resources/mail/package.json": JSON.stringify({
          scripts: { build },
          exports: "./dist/test/private.js",
        }),
        "resources/mail/tsconfig.json": JSON.stringify({
          compilerOptions: { rootDir: ".", outDir: "dist", ...options },
        }),
        "resources/mail/test/private.ts": "",
        "resources/mail/dist/test/private.js": "",
      });
      const { result } = await checkFixture(fixture, {});
      expect(result).toMatchObject({ _tag: "Completed", ok: true });
    }
  });

  test("one exported output is denied when both possible sources are private", async () => {
    const fixture = commandFixture({
      "resources/mail/package.json": JSON.stringify({
        scripts: { build: "tsc" },
        exports: "./dist/test/private.js",
      }),
      "resources/mail/tsconfig.json": JSON.stringify({
        compilerOptions: { rootDir: ".", outDir: "dist", jsx: "react-jsx" },
      }),
      "resources/mail/test/private.ts": "",
      "resources/mail/test/private.tsx": "",
      "resources/mail/dist/test/private.js": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toEqual([
      {
        code: "authority-package-entry",
        path: "resources/mail/package.json",
        message: expect.stringContaining("dist/test/private.js"),
      },
    ]);
    const message = result.placementIssues?.[0]?.message;
    expect(message).toMatch(/resources\/mail\/test\/private\.ts\b/u);
    expect(message).toContain("resources/mail/test/private.tsx");
  });

  test("a workspace build cannot expose a repository tool as a production module", async () => {
    const tool = "tools/review/render.ts";
    const fixture = commandFixture({
      ...reviewTool(tool),
      [tool]: "export {};",
      "package.json": JSON.stringify({
        scripts: { build: "tsc" },
        exports: "./dist/tools/review/render.js",
      }),
      "tsconfig.json": JSON.stringify({ compilerOptions: { rootDir: ".", outDir: "dist" } }),
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toContainEqual({
      code: "authority-package-entry",
      path: "package.json",
      message: expect.stringContaining(tool),
    });
  });

  test("a generated JavaScript output cannot become another input under allowJs", async () => {
    const fixture = commandFixture({
      "resources/mail/package.json": JSON.stringify({
        scripts: { build: "tsc" },
        exports: "./test/test/contract.js",
      }),
      "resources/mail/tsconfig.json": JSON.stringify({
        compilerOptions: { rootDir: ".", outDir: "test", allowJs: true },
      }),
      "resources/mail/contract.ts": "",
      "resources/mail/test/contract.js": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("an ignored private input still cannot back a declared output", async () => {
    const fixture = commandFixture({
      "resources/mail/package.json": JSON.stringify({
        scripts: { build: "tsc" },
        exports: "./dist/test/proof.js",
      }),
      "resources/mail/tsconfig.json": JSON.stringify({
        compilerOptions: { rootDir: ".", outDir: "dist" },
      }),
    });
    const ignored = "resources/mail/test/proof.ts";
    const workspace = { ...fixture, files: { ...fixture.files, [ignored]: "" } };
    const { result } = await checkFixture(workspace, {}, undefined, () =>
      Effect.succeed(defaultInventory(fixture))
    );
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toContainEqual({
      code: "authority-package-entry",
      path: "resources/mail/package.json",
      message: expect.stringContaining(ignored),
    });
  });

  test("every declared source needs an owner, including alternate conditions, types and fallbacks", async () => {
    const manifest = "apps/demo/package.json";
    const fixture = commandFixture({
      [manifest]: JSON.stringify({
        exports: {
          ".": { types: "./test/not-public.d.mts", default: "./src/start.ts" },
          "./custom": { browser: ["./src/start.ts", "./test/mock.mjs"], default: null },
          "./encoded": "./%74est/data.mjs?raw=1",
          "./build": "./tsdown.config.ts",
        },
      }),
      "apps/demo/src/start.ts": "",
      "apps/demo/test/not-public.d.mts": "",
      "apps/demo/test/mock.mjs": "",
      "apps/demo/test/data.mjs": "",
      "apps/demo/tsdown.config.ts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(4);
    for (const entry of [
      /types.*apps\/demo\/test\/not-public\.d\.mts/u,
      /custom.*browser.*1.*apps\/demo\/test\/mock\.mjs/u,
      /encoded.*apps\/demo\/test\/data\.mjs/u,
      /build.*apps\/demo\/tsdown\.config\.ts/u,
    ]) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-entry",
        path: manifest,
        message: expect.stringMatching(entry),
      });
    }
  });

  test("direct entry fields cannot make an unselected module public", async () => {
    const fields = ["main", "module", "types", "typings", "browser", "exports"];
    const fixture = commandFixture({
      "package.json": JSON.stringify(
        Object.fromEntries(
          fields.map((key) => [key, key === "exports" ? "./loose.ts" : "loose.ts"])
        )
      ),
      "loose.ts": "",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(fields.length + 1);
    expect(result.placementIssues).toContainEqual({
      code: "authority-unowned-source",
      path: "loose.ts",
      message: expect.stringContaining("sourceRole"),
    });
    for (const field of fields) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-entry",
        path: "package.json",
        message: expect.stringMatching(new RegExp(field + ".*loose.*production", "u")),
      });
    }
  });

  test("a parent-relative main field must belong to the actual destination owner", async () => {
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({ main: "../../tools/review/render.mjs" }),
      ...reviewTool(),
      "tools/review/render.mjs": "",
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-package-entry",
          path: "apps/demo/package.json",
          message: expect.stringMatching(/main.*tools\/review\/render\.mjs.*production/u),
        },
      ],
    });
  });

  test("direct package entries cannot resolve beyond the workspace", async () => {
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({ main: "../../../external.ts" }),
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({
      ok: false,
      placementIssues: [
        {
          code: "authority-package-entry",
          path: "apps/demo/package.json",
          message: expect.stringMatching(/main.*external.ts.*inside the workspace/u),
        },
      ],
    });
  });

  test("a directory alias can resolve an unlisted entry while an absent output has no source there", async () => {
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({
        exports: {
          "./alias": "./src/alias/fixture.mjs",
          "./built": "./dist/client.js",
          "./logical": "./src/worker.js",
        },
      }),
      "apps/demo/test/fixture.mjs": "",
      "apps/demo/src/worker.ts": "",
    });
    const { result } = await checkFixture(
      {
        ...fixture,
        symlinks: [
          { path: "apps/demo/src/alias", target: "directory", targetPath: "apps/demo/test" },
        ],
      },
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-package-entry",
          path: "apps/demo/package.json",
          message: expect.stringMatching(/src\/alias\/fixture\.mjs.*aliased/u),
        },
      ],
    });
  });

  test("an entry cannot borrow an outer owner or launder ignored or aliased source", async () => {
    const fixture = commandFixture(
      {
        "apps/demo/package.json": JSON.stringify({
          exports: {
            "./tool": "./src/util/tool.ts",
            "./link": "./src/link.ts",
            "./ignored": "./src/ignored.ts",
            "./real": "./src/real.ts",
          },
        }),
        "apps/demo/src/util/tool.ts": "",
        "apps/demo/src/ignored.ts": "",
        "apps/demo/src/real.ts": "",
      },
      { "apps/demo/src/util": "review" }
    );
    const link = "apps/demo/src/link.ts";
    const { result } = await checkFixture(
      {
        ...fixture,
        symlinks: [{ path: link, target: "file", targetPath: "apps/demo/src/real.ts" }],
      },
      {},
      undefined,
      () =>
        Effect.succeed({
          paths: [
            ...defaultInventory(fixture).paths.filter((p) => !p.endsWith("ignored.ts")),
            link,
          ].sort(textOrder),
          trackedNonFilePaths: [],
        })
    );
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(3);
    for (const path of ["src/link.ts", "src/ignored.ts", "src/util/tool.ts"]) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-entry",
        path: "apps/demo/package.json",
        message: expect.stringContaining(path),
      });
    }
  });

  test("native registrations choose the launcher, independently of script and fixture names", async () => {
    const fixture = commandFixture({
      "package.json": JSON.stringify({
        private: true,
        bin: { serve: "./apps/demo/src/renamed.ts" },
        scripts: { preview: "bun tools/review/render.mjs" },
      }),
      "apps/demo/package.json": JSON.stringify({
        name: "@org/demo",
        bin: "./bin/run.js",
        oclif: { bin: "demo" },
      }),
      "apps/demo/bin/run.js": "",
      "apps/demo/src/renamed.ts": "",
      "apps/demo/test/fixture/package.json": JSON.stringify({ bin: "./absent" }),
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("directory registration covers immediate files including extensionless launchers", async () => {
    const fixture = commandFixture({
      "apps/demo/package.json": JSON.stringify({ directories: { bin: "./bin/" } }),
      "apps/demo/bin/tool": "",
      "apps/demo/bin/second.js": "",
      "apps/demo/bin/subdir/ignore": "",
    });
    expect((await checkFixture(fixture, {})).result).toMatchObject({ _tag: "Completed", ok: true });
    const outside = commandFixture({
      "package.json": JSON.stringify({ directories: { bin: "tools/review" } }),
      "tools/review/tool": "",
      "tools/review/.hidden": "",
      "tools/review/subdir/ignore": "",
    });
    const { result } = await checkFixture(outside, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues?.map(({ message }) => message)).toEqual([
      expect.stringContaining("tools/review/.hidden"),
      expect.stringContaining("tools/review/habitat.toml"),
      expect.stringContaining("tools/review/tool"),
    ]);
  });

  test("an admitted app cannot supply a cold declaration, fixture, generated output or nested tool", async () => {
    const fixture = commandFixture(
      {
        "apps/demo/package.json": JSON.stringify({
          bin: {
            cold: "cli.ts",
            proof: "test/fixture.ts",
            built: "dist/application.js",
            nested: "src/support/run.ts",
            gone: "src/absent.ts",
            traversal: "../demo/src/live.ts",
            live: "src/live.ts",
          },
        }),
        "apps/demo/cli.ts": "",
        "apps/demo/test/fixture.ts": "",
        "apps/demo/dist/application.js": "",
        "apps/demo/src/support/run.ts": "",
        "apps/demo/src/live.ts": "",
      },
      { "apps/demo/src/support": "review" }
    );
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({ _tag: "Completed", ok: false });
    if (result._tag !== "Completed") return;
    expect(result.placementIssues).toHaveLength(6);
    for (const target of [
      "cli.ts",
      "test/fixture.ts",
      "dist/application.js",
      "src/support/run.ts",
      "src/absent.ts",
      "../demo/src/live.ts",
    ]) {
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-command",
        path: "apps/demo/package.json",
        message: expect.stringContaining(target),
      });
    }
  });

  test("removing or replacing the app selection does not hide its registration", async () => {
    const manifest = "apps/demo/package.json";
    const files = {
      [manifest]: JSON.stringify({ bin: "src/main.ts" }),
      "apps/demo/src/main.ts": "",
    };
    const valid = commandFixture(files);
    const { ["apps/demo/habitat.toml"]: removed, ...withoutApp } = valid.files;
    expect(removed).toBeDefined();
    for (const fixture of [
      { ...valid, files: withoutApp },
      commandFixture(files, { "apps/demo": "review" }),
    ]) {
      const { result } = await checkFixture(fixture, {});
      expect(result).toMatchObject({ _tag: "Completed", ok: false });
      if (result._tag !== "Completed") return;
      expect(result.placementIssues).toContainEqual({
        code: "authority-package-command",
        path: manifest,
        message: expect.stringMatching(/apps\/demo\/src\/main\.ts.*app/u),
      });
    }
  });

  test("directory exclusions do not hide an executable named build, including a file link", async () => {
    const manifest = "apps/demo/package.json";
    const target = "apps/demo/bin/build";
    const valid = commandFixture({
      [manifest]: JSON.stringify({ bin: "./bin/build" }),
      [target]: "",
    });
    expect((await checkFixture(valid, {})).result).toMatchObject({ _tag: "Completed", ok: true });
    const linked = commandFixture({
      [manifest]: JSON.stringify({ directories: { bin: "bin" } }),
      "apps/demo/bin/other": "",
    });
    const { result } = await checkFixture(
      {
        ...linked,
        symlinks: [{ path: target, target: "file", targetPath: "apps/demo/bin/other" }],
      },
      {},
      undefined,
      () =>
        Effect.succeed({
          paths: [...defaultInventory(linked).paths, target].sort(textOrder),
          trackedNonFilePaths: [],
        })
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-package-command",
          path: manifest,
          message: expect.stringMatching(/bin\/build.*aliased/u),
        },
      ],
    });
  });

  test("a live ignored package in an unselected app slot cannot conceal its registration", async () => {
    const manifest = "apps/absent/package.json";
    const fixture = commandFixture({ [manifest]: JSON.stringify({ bin: "tool.ts" }) });
    const { result } = await checkFixture(fixture, {}, undefined, () =>
      Effect.succeed({
        paths: defaultInventory(fixture).paths.filter((path) => path !== manifest),
        trackedNonFilePaths: [],
      })
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-package-command",
          path: manifest,
          message: expect.stringContaining("Git-visible"),
        },
      ],
    });
  });

  test("a linked package is never read as a registration, even when Git records an ordinary file", async () => {
    const fixture = commandFixture({});
    const manifest = "package.json";
    const { result } = await checkFixture(
      {
        ...fixture,
        symlinks: [
          { path: manifest, target: "file", contents: JSON.stringify({ bin: "outside" }) },
        ],
      },
      {},
      undefined,
      () =>
        Effect.succeed({
          paths: [...defaultInventory(fixture).paths, manifest].sort(textOrder),
          trackedNonFilePaths: [],
        })
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        {
          code: "authority-package-command",
          path: manifest,
          message: expect.stringContaining("canonical"),
        },
      ],
    });
  });

  test("Bun selects an explicit bin before directories.bin and falls back when it is absent", async () => {
    const dirs = { bin: "tools/review" };
    for (const bin of ["apps/demo/src/main.ts", { serve: "apps/demo/src/main.ts" }, {}]) {
      const fixture = commandFixture({
        "package.json": JSON.stringify({ bin, directories: dirs }),
        "apps/demo/src/main.ts": "",
      });
      expect((await checkFixture(fixture, {})).result).toMatchObject({
        _tag: "Completed",
        ok: true,
      });
    }
    const invalid = commandFixture({
      "package.json": JSON.stringify({
        bin: { docs: "tools/review/render.mjs" },
        directories: { bin: "apps/demo/bin" },
      }),
      "apps/demo/bin/run": "",
      ...reviewTool(),
      "tools/review/render.mjs": "",
    });
    expect((await checkFixture(invalid, {})).result).toMatchObject({
      ok: false,
      placementIssues: [{ message: expect.stringContaining("tools/review/render.mjs") }],
    });
    for (const bin of [null, "", []]) {
      const fixture = commandFixture({
        "package.json": JSON.stringify({ bin, directories: dirs }),
      });
      expect((await checkFixture(fixture, {})).result).toMatchObject({
        ok: false,
        placementIssues: [{ message: expect.stringContaining("tools/review/habitat.toml") }],
      });
    }
  });

  test("unsafe paths or malformed command declarations require a package repair", async () => {
    for (const contents of [
      "{",
      JSON.stringify({ bin: { run: "/outside" } }),
      JSON.stringify({ bin: { run: null } }),
      JSON.stringify({ bin: "apps/demo/src/../other.ts" }),
      JSON.stringify({ bin: 1 }),
      JSON.stringify({ directories: { bin: "../apps/demo" } }),
    ]) {
      const { result } = await checkFixture(commandFixture({ "package.json": contents }), {});
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        placementIssues: [{ code: "authority-package-command", path: "package.json" }],
      });
    }
  });

  test("a nested repository owner cannot borrow the app role while a check of the app itself is valid", async () => {
    const nested = "apps/demo/src/maintenance";
    const overlay = JSON.stringify({
      schemaVersion: 2,
      ownerRoots: { demo: "apps/demo", maintenance: nested },
    });
    const clean = commandFixture({
      ".habitat/index.json": overlay,
      "package.json": JSON.stringify({ bin: { demo: "./apps/demo/src/host.ts" } }),
      "apps/demo/src/host.ts": "",
      [`${nested}/render.mjs`]: "",
    });
    expect((await checkFixture(clean, {})).result).toMatchObject({ _tag: "Completed", ok: true });
    const { result } = await checkFixture(
      {
        ...clean,
        files: {
          ...clean.files,
          "package.json": JSON.stringify({ bin: { docs: `${nested}/render.mjs` } }),
          [`${nested}/package.json`]: JSON.stringify({ bin: "render.mjs" }),
        },
      },
      {}
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [`${nested}/package.json`, "package.json"].map((path) => ({
        code: "authority-package-command",
        path,
        message: expect.stringMatching(/render\.mjs.*maintenance.*app/u),
      })),
    });
  });

  test("a local version of the expected kind cannot substitute for the packaged child", async () => {
    const child = "resources/mail/providers/disk";
    const fixture = placementFixture({ "resources/mail": "resource", [child]: "provider" });
    const manifest = `${child}/habitat.toml`;
    const local = ".habitat/blueprints/provider/versions/2";
    const original = fixture.files[manifest];
    if (!original) throw new Error("Missing child fixture");
    const files = {
      ...fixture.files,
      [manifest]: original.replace("blueprintVersion = 1", "blueprintVersion = 2"),
      [`${local}/blueprint.toml`]: blueprintToml("provider", [{ id: "local_rule" }]).replace(
        "version = 1",
        "version = 2"
      ),
      [`${local}/local_rule.md`]: "# local_rule\n\n```grit\nlocal_rule()\n```\n",
    };
    const { result } = await checkFixture({ ...fixture, files }, {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [{ path: child, message: expect.stringContaining("provider@2") }],
    });
    if (result._tag === "Completed") {
      expect(result.applications).toContainEqual(
        expect.objectContaining({ ruleId: "local_rule", status: "pass" })
      );
    }
  });

  test("rejects displaced, relabeled and nested production projects", async () => {
    const fixture = placementFixture({
      "resources/mail": "resource",
      "resources/mail/providers/disk": "provider",
      "tools/adapter": "provider",
      "services/search": "service",
      "services/search/index": "service",
      "services/substitute": "review",
    });
    const { result } = await checkFixture(fixture, {});
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        { path: "services/search/index", message: expect.stringContaining("namespace") },
        {
          path: "services/substitute",
          message: expect.stringContaining("service blueprint from the SDK"),
        },
        { path: "tools/adapter", message: expect.stringContaining("resources/*/providers/*") },
      ],
    });
  });

  test("a directory alias cannot hide a provider or change its manifest root", async () => {
    const child = "resources/mail/providers/disk";
    for (const selected of [false, true]) {
      const fixture = placementFixture({
        "resources/mail": "resource",
        ...(selected ? { [child]: "provider" } : {}),
      });
      const baseline = await checkFixture(fixture, {});
      const aliased = await checkFixture(
        {
          ...fixture,
          symlinks: [{ path: "alias", target: "directory", targetPath: child }],
        },
        {}
      );
      expect(aliased.result).toEqual(baseline.result);
      expect(aliased.result).toMatchObject({ _tag: "Completed", ok: selected });
    }
  });

  test("a tracked link replaced by live provider source still occupies its directory", async () => {
    const path = "resources/mail/providers/disk/index.ts";
    const fixture = placementFixture({ "resources/mail": "resource" });
    const { result } = await checkFixture(fixture, {}, undefined, () =>
      Effect.succeed({ paths: [path], trackedNonFilePaths: [path] })
    );
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      placementIssues: [
        { path: "resources/mail/providers/disk", code: "authority-project-placement" },
      ],
    });
  });

  test("requires both a live file and inventory evidence of an occupied child", async () => {
    const fixture = placementFixture({ "resources/mail": "resource" });
    const { result } = await checkFixture(fixture, {}, undefined, () =>
      Effect.succeed({
        paths: ["resources/mail/providers/old/index.ts", "resources/mail/providers/shared.ts"],
        trackedNonFilePaths: [],
      })
    );
    expect(result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("full checks still need inventory when no application is selected", async () => {
    const fixture = { files: {} };
    const empty = await checkFixture(fixture, {});
    expect(empty.result).toEqual({ _tag: "Completed", ok: true, applications: [] });
    const failed = await checkFixture(fixture, {}, undefined, () =>
      Effect.fail({
        _tag: "SourceInventoryFailure",
        reason: "CommandFailed",
        detail: "Git unavailable.",
      })
    );
    expect(failed.inventoryCalls).toHaveLength(1);
    expect(failed.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [],
      placementIssues: [
        {
          path: ".",
          code: "authority-placement-inventory",
          message: expect.stringContaining("Git unavailable."),
        },
      ],
    });
  });

  test("executes an admitted Grit asset from the selected policy package", async () => {
    const rule = { id: "package_rule" } satisfies RuleSpec;
    const { calls, result } = await checkFixture(
      {
        files: {
          [`${POLICY_PACK_ROOT}/${POLICY_PACK_BLUEPRINT_PATH}`]: blueprintToml("package", [rule]),
          [`${POLICY_PACK_ROOT}/${POLICY_PACK_PATTERN_PATH}`]:
            "# package_rule\n\n```grit\npackage_rule_from_selected_pack()\n```\n",
          "packages/example/habitat.toml": instanceToml(exampleInstance()),
        },
        policyPack: {
          manifest: JSON.stringify({
            protocolVersion: 2,
            blueprints: [{ id: "package", versions: [1], placement: { roots: ["packages/*"] } }],
          }),
        },
      },
      {}
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.programs).toEqual([
      { id: "application-0", program: "package_rule_from_selected_pack()" },
    ]);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [{ ruleId: "package_rule", status: "pass" }],
    });
  });

  test("batches same-subject Grit programs and attributes clean, enforced, and advisory findings", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "a_clean" }, { id: "b_enforced" }, { id: "c_advisory", lane: "advisory" }],
        },
      ],
      instances: [exampleInstance()],
    });
    const { calls, inventoryCalls, result } = await checkFixture(
      fixture,
      { selectors: { runner: "grit" } },
      (input) => {
        return Effect.succeed(
          evaluationResults(input, ({ program }) => {
            if (program.includes("a_clean")) return [];
            const ruleId = program.includes("b_enforced") ? "b_enforced" : "c_advisory";
            return [
              finding(`${input.subjects[0].absolutePath}/src/${ruleId}.ts`, `${ruleId} finding`),
            ];
          })
        );
      }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0]?.programs.map(({ program }) => program)).toEqual([
      "a_clean()",
      "b_enforced()",
      "c_advisory()",
    ]);
    expect(inventoryCalls).toEqual([]);
    expect(calls[0]?.subjects).toEqual([{ absolutePath: expect.any(String), kind: "directory" }]);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "a_clean",
          lane: "enforced",
          locked: false,
          status: "pass",
          disposition: { kind: "evaluated" },
          findings: [],
        },
        {
          ruleId: "b_enforced",
          lane: "enforced",
          status: "fail",
          disposition: { kind: "evaluated" },
          findings: [
            {
              path: "packages/example/src/b_enforced.ts",
              message: "b_enforced finding",
              severity: "error",
              baselined: false,
            },
          ],
        },
        {
          ruleId: "c_advisory",
          lane: "advisory",
          status: "advisory-findings",
          disposition: { kind: "evaluated" },
          findings: [
            {
              path: "packages/example/src/c_advisory.ts",
              message: "c_advisory finding",
              severity: "advisory",
            },
          ],
        },
      ],
    });
    if (result._tag === "Completed") {
      expect(result.applications.every((application) => application.locked === false)).toBe(true);
      expect(
        result.applications.every((application) =>
          application.findings.every((finding) => finding.baselined === false)
        )
      ).toBe(true);
      const enforced = result.applications[1];
      expect(enforced?.runner).toBe("grit");
      if (enforced?.runner === "grit") {
        expect(enforced.findings).toEqual([
          {
            path: "packages/example/src/b_enforced.ts",
            start: { line: 1, column: 1, offset: 0 },
            end: { line: 1, column: 2, offset: 1 },
            message: "b_enforced finding",
            severity: "error",
            baselined: false,
          },
        ]);
      }
    }
  });

  test("expands root patterns to sorted unique live regular files from the shared inventory", async () => {
    const authority = authorityFixture({
      packagedAt: "packages/*",
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "pattern_rule",
              rootRoles: [],
              rootPatterns: ["lib/**/*.ts", "src/**/*.ts"],
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const fixture: Fixture = {
      ...authority,
      files: {
        ...authority.files,
        "packages/example/src/.hidden/nested.ts": "export const nestedDotfile = true;\n",
        "packages/example/src/.root.ts": "export const rootDotfile = true;\n",
        "packages/example/src/a.ts": "export const a = true;\n",
        "packages/example/src/nested/b.ts": "export const b = true;\n",
        "packages/example/test/outside.ts": "export const outside = true;\n",
      },
      directories: ["packages/example/src/directory.ts"],
      symlinks: [
        { path: "packages/example/src/linked.ts", target: "file", contents: "linked\n" },
        { path: "packages/example/src/tracked-linked.ts", target: "file", contents: "linked\n" },
      ],
    };
    const inventoryPaths = [
      ...Object.keys(fixture.files),
      "packages/example/src/deleted.ts",
      "packages/example/src/directory.ts",
      "packages/example/src/linked.ts",
      "packages/example/src/tracked-linked.ts",
    ];

    const checked = await checkFixture(fixture, {}, undefined, () =>
      Effect.succeed({
        paths: [...new Set(inventoryPaths)].sort(textOrder),
        trackedNonFilePaths: ["packages/example/src/tracked-linked.ts"],
      })
    );

    expect(checked.inventoryCalls).toEqual([
      expect.objectContaining({ maxEntries: MAX_SOURCE_INVENTORY_ENTRIES }),
    ]);
    expect(
      checked.calls[0]?.subjects.map(({ absolutePath }) =>
        absolutePath.slice(absolutePath.indexOf("packages/example/"))
      )
    ).toEqual([
      "packages/example/src/.hidden/nested.ts",
      "packages/example/src/.root.ts",
      "packages/example/src/a.ts",
      "packages/example/src/nested/b.ts",
    ]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [{ ruleId: "pattern_rule", disposition: { kind: "evaluated" } }],
    });
  });

  test("includes an explicitly matched tracked generated path in root-pattern acquisition", async () => {
    const generatedPath = "packages/example/src/generated/derived.ts";
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "generated_rule",
              rootRoles: [],
              rootPatterns: ["src/generated/**/*.ts"],
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const checked = await checkFixture(
      {
        ...authority,
        files: {
          ...authority.files,
          [generatedPath]: "export const derived = true;\n",
        },
      },
      {}
    );

    expect(checked.calls).toHaveLength(1);
    expect(checked.calls[0]?.subjects).toEqual([
      { absolutePath: expect.stringContaining(generatedPath), kind: "file" },
    ]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [{ ruleId: "generated_rule", disposition: { kind: "evaluated" } }],
    });
  });

  test("does not let a terminal globstar consume its parent path", async () => {
    const parentPath = "packages/example/src";
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "terminal_globstar", rootRoles: [], rootPatterns: ["src/**"] }],
        },
      ],
      instances: [exampleInstance()],
    });
    const checked = await checkFixture(
      {
        ...authority,
        files: { ...authority.files, [parentPath]: "tracked parent file\n" },
      },
      {}
    );

    expect(checked.calls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "terminal_globstar",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining("produced no live regular files or direct subjects"),
          },
        },
      ],
    });
  });

  test("observes direct files without Git and isolates a failed inventory in a mixed batch", async () => {
    const fixture = boundedUnionFixture([]);
    const direct = { instance: "example-package", rule: "direct" };
    const owner = { owner: "@rawr/example" };
    const blueprint = ".habitat/blueprints/package/blueprint.toml";
    const pattern = ".habitat/blueprints/package/direct.md";
    await withFixture(
      fixture,
      async (client, recording, root) => {
        const [before] = await client.catalog.observe([direct]);
        expect(before).toMatch(/^[0-9a-f]{64}$/);
        expect(recording.inventory.calls).toEqual([]);
        const mixed = [{ rule: "bounded" }, owner, direct, { rule: "pattern" }];
        expect(await client.catalog.observe(mixed)).toEqual([null, null, before, null]);
        expect(recording.inventory.calls).toHaveLength(1);

        for (const file of [blueprint, pattern]) {
          const original = fixture.files[file];
          await writeFile(join(root, file), original + "\n");
          const [changed] = await client.catalog.observe([direct]);
          expect(changed).toMatch(/^[0-9a-f]{64}$/);
          expect(changed).not.toBe(before);
          await writeFile(join(root, file), original);
        }
        expect(await client.catalog.observe([direct])).toEqual([before]);
        expect(recording.inventory.calls).toHaveLength(1);
        expect(recording.calls).toEqual([]);
      },
      undefined,
      () =>
        Effect.fail({
          _tag: "SourceInventoryFailure",
          reason: "CommandFailed",
          detail: "Git unavailable",
        })
    );
  });

  test("follows a packaged rule's local instance rebind and the next edit to its direct file", async () => {
    const next = "packages/example/next.ts";
    const base = entryRootFixture([next], [{ id: "direct", rootRoles: ["entry"] }], "packages/*");
    const manifest = "packages/example/habitat.toml";
    const { [manifest]: contents, ...files } = base.files;
    const targetPath = "instance-target.toml";
    const fixture: Fixture = {
      ...base,
      files,
      symlinks: [{ path: manifest, target: "file", targetPath, contents }],
    };
    const selectors = [{ instance: "example-package", rule: "direct" }, { owner: "@rawr/example" }];
    await withFixture(fixture, async (client, recording, root) => {
      const observe = async () => {
        const keys = await client.catalog.observe(selectors);
        for (const key of keys) expect(key).toMatch(/^[0-9a-f]{64}$/);
        return keys;
      };
      const original = await observe();
      await writeFile(join(root, targetPath), contents + "\n");
      const edited = await observe();
      expect(edited[0]).not.toBe(original[0]);
      expect(edited[1]).not.toBe(original[1]);
      await writeFile(join(root, targetPath), contents.replace("entry.ts", "next.ts"));
      const bound = await observe();
      expect(bound[0]).not.toBe(original[0]);
      expect(bound[1]).not.toBe(original[1]);
      expect(await observe()).toEqual(bound);
      await writeFile(join(root, next), "forbidden();");
      const changed = await observe();
      expect(changed[0]).not.toBe(bound[0]);
      expect(changed[1]).not.toBe(bound[1]);
      await writeFile(join(root, targetPath), contents);
      expect(await observe()).toEqual(original);
      expect(recording.inventory.calls).toEqual([]);
      expect(recording.calls).toEqual([]);
    });
  });

  test("observes selected packaged declarations and assets independently of the install root", async () => {
    const base = entryRootFixture(
      [],
      [
        { id: "direct", rootRoles: ["entry"] },
        {
          id: "layout",
          runner: "structure",
          structureContents: defaultStructureToml() + 'forbidden = ["NOTICE.md"]\n',
        },
      ],
      "packages/*"
    );
    const declaration = `${POLICY_PACK_ROOT}/${POLICY_PACK_BLUEPRINT_PATH}`;
    const pattern = `${POLICY_PACK_ROOT}/dist/blueprints/package/direct.md`;
    const structure = `${POLICY_PACK_ROOT}/dist/blueprints/package/layout.structure.toml`;
    const selectors = [{ rule: "layout" }, { rule: "direct" }, { owner: "@rawr/example" }];
    const reads: string[] = [];
    const record = (file: string) => {
      const relative = [declaration, pattern, structure].find((name) => file.endsWith(join(name)));
      if (relative) reads.push(relative);
    };
    const fixture: Fixture = {
      ...base,
      clientFileSystem: (fs) =>
        FileSystem.makeNoop({
          ...fs,
          readFile: (file) => {
            record(file);
            return fs.readFile(file);
          },
          readFileString: (file, options) => {
            record(file);
            return fs.readFileString(file, options);
          },
        }),
    };
    const original = await withFixture(fixture, (client) => client.catalog.observe(selectors));
    expect(original).toHaveLength(selectors.length);
    for (const key of original) expect(key).toMatch(/^[0-9a-f]{64}$/);
    await withFixture(fixture, async (client, _recording, root) => {
      expect(await client.catalog.observe(selectors)).toEqual(original);
      const layout = () => client.catalog.check({ selectors: { rule: "layout" } });
      expect(await layout()).toMatchObject({ _tag: "Completed", ok: true });
      for (const [file, from, to, affected] of [
        [structure, "forbidden", "required", [0, 2]],
        [pattern, "direct()", "changed()", [1, 2]],
        [declaration, "layout found a violation.", "Layout changed.", [0, 1, 2]],
      ] as const) {
        const text = base.files[file];
        await writeFile(join(root, file), text.replace(from, to));
        reads.length = 0;
        const changed = await client.catalog.observe(selectors);
        expect(changed).toHaveLength(selectors.length);
        for (const [index, key] of changed.entries()) {
          expect(key).toMatch(/^[0-9a-f]{64}$/);
          if (affected.some((position) => position === index))
            expect(key).not.toBe(original[index]);
          else expect(key).toBe(original[index]);
        }
        expect(reads.sort()).toEqual([declaration, pattern, structure].sort());
        if (file === structure) {
          expect(await layout()).toMatchObject({
            ok: false,
            applications: [{ findings: [{ code: "missing-required-child" }] }],
          });
        }
        if (file === declaration) {
          expect(await layout()).toMatchObject({ applications: [{ message: to }] });
        }
        await writeFile(join(root, file), text);
        expect(await client.catalog.observe(selectors)).toEqual(original);
      }
    });
  });

  test("observes each selected application and path once per batch and isolates failures", async () => {
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            { id: "all_files", rootRoles: [], rootPatterns: ["src/**/*.ts"] },
            { id: "one_file", rootRoles: [], rootPatterns: ["src/a.ts"] },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const a = "packages/example/src/a.ts";
    const b = "packages/example/src/b.ts";
    const reads: string[] = [];
    let unreadable: string | undefined;
    let inspections = 0;
    const fixture: Fixture = {
      files: { ...authority.files, [a]: "a", [b]: "b" },
      clientFileSystem: (fs, path, root) =>
        FileSystem.makeNoop({
          ...fs,
          readLink: (file) => {
            if (path.relative(root, file) === a) inspections++;
            return fs.readLink(file);
          },
          readFile: (file) => {
            const relative = path.relative(root, file);
            if (relative === a || relative === b) reads.push(relative);
            if (relative === unreadable) return fs.readFile(path.join(root, "absent"));
            return fs.readFile(file);
          },
        }),
    };
    await withFixture(fixture, async (client, recording, root) => {
      const owner = { owner: "@rawr/example" };
      const focus = { instance: "example-package", rule: "one_file" };
      const all = { rule: "all_files" };
      const unknown = { owner: "absent" };
      expect(await client.catalog.observe([])).toEqual([]);
      expect(await client.catalog.observe([unknown])).toEqual([null]);
      expect(recording.inventory.calls).toHaveLength(0);
      const [first, sibling, fullRule, missing, repeated] = await client.catalog.observe([
        owner,
        focus,
        all,
        unknown,
        owner,
      ]);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(sibling).toMatch(/^[0-9a-f]{64}$/);
      expect(fullRule).toMatch(/^[0-9a-f]{64}$/);
      expect(missing).toBeNull();
      expect(repeated).toBe(first);
      expect(recording.inventory.calls).toHaveLength(1);
      expect(reads.sort()).toEqual([a, b]);
      // Both patterns inspect a, even though they share one read of its content.
      expect(inspections).toBe(2);
      expect(await client.catalog.observe([owner])).toEqual([first]);
      expect(await client.catalog.observe([focus])).toEqual([sibling]);
      expect(await client.catalog.observe([all])).toEqual([fullRule]);

      await writeFile(`${root}/${b}`, "c");
      const [stable, changed, changedRule] = await client.catalog.observe([focus, owner, all]);
      expect(stable).toBe(sibling);
      expect(changed).toMatch(/^[0-9a-f]{64}$/);
      expect(changed).not.toBe(first);
      expect(changedRule).toMatch(/^[0-9a-f]{64}$/);
      expect(changedRule).not.toBe(fullRule);
      unreadable = b;
      reads.length = 0;
      expect(await client.catalog.observe([owner, focus, all])).toEqual([null, sibling, null]);
      expect(reads.sort()).toEqual([a, b]);
      unreadable = a;
      reads.length = 0;
      expect(await client.catalog.observe([focus, all, owner])).toEqual([null, null, null]);
      expect(reads).toEqual([a]);
      unreadable = undefined;
      await writeFile(`${root}/${b}`, "b");
      expect(await client.catalog.observe([all, owner, focus])).toEqual([fullRule, first, sibling]);
      expect(recording.calls).toEqual([]);
    });
  });

  test("keeps a bare rule across instances and isolates uncertainty by selection", async () => {
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            { id: "source_rule", rootRoles: [], rootPatterns: ["src/*.ts"] },
            { id: "unsupported", acquisition: "apply-dry-run" },
          ],
        },
      ],
      instances: [
        exampleInstance(),
        exampleInstance({
          id: "other",
          ownerProject: "@rawr/other",
          projectPath: "packages/other",
        }),
      ],
    });
    const first = "packages/example/src/a.ts";
    const other = "packages/other/src/b.ts";
    const fixture = { files: { ...authority.files, [first]: "a", [other]: "b" } };
    const rule = { rule: "source_rule" };
    const focused = { ...rule, instance: "example-package" };
    const selectors = [rule, focused, { owner: "@rawr/example" }, { ...rule, instance: "other" }];
    let inventory: SourceInventoryResult | undefined = defaultInventory(fixture);
    await withFixture(
      fixture,
      async (client, recording) => {
        const before = await client.catalog.observe(selectors);
        expect(before).toEqual([expect.any(String), expect.any(String), null, expect.any(String)]);
        expect(before[0]).not.toBe(before[1]);
        // Change only Git membership. The bytes still exist on disk.
        inventory = { paths: [first], trackedNonFilePaths: [] };
        expect(await client.catalog.observe(selectors)).toEqual([null, before[1], null, null]);
        inventory = undefined;
        expect(await client.catalog.observe(selectors)).toEqual([null, null, null, null]);
        inventory = defaultInventory(fixture);
        expect(await client.catalog.observe(selectors)).toEqual(before);
        expect(recording.inventory.calls).toHaveLength(4);
        expect(recording.calls).toEqual([]);
      },
      undefined,
      () =>
        inventory
          ? Effect.succeed(inventory)
          : Effect.fail({
              _tag: "SourceInventoryFailure",
              reason: "CommandFailed",
              detail: "Git unavailable",
            })
    );
    await withFixture(
      { files: { ...fixture.files, "packages/example/habitat.toml": "invalid =" } },
      async (client, recording) => {
        expect(await client.catalog.observe(selectors)).toEqual([null, null, null, null]);
        expect(recording.inventory.calls).toHaveLength(0);
      }
    );
  });

  test("judges root-pattern emptiness on the final mixed acquisition union", async () => {
    const mixed = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "mixed_rule", rootPatterns: ["missing/**/*.ts"] }],
        },
      ],
      instances: [exampleInstance()],
    });
    const mixedResult = await checkFixture(mixed, {});

    expect(mixedResult.inventoryCalls).toHaveLength(1);
    expect(mixedResult.calls).toHaveLength(1);
    expect(mixedResult.calls[0]).not.toHaveProperty("workspaceRoot");
    expect(mixedResult.calls[0]?.subjects).toEqual([
      { absolutePath: expect.stringMatching(/\/packages\/example$/), kind: "directory" },
    ]);
    expect(mixedResult.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [{ ruleId: "mixed_rule", disposition: { kind: "evaluated" } }],
    });

    const patternsOnly = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "empty_rule",
              rootRoles: [],
              rootPatterns: ["missing/**/*.ts"],
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    for (const fixture of [mixed, patternsOnly]) {
      await withFixture(fixture, async (client, recording) => {
        expect(await client.catalog.observe([{ owner: "@rawr/example" }])).toEqual([null]);
        expect(recording.calls).toEqual([]);
      });
    }
    const emptyResult = await checkFixture(patternsOnly, {});

    expect(emptyResult.inventoryCalls).toHaveLength(1);
    expect(emptyResult.calls).toEqual([]);
    expect(emptyResult.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "empty_rule",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining("produced no live regular files or direct subjects"),
          },
        },
      ],
    });
  });

  test("bounds root-pattern inventory qualification before filesystem probes", async () => {
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "bounded_candidates",
              rootRoles: [],
              rootPatterns: ["src/**/*.ts"],
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const candidates = Array.from(
      { length: MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS + 1 },
      (_, index) => `packages/example/src/candidate-${String(index).padStart(3, "0")}.ts`
    );
    let candidateProbeCalls = 0;
    const checked = await checkFixture(
      {
        ...authority,
        clientFileSystem: (fileSystem, _path, workspaceRoot) =>
          FileSystem.makeNoop({
            ...fileSystem,
            readLink: (candidate) => {
              if (candidate.startsWith(`${workspaceRoot}/packages/example/src/`)) {
                candidateProbeCalls += 1;
              }
              return fileSystem.readLink(candidate);
            },
          }),
      },
      {},
      undefined,
      () =>
        Effect.succeed({
          paths: [...Object.keys(authority.files), ...candidates].sort(textOrder),
          trackedNonFilePaths: [],
        })
    );

    expect(candidateProbeCalls).toBe(0);
    expect(checked.calls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          status: "error",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining(
              `more than ${MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS} inventory paths`
            ),
          },
        },
      ],
    });
  });

  test("keeps a root-pattern union with a direct directory in one absolute batch", async () => {
    const { files } = authorityFixture({
      blueprints: [{ id: "package", rules: [{ id: "mixed", rootPatterns: ["src/**/*.ts"] }] }],
      instances: [exampleInstance()],
    });
    const selectors = { rule: "mixed" };
    const file = "packages/example/src/selected.ts";
    await withFixture(
      { files: { ...files, [file]: "export {};" } },
      async (client, recording, root) => {
        const result = await client.catalog.check({ selectors });
        expect(result).toMatchObject({ _tag: "Completed", ok: true });
        expect(recording.calls).toHaveLength(1);
        expect(recording.calls[0]).not.toHaveProperty("workspaceRoot");
        expect(recording.calls[0].subjects).toEqual([
          { absolutePath: join(root, "packages/example"), kind: "directory" },
          { absolutePath: join(root, file), kind: "file" },
        ]);
        expect(await client.catalog.observe([selectors])).toEqual([null]);
      }
    );

    // 200 scoped names at 128 units apiece would fit. Charging the absolute
    // checkout prefix on every file puts the same selection over budget.
    const many = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [
        `packages/example/src/${index}`.padEnd(120, "x") + ".ts",
        "export {};",
      ])
    );
    await withFixture({ files: { ...files, ...many } }, async (client, recording) => {
      const result = await client.catalog.check({ selectors });
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [
          {
            disposition: {
              kind: "failed",
              reason: "SetupFailed",
              detail: expect.stringContaining("28672 UTF-16 code-unit"),
            },
          },
        ],
      });
      expect(await client.catalog.observe([selectors])).toEqual([null]);
      expect(recording.calls).toEqual([]);
    });
  });

  test("separates a directory and an explicit file at the same absolute path", async () => {
    const projectPath = "scripts/habitat/covered/changed.ts";
    const direct = authorityFixture({
      blueprints: [{ id: "package", rules: [{ id: "direct" }] }],
      instances: [exampleInstance({ projectPath })],
    });
    let absolutePath = "";
    await withFixture(
      { files: { ...compatibilityFixture().files, ...direct.files } },
      async (client, recording, root) => {
        absolutePath = join(root, projectPath);
        const result = await client.catalog.check({ selectors: { runner: "grit" } });
        expect(result).toMatchObject({ _tag: "Completed", ok: true });
        expect(recording.calls).toHaveLength(2);
        expect(recording.calls).toContainEqual({
          programs: [expect.objectContaining({ program: "direct()" })],
          subjects: [{ absolutePath, kind: "directory" }],
        });
        expect(recording.calls).toContainEqual({
          programs: [expect.objectContaining({ program: "legacy_grit()" })],
          subjects: [{ absolutePath, kind: "file" }],
        });
      },
      undefined,
      () =>
        Effect.promise(async () => {
          // The direct root was admitted before compatibility coverage reads the inventory.
          await rename(absolutePath, absolutePath + ".old");
          await writeFile(absolutePath, "export {};");
          return { paths: [projectPath], trackedNonFilePaths: [] };
        })
    );
  });

  test("separates direct and scoped batches over the same absolute file", async () => {
    await withFixture(boundedUnionFixture([]), async (client, recording, root) => {
      const result = await client.catalog.check({ selectors: { runner: "grit" } });
      expect(result).toMatchObject({ _tag: "Completed", ok: true });
      expect(recording.calls).toHaveLength(2);
      const [bounded, direct] = recording.calls;
      expect(bounded.workspaceRoot).toBe(root);
      expect(bounded.programs.map(({ program }) => program)).toEqual(["bounded()", "pattern()"]);
      expect(direct).not.toHaveProperty("workspaceRoot");
      expect(direct.programs.map(({ program }) => program)).toEqual(["direct()"]);
      expect(bounded.subjects).toEqual(direct.subjects);
      expect(direct.subjects).toEqual([
        { absolutePath: join(root, "packages/example/entry.ts"), kind: "file" },
      ]);
    });
  });

  test("admits 256 distinct mixed subjects and refuses the 257th before evaluation", async () => {
    const files = Array.from({ length: 256 }, (_, index) => `packages/example/src/${index}.ts`);
    // entry.ts is both a direct subject and a pattern match. Count it once.
    expect(MAX_ROOT_PATTERN_ACQUISITION_SUBJECTS).toBe(256);
    await checkBoundedUnion(files.slice(0, 255));
    await checkBoundedUnion(files, "more than 256 final subjects");
  });

  test.skipIf(process.platform === "win32")(
    "admits 28,672 quoted UTF-16 units and refuses one more at the same subject count",
    async () => {
      // w/packages/example/entry.ts costs 30. Each other name includes w/, two quotes
      // and a separator. An embedded quote costs one extra unit and 🐾 occupies two.
      const files = Array.from(
        { length: 222 },
        (_, index) => `packages/example/src/${index}`.padEnd(120, "x") + ".ts"
      );
      const last = 'packages/example/src/space "🐾'.padEnd(217, "x");
      expect(MAX_ROOT_PATTERN_ACQUISITION_COMMAND_LINE_UNITS).toBe(30 + 222 * 128 + 226);
      await checkBoundedUnion([...files, `${last}.ts`]);
      await checkBoundedUnion([...files, `${last}x.ts`], "28672 UTF-16 code-unit");
    }
  );

  test("bounds the final root-pattern command-line contribution", async () => {
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "bounded_argv",
              rootRoles: [],
              rootPatterns: ["src/**/*.ts"],
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const matchedFiles = Object.fromEntries(
      Array.from({ length: 200 }, (_, index) => [
        `packages/example/src/argv-${String(index).padStart(3, "0")}-${"x".repeat(120)}.ts`,
        "export {};\n",
      ])
    );
    const checked = await checkFixture(
      {
        ...authority,
        files: { ...authority.files, ...matchedFiles },
      },
      {}
    );

    expect(checked.calls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          status: "error",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining(
              `${MAX_ROOT_PATTERN_ACQUISITION_COMMAND_LINE_UNITS} UTF-16 code-unit`
            ),
          },
        },
      ],
    });
  });

  test("completes an empty catalog successfully without evaluating anything", async () => {
    const { calls, result } = await checkFixture({ files: {} }, {});
    const knownEmptyRunner = await checkFixture({ files: {} }, { selectors: { runner: "grit" } });

    expect(result).toEqual({ _tag: "Completed", ok: true, applications: [] });
    expect(calls).toEqual([]);
    expect(knownEmptyRunner.result).toEqual({
      _tag: "Completed",
      ok: true,
      applications: [],
    });
    expect(knownEmptyRunner.calls).toEqual([]);
  });

  test("turns a typed evaluator failure into a completed application error", async () => {
    const { calls, result } = await checkFixture(singleGritFixture(), {}, () =>
      Effect.fail({
        _tag: "RuleEvaluationFailure",
        reason: "ExecutionFailed",
        detail: "Evaluator could not complete the program.",
      })
    );

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "package_rule",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "ExecutionFailed",
            detail: "Evaluator could not complete the program.",
          },
          findings: [],
        },
      ],
    });
  });

  test("fans one typed batch failure out to every member and continues with other subject groups", async () => {
    const fixture = authorityFixture({
      blueprints: [{ id: "package", rules: [{ id: "a_rule" }, { id: "b_rule" }] }],
      instances: [
        exampleInstance({
          id: "alpha",
          ownerProject: "@rawr/alpha",
          projectPath: "packages/alpha",
        }),
        exampleInstance({
          id: "beta",
          ownerProject: "@rawr/beta",
          projectPath: "packages/beta",
        }),
      ],
    });
    const { calls, result } = await checkFixture(fixture, {}, (input) =>
      input.subjects[0]?.absolutePath.includes("/packages/alpha") === true
        ? Effect.fail({
            _tag: "RuleEvaluationFailure",
            reason: "ExecutionFailed",
            detail: "The alpha batch failed.",
          })
        : Effect.succeed(evaluationResults(input, () => []))
    );

    expect(calls).toHaveLength(2);
    expect(calls.map(({ programs }) => programs.map(({ program }) => program))).toEqual([
      ["a_rule()", "b_rule()"],
      ["a_rule()", "b_rule()"],
    ]);
    expect(
      calls.map(({ subjects }) =>
        subjects[0]?.absolutePath.includes("/packages/alpha") ? "alpha" : "beta"
      )
    ).toEqual(["alpha", "beta"]);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "a_rule",
          instanceId: "alpha",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "ExecutionFailed",
            detail: "The alpha batch failed.",
          },
        },
        { ruleId: "a_rule", instanceId: "beta", status: "pass" },
        {
          ruleId: "b_rule",
          instanceId: "alpha",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "ExecutionFailed",
            detail: "The alpha batch failed.",
          },
        },
        { ruleId: "b_rule", instanceId: "beta", status: "pass" },
      ],
    });
  });

  test("rejects missing, duplicate, and out-of-order batch results without misattribution", async () => {
    const fixture = authorityFixture({
      blueprints: [{ id: "package", rules: [{ id: "a_rule" }, { id: "b_rule" }] }],
      instances: [exampleInstance()],
    });
    const cases = [
      {
        detail: "program results for 2 requested programs",
        result: (input: RuleEvaluationRequest): RuleEvaluationResult => ({
          results: [{ programId: input.programs[0]?.id ?? "missing", findings: [] }],
        }),
      },
      {
        detail: "duplicate program result identities",
        result: (input: RuleEvaluationRequest): RuleEvaluationResult => ({
          results: [
            { programId: input.programs[0]?.id ?? "duplicate", findings: [] },
            { programId: input.programs[0]?.id ?? "duplicate", findings: [] },
          ],
        }),
      },
      {
        detail: "preserve requested program result order and identity",
        result: (input: RuleEvaluationRequest): RuleEvaluationResult => ({
          results: [...input.programs].reverse().map(({ id }) => ({ programId: id, findings: [] })),
        }),
      },
    ] as const;

    for (const mismatch of cases) {
      const checked = await checkFixture(fixture, {}, (input) =>
        Effect.succeed(mismatch.result(input))
      );
      expect(checked.calls).toHaveLength(1);
      expect(checked.result).toMatchObject({
        _tag: "Completed",
        ok: false,
        applications: [
          {
            status: "error",
            disposition: {
              kind: "failed",
              reason: "InvalidOutput",
              detail: expect.stringContaining(mismatch.detail),
            },
          },
          {
            status: "error",
            disposition: {
              kind: "failed",
              reason: "InvalidOutput",
              detail: expect.stringContaining(mismatch.detail),
            },
          },
        ],
      });
    }
  });

  test("propagates evaluator defects and interruptions", async () => {
    await expect(
      checkFixture(singleGritFixture(), {}, () =>
        Effect.die(new Error("Evaluator defect must remain a defect."))
      )
    ).rejects.toBeDefined();
    await expect(
      checkFixture(singleGritFixture(), {}, () => Effect.interrupt)
    ).rejects.toBeDefined();
  });

  test("separates distinct subject roots while preserving stable application order", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "a_rule" }, { id: "z_rule" }],
        },
      ],
      instances: [
        exampleInstance({
          id: "zeta",
          ownerProject: "@rawr/zeta",
          projectPath: "packages/zeta",
        }),
        exampleInstance({
          id: "alpha",
          ownerProject: "@rawr/alpha",
          projectPath: "packages/alpha",
        }),
      ],
    });

    await withFixture(fixture, async (client, recording) => {
      const input = { selectors: { rules: ["z_rule", "a_rule"] } } satisfies CheckInput;
      const first = await client.catalog.check(input);
      const second = await client.catalog.check(input);
      const identities = first._tag === "Completed" ? first.applications.map(applicationKey) : [];

      expect(second).toEqual(first);
      expect(identities).toEqual([
        "a_rule:alpha:@rawr/alpha",
        "a_rule:zeta:@rawr/zeta",
        "z_rule:alpha:@rawr/alpha",
        "z_rule:zeta:@rawr/zeta",
      ]);
      expect(recording.calls).toHaveLength(4);
      expect(recording.calls.slice(0, 2)).toEqual(recording.calls.slice(2));
      expect(
        recording.calls.slice(0, 2).map((call) => call.programs.map(({ program }) => program))
      ).toEqual([
        ["a_rule()", "z_rule()"],
        ["a_rule()", "z_rule()"],
      ]);
      expect(
        recording.calls
          .slice(0, 2)
          .map((call) =>
            call.subjects[0]?.absolutePath.includes("/packages/alpha") ? "alpha" : "zeta"
          )
      ).toEqual(["alpha", "zeta"]);
    });
  });

  test("intersects exact instance, rule, and runner selectors before evaluation", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "a_rule" }, { id: "b_rule" }],
        },
      ],
      instances: [
        exampleInstance({
          id: "alpha",
          ownerProject: "@rawr/alpha",
          projectPath: "packages/alpha",
        }),
        exampleInstance({
          id: "beta",
          ownerProject: "@rawr/beta",
          projectPath: "packages/beta",
        }),
      ],
    });
    const { calls, result } = await checkFixture(fixture, {
      selectors: {
        instance: "beta",
        rule: "b_rule",
        runner: "grit",
      },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.programs.map(({ program }) => program)).toEqual(["b_rule()"]);
    expect(calls[0]?.subjects[0]?.absolutePath.endsWith("/packages/beta")).toBe(true);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        { ownerProject: "@rawr/beta", instanceId: "beta", ruleId: "b_rule", runner: "grit" },
      ],
    });
  });

  test("evaluates only applications owned by the selected project", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "a_rule" }, { id: "b_rule" }],
        },
      ],
      instances: [
        exampleInstance({
          id: "alpha",
          ownerProject: "@rawr/alpha",
          projectPath: "packages/alpha",
        }),
        exampleInstance({
          id: "beta",
          ownerProject: "@rawr/beta",
          projectPath: "packages/beta",
        }),
      ],
    });
    const { calls, result } = await checkFixture(fixture, {
      selectors: { owner: "@rawr/beta" },
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.programs.map(({ program }) => program)).toEqual(["a_rule()", "b_rule()"]);
    expect(
      calls.every(({ subjects }) => subjects[0]?.absolutePath.endsWith("/packages/beta"))
    ).toBe(true);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        { ownerProject: "@rawr/beta", instanceId: "beta", ruleId: "a_rule" },
        { ownerProject: "@rawr/beta", instanceId: "beta", ruleId: "b_rule" },
      ],
    });
  });

  test("version 1 keeps closed literal directories independent of coverage", async () => {
    const fixture = compatibilityFixture({ coverageMatches: false });
    const structure = ".habitat/legacy/legacy_structure/structure.toml";
    const contents = `schemaVersion = 1
scopes = [
  { name = "present", root = "scripts/habitat/shape", kind = "directory", mode = "closed" },
  { name = "again", root = "scripts/habitat/shape", kind = "directory", mode = "closed" },
  { name = "optional", root = "apps/draft!", kind = "directory", mode = "closed", allowEmpty = true },
  { name = "missing", root = "absent", kind = "directory", mode = "closed" },
  { name = "workspace", root = ".", kind = "directory", mode = "closed" },
  { name = "pattern", root = "apps/*/src", kind = "directory", mode = "closed" },
  { name = "negative", root = "!ignored", kind = "directory", mode = "closed" },
  { name = "open", root = "tools", kind = "directory", mode = "open" },
  { name = "file", root = "readme.md", kind = "file", mode = "closed" },
]
`;
    await withFixture(
      { files: { ...fixture.files, [structure]: contents } },
      async (client, recording) => {
        const result = await client.catalog.resolve({});
        expect(result._tag).toBe("Resolved");
        if (result._tag !== "Resolved") return;
        const [grit, local] = result.catalog.compatibility.rules;
        expect(grit.runner).not.toHaveProperty("literalInputPaths");
        expect(local.ruleId).toBe("legacy_structure");
        expect(local.coveragePatterns).toEqual(["scripts/habitat/**/*.tsx"]);
        expect(local.runner).toHaveProperty("literalInputPaths", [
          ".",
          "absent",
          "apps/draft!",
          "scripts/habitat/shape",
        ]);
        expect(recording.inventory.calls).toEqual([]);
        expect(recording.calls).toEqual([]);
      }
    );
  });

  test("open inputs track literal children and the roots whose presence can change independently", async () => {
    await expectOpenInputs(
      `
  { kind = "directory", mode = "open", name = "mandatory", root = "apps/draft!", required = ["v1.2+@.ts", "*.md"], forbidden = ["undesired", "!ignored"], allowed = ["extra"] },
  { kind = "directory", mode = "open", name = "again", root = "apps/draft!", required = ["v1.2+@.ts"] },
  { kind = "directory", mode = "open", name = "optional", root = "draft", allowEmpty = true, required = ["fixtures"], forbidden = ["tmp"] },
  { kind = "directory", mode = "open", name = "forbidden-only", root = "last", forbidden = ["tmp"] },
  { kind = "directory", mode = "open", name = "mixed", root = "mixed", required = ["*.md"], forbidden = ["tmp"] },
  { kind = "directory", mode = "open", name = "workspace", root = ".", required = ["AGENTS.md"] },
  { kind = "directory", mode = "open", name = "optional-workspace", root = ".", allowEmpty = true, required = [".config"] },
  { kind = "directory", mode = "open", name = "workspace-forbidden", root = ".", forbidden = ["temp"] },
`,
      [
        ".config",
        "AGENTS.md",
        "apps/draft!/undesired",
        "apps/draft!/v1.2+@.ts",
        "draft",
        "last",
        "mixed",
        "temp",
      ]
    );
  });

  test("open patterns and allow lists alone add no input, even for optional roots", async () => {
    await expectOpenInputs(
      `
  { kind = "directory", mode = "open", name = "patterns", root = "test", allowEmpty = true, required = ["*.ts", "a?", "[ab]", "{x,y}", "{*}", "{{*}}", "@(a|b)"], forbidden = ["!ignored", '"quoted"'] },
  { kind = "directory", mode = "open", name = "pattern-root", root = "apps/*", required = ["readme"] },
  { kind = "directory", mode = "open", name = "braces", root = "apps/{{*}}", forbidden = ["tmp"] },
  { kind = "directory", mode = "open", name = "negative", root = "!apps", required = ["readme"] },
  { kind = "directory", mode = "open", name = "allowed", root = "src", allowed = ["readme"] },
`,
      []
    );
  });

  test("open inputs validate joined paths without rejecting the rule or losing siblings", async () => {
    const root = "a".repeat(4_094);
    await expectOpenInputs(
      `
  { kind = "directory", mode = "open", name = "limit", root = "${root}", required = ["x", "xx"], forbidden = ["yy"] },
  { kind = "directory", mode = "open", name = "drive", root = "C:", required = ["x"] },
  { kind = "directory", mode = "open", name = "unusable", root = "D:", allowEmpty = true, forbidden = ["x"] },
  { kind = "directory", mode = "open", name = "fallback", root = "${"b".repeat(4_094)}", required = ["xx"], forbidden = ["y"] },
`,
      [`${root}/x`, "b".repeat(4_094)]
    );
  });

  test("open private members do not become inputs alongside closed and open structure scopes", async () => {
    const fixture = privateFixture({
      ...nestedApplication,
      scope:
        nestedApplication.scope +
        `
[[scopes]]
name = "workspace"
root = "."
kind = "directory"
mode = "open"
required = ["AGENTS.md"]
`,
    });
    await withFixture(fixture, async (client, recording) => {
      const result = await client.catalog.resolve({});
      expect(result._tag).toBe("Resolved");
      if (result._tag !== "Resolved") return;
      expect(result.catalog.compatibility.rules[0]?.runner).toHaveProperty("literalInputPaths", [
        "AGENTS.md",
        "tools/doc",
      ]);
      expect(recording.inventory.calls).toEqual([]);
    });
  });

  test("failed admission preserves diagnostics and unrelated directory inputs", async () => {
    const structure = ".habitat/legacy/legacy_structure/structure.toml";
    const fixture = repositoryFixture(compatibilityFixture().files);
    for (const reason of ["StructureInvalid", "StructureReadFailed"]) {
      const original = fixture.files[structure] + '\nrequired = ["fixtures"]\n';
      const contents =
        reason === "StructureInvalid"
          ? original.replace("optional-empty", "closed-shape")
          : original;
      await withFixture(
        {
          ...fixture,
          files: { ...fixture.files, [structure]: contents },
          clientFileSystem: (fs, path, root) =>
            FileSystem.makeNoop({
              ...fs,
              readFileString: (file, options) =>
                reason === "StructureReadFailed" && path.relative(root, file) === structure
                  ? fs.readFileString(path.join(root, "missing"))
                  : fs.readFileString(file, options),
            }),
        },
        async (client, recording) => {
          const result = await client.catalog.resolve({});
          expect(result._tag).toBe("Resolved");
          if (result._tag !== "Resolved") return;
          const rules = result.catalog.compatibility.rules;
          expect(rules.find((rule) => rule.ruleId === "docs_structure")?.runner).toHaveProperty(
            "literalInputPaths",
            ["tools/doc"]
          );
          const failed = rules.find((rule) => rule.ruleId === "legacy_structure");
          expect(failed?.runner.name).toBe("habitat");
          expect(failed?.runner).not.toHaveProperty("literalInputPaths");
          const checked = await client.catalog.check({ selectors: { rule: "legacy_structure" } });
          expect(checked).toMatchObject({
            _tag: "Completed",
            applications: [{ status: "error", disposition: { kind: "failed", reason } }],
          });
          expect(recording.inventory.calls).toEqual([]);
          expect(await client.catalog.observe([{ rule: "legacy_structure" }])).toEqual([null]);
          expect(recording.calls).toEqual([]);
        }
      );
    }
  });

  test("executes compatibility Grit coverage and version 1 structure through one check", async () => {
    const checked = await checkFixture(compatibilityFixture(), {}, (input) =>
      Effect.succeed(
        evaluationResults(input, () => [
          finding(
            input.subjects.find(({ absolutePath }) => absolutePath.endsWith("/covered/child.ts"))
              ?.absolutePath ?? "",
            "compatibility finding"
          ),
        ])
      )
    );

    expect(checked.calls).toHaveLength(1);
    expect(checked.calls[0]?.programs.map(({ program }) => program)).toEqual(["legacy_grit()"]);
    expect(checked.calls[0]).not.toHaveProperty("workspaceRoot");
    expect(checked.calls[0]?.subjects.every(({ kind }) => kind === "file")).toBe(true);
    expect(
      checked.calls[0]?.subjects.map(({ absolutePath }) =>
        absolutePath.slice(absolutePath.indexOf("scripts/habitat/"))
      )
    ).toEqual([
      "scripts/habitat/.codex/hooks.json",
      "scripts/habitat/covered/child.ts",
      "scripts/habitat/exact.ts",
    ]);
    expect(
      checked.calls[0]?.subjects.some(({ absolutePath }) => absolutePath.includes("node_modules"))
    ).toBe(false);
    expect(checked.inventoryCalls).toHaveLength(1);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ownerProject: "habitat",
          instanceId: null,
          ruleId: "legacy_grit",
          runner: "grit",
          lane: "enforced",
          locked: true,
          status: "fail",
          disposition: { kind: "evaluated" },
          findings: [
            {
              path: "scripts/habitat/covered/child.ts",
              message: "compatibility finding",
              severity: "error",
              baselined: false,
            },
          ],
        },
        {
          ownerProject: "habitat",
          instanceId: null,
          ruleId: "legacy_structure",
          runner: "habitat",
          lane: "enforced",
          locked: true,
          status: "fail",
          disposition: { kind: "evaluated" },
          findings: [
            {
              code: "missing-required-child",
              path: "scripts/habitat/shape",
            },
            {
              code: "forbidden-child",
              path: "scripts/habitat/shape/forbidden.ts",
            },
            {
              code: "unexpected-child",
              path: "scripts/habitat/shape/unexpected.ts",
            },
          ],
        },
      ],
    });
  });

  test("excludes filesystem-present compatibility matches absent from source inventory", async () => {
    const fixture = compatibilityFixture();
    const omittedPath = "scripts/habitat/covered/child.ts";
    const checked = await checkFixture(
      fixture,
      { selectors: { rule: "legacy_grit" } },
      undefined,
      () =>
        Effect.succeed({
          ...defaultInventory(fixture),
          paths: defaultInventory(fixture).paths.filter((candidate) => candidate !== omittedPath),
        })
    );

    expect(checked.inventoryCalls).toHaveLength(1);
    expect(
      checked.calls[0]?.subjects.map(({ absolutePath }) =>
        absolutePath.slice(absolutePath.indexOf("scripts/habitat/"))
      )
    ).toEqual(["scripts/habitat/.codex/hooks.json", "scripts/habitat/exact.ts"]);
    expect(
      checked.calls[0]?.subjects.some(({ absolutePath }) => absolutePath.endsWith(omittedPath))
    ).toBe(false);
  });

  test("keeps compatibility wildcards out of hidden directories while admitting explicit dot paths", async () => {
    const hiddenPath = "scripts/habitat/.hidden/hidden.ts";
    const fixture = compatibilityFixture();
    const checked = await checkFixture(
      { ...fixture, files: { ...fixture.files, [hiddenPath]: "export const hidden = true;\n" } },
      { selectors: { rule: "legacy_grit" } }
    );

    const subjects = checked.calls[0]?.subjects ?? [];
    expect(
      subjects.some(({ absolutePath }) =>
        absolutePath.endsWith("scripts/habitat/.codex/hooks.json")
      )
    ).toBe(true);
    expect(subjects.some(({ absolutePath }) => absolutePath.endsWith(hiddenPath))).toBe(false);
  });

  test("prunes stale compatibility descendants when realPath or stat reports ENOTDIR", async () => {
    const ancestorPath = "scripts/habitat/covered/ancestor.ts";
    const stalePath = `${ancestorPath}/stale.ts`;
    const base = compatibilityFixture();

    for (const failingMethod of ["realPath", "stat"] as const) {
      const fixture = {
        ...base,
        files: { ...base.files, [ancestorPath]: "export const ancestor = true;\n" },
        clientFileSystem: (fileSystem, _path, workspaceRoot) => {
          const staleAbsolutePath = `${workspaceRoot}/${stalePath}`;
          return FileSystem.makeNoop({
            ...fileSystem,
            realPath: (candidate) => {
              if (candidate !== staleAbsolutePath) return fileSystem.realPath(candidate);
              return failingMethod === "realPath"
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "realPath",
                      pathOrDescriptor: candidate,
                      cause: { code: "ENOTDIR" },
                    })
                  )
                : fileSystem
                    .realPath(workspaceRoot)
                    .pipe(Effect.map((canonicalRoot) => `${canonicalRoot}/${stalePath}`));
            },
            stat: (candidate) =>
              candidate.endsWith(`/${stalePath}`)
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "stat",
                      pathOrDescriptor: candidate,
                      cause: { code: "ENOTDIR" },
                    })
                  )
                : fileSystem.stat(candidate),
          });
        },
      } satisfies Fixture;
      const checked = await checkFixture(
        fixture,
        { selectors: { rule: "legacy_grit" } },
        undefined,
        () =>
          Effect.succeed({
            paths: [...defaultInventory(fixture).paths, stalePath].sort(textOrder),
            trackedNonFilePaths: [],
          })
      );

      expect(checked.calls).toHaveLength(1);
      expect(
        checked.calls[0]?.subjects.some(({ absolutePath }) => absolutePath.endsWith(ancestorPath))
      ).toBe(true);
      expect(
        checked.calls[0]?.subjects.some(({ absolutePath }) => absolutePath.endsWith(stalePath))
      ).toBe(false);
    }
  });

  test("limits filesystem globs to authority discovery during compatibility Grit acquisition", async () => {
    const fixture = compatibilityFixture();
    const unexpectedGlobs: unknown[] = [];
    let authorityGlobCalls = 0;
    const checked = await checkFixture(
      {
        ...fixture,
        files: {
          ...fixture.files,
          ".habitat/vendor/predecessor/rule.json": "invalid JSON",
        },
        clientFileSystem: (fileSystem, _path, workspaceRoot) =>
          FileSystem.makeNoop({
            ...fileSystem,
            glob: (input, options) => {
              if (
                options?.root === workspaceRoot &&
                Array.isArray(input) &&
                input.length > 0 &&
                input.every(
                  (part: unknown, index) =>
                    typeof part === "string" && part.startsWith(index === 0 ? ".habitat/" : "!")
                )
              ) {
                authorityGlobCalls += 1;
              } else {
                unexpectedGlobs.push({ input, options });
              }
              return fileSystem.glob(input, options);
            },
          }),
      },
      { selectors: { rule: "legacy_grit" } }
    );

    expect(unexpectedGlobs).toEqual([]);
    expect(authorityGlobCalls).toBe(3);
    expect(checked.inventoryCalls).toHaveLength(1);
    expect(checked.calls).toHaveLength(1);
    expect(checked.result).toMatchObject({ _tag: "Completed" });
  });

  test("excludes ignored repository directories from compatibility Grit subjects and findings", async () => {
    const fixture = compatibilityFixture();
    const gritRoot = ".habitat/legacy/legacy_grit";
    const encodedRule = fixture.files[`${gritRoot}/rule.json`];
    if (encodedRule === undefined) throw new Error("Compatibility fixture has no Grit rule.");
    const rule = JSON.parse(encodedRule) as Record<string, unknown>;
    const coverage = (rule.pathCoverage as Array<Record<string, unknown>>)[0];
    const patterns = coverage?.patterns;
    if (!Array.isArray(patterns)) throw new Error("Compatibility fixture has no path coverage.");
    const ignoredSegments: readonly string[] = [
      ".git",
      ".nx",
      ".semantica",
      ".turbo",
      ".venv",
      "build",
      "coverage",
      "dist",
      "generated",
      "node_modules",
      "vendor",
    ];
    const ignoredPaths = ignoredSegments.map(
      (segment) => `scripts/habitat/covered/${segment}/predecessor.ts`
    );
    const checked = await checkFixture(
      {
        ...fixture,
        files: {
          ...fixture.files,
          [`${gritRoot}/rule.json`]: JSON.stringify({
            ...rule,
            pathCoverage: [{ ...coverage, patterns: [...patterns, ...ignoredPaths] }],
          }),
          ...Object.fromEntries(
            ignoredPaths.map((subject) => [subject, "export const predecessor = true;\n"])
          ),
        },
      },
      { selectors: { rule: "legacy_grit" } },
      (input) =>
        Effect.succeed(
          evaluationResults(input, () =>
            input.subjects.map(({ absolutePath }) => finding(absolutePath, "admitted subject"))
          )
        )
    );

    expect(checked.calls).toHaveLength(1);
    const subjects =
      checked.calls[0]?.subjects.map(({ absolutePath }) =>
        absolutePath.slice(absolutePath.indexOf("scripts/habitat/"))
      ) ?? [];
    expect(subjects).toEqual([
      "scripts/habitat/.codex/hooks.json",
      "scripts/habitat/covered/child.ts",
      "scripts/habitat/exact.ts",
    ]);
    expect(
      subjects.some((subject) =>
        subject.split("/").some((segment) => ignoredSegments.includes(segment))
      )
    ).toBe(false);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          ruleId: "legacy_grit",
          findings: subjects.map((subject) => ({ path: subject })),
        },
      ],
    });
  });

  test("keeps compatibility rules with one declared root in separate final-subject batches", async () => {
    const fixture = compatibilityFixture();
    const gritRoot = ".habitat/legacy/legacy_grit";
    const peerRoot = ".habitat/legacy/legacy_peer";
    const encodedRule = fixture.files[`${gritRoot}/rule.json`];
    if (encodedRule === undefined) throw new Error("Compatibility fixture has no Grit rule.");
    const rule = JSON.parse(encodedRule) as Record<string, unknown>;
    const runner = rule.runner as Record<string, unknown>;
    const sameRootAcquisition = { kind: "check", roots: ["scripts/habitat"] };
    const distinctCoverageFixture: Fixture = {
      ...fixture,
      files: {
        ...fixture.files,
        [`${gritRoot}/rule.json`]: JSON.stringify({
          ...rule,
          pathCoverage: [{ kind: "exact-path", patterns: ["scripts/habitat/covered/**/*.ts"] }],
          runner: { ...runner, acquisition: sameRootAcquisition },
        }),
        [`${peerRoot}/rule.json`]: JSON.stringify({
          ...rule,
          id: "legacy_peer",
          title: "Require legacy_peer",
          message: "legacy_peer found a violation.",
          pathCoverage: [{ kind: "exact-path", patterns: ["scripts/habitat/exact.ts"] }],
          supportFiles: { baseline: `${peerRoot}/baseline.json` },
          runner: {
            ...runner,
            files: { pattern: `${peerRoot}/pattern.md` },
            patternName: "legacy_peer",
            acquisition: sameRootAcquisition,
          },
        }),
        [`${peerRoot}/baseline.json`]: "[]",
        [`${peerRoot}/pattern.md`]: "# legacy_peer\n\n```grit\nlegacy_peer()\n```\n",
      },
    };

    const checked = await checkFixture(distinctCoverageFixture, {
      selectors: { runner: "grit" },
    });

    expect(checked.calls).toHaveLength(2);
    expect(checked.calls.map(({ programs }) => programs.map(({ program }) => program))).toEqual([
      ["legacy_grit()"],
      ["legacy_peer()"],
    ]);
    expect(
      checked.calls.map(({ subjects }) =>
        subjects.map(({ absolutePath }) =>
          absolutePath.slice(absolutePath.indexOf("scripts/habitat/"))
        )
      )
    ).toEqual([["scripts/habitat/covered/child.ts"], ["scripts/habitat/exact.ts"]]);
    expect(checked.inventoryCalls).toHaveLength(1);
  });

  test("refuses compatibility Grit subjects selected through symbolic links", async () => {
    const fixture = compatibilityFixture({
      symlinks: [
        {
          path: "scripts/habitat/covered/linked.ts",
          target: "file",
          contents: "export const linked = true;\n",
        },
      ],
    });
    const checked = await checkFixture(
      fixture,
      { selectors: { rule: "legacy_grit" } },
      undefined,
      () =>
        Effect.succeed({
          paths: [...defaultInventory(fixture).paths, "scripts/habitat/covered/linked.ts"].sort(
            textOrder
          ),
          trackedNonFilePaths: [],
        })
    );

    expect(checked.calls).toEqual([]);
    expect(checked.inventoryCalls).toHaveLength(1);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ownerProject: "habitat",
          instanceId: null,
          ruleId: "legacy_grit",
          runner: "grit",
          lane: "enforced",
          locked: true,
          status: "error",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining("symbolic link"),
          },
          findings: [],
        },
      ],
    });
  });

  test("refuses compatibility acquisition symlinks before no-match completion", async () => {
    const checked = await checkFixture(
      compatibilityFixture({
        coverageMatches: false,
        acquisitionRoots: ["scripts/habitat/linked-root"],
        symlinks: [
          {
            path: "scripts/habitat/linked-root",
            target: "directory",
            targetPath: "scripts/habitat/real-root",
          },
        ],
      }),
      { selectors: { rule: "legacy_grit" } }
    );

    expect(checked.calls).toEqual([]);
    expect(checked.inventoryCalls).toHaveLength(1);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          instanceId: null,
          ruleId: "legacy_grit",
          locked: true,
          status: "error",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining("acquisition root"),
          },
        },
      ],
    });
  });

  test("prunes tracked non-files and live non-file compatibility candidates", async () => {
    const linkedPath = "scripts/habitat/covered/tracked-linked.ts";
    const directoryPath = "scripts/habitat/covered/directory.ts";
    const fixture = {
      ...compatibilityFixture({
        symlinks: [{ path: linkedPath, target: "file" }],
      }),
      directories: [directoryPath],
    } satisfies Fixture;
    const checked = await checkFixture(
      fixture,
      { selectors: { rule: "legacy_grit" } },
      undefined,
      () =>
        Effect.succeed({
          paths: [...defaultInventory(fixture).paths, directoryPath, linkedPath].sort(textOrder),
          trackedNonFilePaths: [linkedPath],
        })
    );

    expect(checked.inventoryCalls).toHaveLength(1);
    expect(checked.calls).toHaveLength(1);
    expect(
      checked.calls[0]?.subjects.some(
        ({ absolutePath }) =>
          absolutePath.endsWith(linkedPath) || absolutePath.endsWith(directoryPath)
      )
    ).toBe(false);
  });

  test("treats an empty compatibility inventory as not applicable", async () => {
    const checked = await checkFixture(
      compatibilityFixture(),
      { selectors: { rule: "legacy_grit" } },
      undefined,
      () => Effect.succeed({ paths: [], trackedNonFilePaths: [] })
    );

    expect(checked.inventoryCalls).toHaveLength(1);
    expect(checked.calls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        {
          ruleId: "legacy_grit",
          disposition: { kind: "not-applicable", reason: "no-matched-acquisition-roots" },
        },
      ],
    });
  });

  test("observes linked declarations and shared assets even when no subjects match", async () => {
    const base = compatibilityFixture({ coverageMatches: false });
    const dir = ".habitat/legacy/legacy_grit";
    const manifest = dir + "/rule.json";
    const pattern = dir + "/pattern.md";
    const baseline = dir + "/baseline.json";
    const structure = ".habitat/legacy/legacy_structure/structure.toml";
    const { [manifest]: rule, [pattern]: program, ...files } = base.files;
    const peer = rule.replace('"id":"legacy_grit"', '"id":"legacy_peer"');
    let denied = false;
    let patternReads = 0;
    let baselineReads = 0;
    const fixture: Fixture = {
      files: { ...files, ".habitat/legacy/legacy_peer/rule.json": peer },
      symlinks: [
        { path: manifest, target: "file", targetPath: "rule-target.json", contents: rule },
        { path: pattern, target: "file", targetPath: "pattern-target.md", contents: program },
      ],
      clientFileSystem: (fs, path, root) =>
        FileSystem.makeNoop({
          ...fs,
          readFileString: (file, options) => {
            if (file.endsWith(baseline)) baselineReads++;
            return fs.readFileString(file, options);
          },
          readFile: (file) => {
            if (path.relative(root, file) === pattern) {
              patternReads++;
              if (denied) return fs.readFile(path.join(root, "missing"));
            }
            return fs.readFile(file);
          },
        }),
    };
    await withFixture(fixture, async (client, recording, root) => {
      const observe = () =>
        client.catalog.observe([
          { rule: "legacy_grit" },
          { rule: "legacy_peer" },
          { rule: "legacy_structure" },
          { owner: "habitat" },
        ]);
      const before = await observe();
      for (const key of before) expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(patternReads).toBe(1);
      expect(baselineReads).toBe(1);
      for (const [file, original, replacement, affected] of [
        ["rule-target.json", rule, rule.replace("found a violation", "changed diagnostic"), [0, 3]],
        ["pattern-target.md", program, program.replace("legacy_grit()", "other()"), [0, 1, 3]],
        [baseline, "[]", "[ ]", [0, 1, 3]],
        [structure, files[structure], files[structure].replace("missing.ts", "other.ts"), [2, 3]],
      ] as const) {
        await writeFile(join(root, file), replacement);
        const changed = await observe();
        for (const [index, key] of changed.entries()) {
          expect(key).toMatch(/^[0-9a-f]{64}$/);
          if (affected.some((position) => position === index)) expect(key).not.toBe(before[index]);
          else expect(key).toBe(before[index]);
        }
        await writeFile(join(root, file), original);
      }
      denied = true;
      patternReads = 0;
      expect(await observe()).toEqual([null, null, before[2], null]);
      expect(patternReads).toBe(1);
      denied = false;
      expect(await observe()).toEqual(before);
      expect(recording.calls).toEqual([]);
    });
  });

  test("keeps compatibility selection instance-free and no-match evaluation inert", async () => {
    const fixture = compatibilityFixture({ coverageMatches: false });
    await withFixture(fixture, async (client, recording, root) => {
      const grit = { rule: "legacy_grit" };
      const owner = { owner: "habitat" };
      const [key, before] = await client.catalog.observe([grit, owner]);
      expect(recording.inventory.calls).toHaveLength(1);
      expect(key).toMatch(/^[0-9a-f]{64}$/);
      expect(before).toMatch(/^[0-9a-f]{64}$/);
      await unlink(`${root}/scripts/habitat/shape/forbidden.ts`);
      const [after, same] = await client.catalog.observe([owner, grit]);
      expect(after).toMatch(/^[0-9a-f]{64}$/);
      expect(after).not.toBe(before);
      expect(same).toBe(key);
      expect(recording.calls).toEqual([]);
    });
    const noMatch = await checkFixture(fixture, {
      selectors: { owner: "habitat", rule: "legacy_grit", runner: "grit" },
    });
    const wrongNamespace = await checkFixture(fixture, {
      selectors: { instance: "legacy_grit" },
    });

    expect(noMatch.calls).toEqual([]);
    expect(noMatch.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        {
          instanceId: null,
          locked: true,
          ruleId: "legacy_grit",
          status: "pass",
          disposition: {
            kind: "not-applicable",
            reason: "no-matched-acquisition-roots",
          },
          findings: [],
        },
      ],
    });
    expect(wrongNamespace.calls).toEqual([]);
    expect(wrongNamespace.result).toMatchObject({
      _tag: "SelectionRejected",
      issues: [
        {
          code: "selector-wrong-namespace",
          selector: "instance:legacy_grit",
        },
      ],
    });

    const v3 = singleGritFixture();
    const mixed = await checkFixture(
      { files: { ...fixture.files, ...v3.files } },
      { selectors: { instance: "example-package" } }
    );
    expect(mixed.calls).toHaveLength(1);
    expect(mixed.calls[0]?.programs.map(({ program }) => program)).toEqual(["package_rule()"]);
    expect(mixed.result).toMatchObject({
      _tag: "Completed",
      applications: [{ instanceId: "example-package", ruleId: "package_rule", locked: false }],
    });
  });

  test("rejects unknown, wrong-namespace, and empty selections without evaluation", async () => {
    const splitFixture = authorityFixture({
      blueprints: [
        { id: "alpha", rules: [{ id: "alpha_rule" }] },
        { id: "beta", rules: [{ id: "beta_rule" }] },
      ],
      instances: [
        exampleInstance({
          id: "alpha",
          ownerProject: "@rawr/alpha",
          blueprint: "alpha",
          projectPath: "packages/alpha",
        }),
        exampleInstance({
          id: "beta",
          ownerProject: "@rawr/beta",
          blueprint: "beta",
          projectPath: "packages/beta",
        }),
      ],
    });

    const unknown = await checkFixture(splitFixture, {
      selectors: {
        owner: "@rawr/missing",
        instance: "missing_instance",
        rule: "missing_rule",
        runner: "missing",
      },
    });
    expect(unknown.calls).toEqual([]);
    expect(unknown.result).toMatchObject({
      _tag: "SelectionRejected",
      issues: [
        { code: "selector-unknown", selector: "owner:@rawr/missing" },
        { code: "selector-unknown", selector: "instance:missing_instance" },
        { code: "selector-unknown", selector: "rule:missing_rule" },
        { code: "selector-unknown", selector: "runner:missing" },
      ],
    });

    const wrongNamespace = await checkFixture(splitFixture, {
      selectors: { instance: "alpha_rule" },
    });
    expect(wrongNamespace.calls).toEqual([]);
    expect(wrongNamespace.result).toMatchObject({
      _tag: "SelectionRejected",
      issues: [
        {
          code: "selector-wrong-namespace",
          selector: "instance:alpha_rule",
        },
      ],
    });

    const empty = await checkFixture(splitFixture, {
      selectors: { owner: "@rawr/alpha", rule: "beta_rule", runner: "grit" },
    });
    expect(empty.calls).toEqual([]);
    expect(empty.result).toMatchObject({
      _tag: "SelectionRejected",
      issues: [{ code: "selector-empty", selector: "selectors" }],
    });
  });

  test("unions the singular and repeated rule selectors", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "alpha_rule" }, { id: "beta_rule" }],
        },
      ],
      instances: [exampleInstance()],
    });
    const selected = await checkFixture(fixture, {
      selectors: { rule: "alpha_rule", rules: ["beta_rule", "alpha_rule"] },
    });

    expect(selected.calls).toHaveLength(1);
    expect(selected.calls[0]?.programs.map(({ program }) => program)).toEqual([
      "alpha_rule()",
      "beta_rule()",
    ]);
    expect(selected.result).toMatchObject({ _tag: "Completed", ok: true });
  });

  test("short-circuits a rejected catalog before evaluation", async () => {
    const { calls, result } = await checkFixture(
      {
        files: { ".habitat/blueprints/broken/blueprint.toml": "not = [valid" },
      },
      {}
    );

    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      _tag: "CatalogRejected",
      issues: [
        {
          code: "authority-toml-invalid",
          path: ".habitat/blueprints/broken/blueprint.toml",
        },
      ],
    });
  });

  test("evaluates native structure semantics with stable path-only findings", async () => {
    let workspaceRoot = "";
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "package_structure",
              runner: "structure",
              structureContents: `schemaVersion = 2

[[scopes]]
name = "missing-root"
rootRole = "project"
relativePath = "missing.ts"
kind = "file"
mode = "open"

[[scopes]]
name = "wrong-kind"
rootRole = "project"
relativePath = "actual.txt"
kind = "directory"
mode = "open"

[[scopes]]
name = "closed-project"
rootRole = "project"
relativePath = "."
kind = "directory"
mode = "closed"
required = ["habitat.toml", "missing.txt"]
allowed = ["actual.txt", "forbidden.txt"]
forbidden = ["forbidden.txt"]
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const expanded: Fixture = {
      ...fixture,
      onWorkspaceRoot: (root) => {
        workspaceRoot = root;
      },
      files: {
        ...fixture.files,
        "packages/example/actual.txt": "actual\n",
        "packages/example/forbidden.txt": "forbidden\n",
        "packages/example/unexpected.txt": "unexpected\n",
      },
    };
    const { calls, inventoryCalls, result } = await checkFixture(expanded, {});

    expect(calls).toEqual([]);
    expect(inventoryCalls).toEqual([
      { root: workspaceRoot, maxEntries: MAX_SOURCE_INVENTORY_ENTRIES },
    ]);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          runner: "habitat",
          status: "fail",
          disposition: { kind: "evaluated" },
          findings: [
            { code: "root-missing", path: "packages/example/missing.ts" },
            { code: "wrong-root-kind", path: "packages/example/actual.txt" },
            { code: "missing-required-child", path: "packages/example" },
            { code: "forbidden-child", path: "packages/example/forbidden.txt" },
            { code: "unexpected-child", path: "packages/example/unexpected.txt" },
          ],
        },
      ],
    });
    if (result._tag === "Completed") {
      const structure = result.applications[0];
      expect(structure?.runner).toBe("habitat");
      if (structure?.runner === "habitat") {
        for (const finding of structure.findings) {
          expect(Object.keys(finding).sort()).toEqual([
            "baselined",
            "code",
            "message",
            "path",
            "severity",
          ]);
        }
        expect(structure.findings.every((finding) => finding.baselined === false)).toBe(true);
      }
    }
  });

  test("package version 4 admits optional regular LICENSE and NOTICE files only", async () => {
    const instance = exampleInstance();
    const root = instance.projectPath;
    const license = `${root}/LICENSE`;
    const notice = `${root}/NOTICE`;

    async function shell(version: 3 | 4): Promise<Record<string, string>> {
      const member = `package/versions/${version}`;
      const packet = `${POLICY_PACK_ROOT}/dist/blueprints/${member}`;
      const source = new URL(`../../../../../../.habitat/blueprints/${member}/`, import.meta.url);
      return {
        [`${packet}/blueprint.toml`]: await Bun.file(new URL("blueprint.toml", source)).text(),
        [`${packet}/structure.toml`]: await Bun.file(new URL("structure.toml", source)).text(),
        [`${root}/habitat.toml`]: instanceToml(instance).replace(
          "blueprintVersion = 1",
          `blueprintVersion = ${version}`
        ),
        [`${root}/project.json`]: "{}",
        [`${root}/package.json`]: "{}",
        [`${root}/tsconfig.json`]: "{}",
        [`${root}/src/index.ts`]: "export {};",
        [`${root}/README.md`]: "# Example",
      };
    }

    async function check(
      version: 3 | 4,
      fixture: Fixture,
      findings: { code: string; path: string }[],
      extraPaths: string[] = []
    ) {
      const manifest = JSON.stringify({
        protocolVersion: 2,
        blueprints: [{ id: "package", versions: [version], placement: { roots: ["packages/*"] } }],
      });
      const { result } = await checkFixture(
        { ...fixture, policyPack: { manifest } },
        {},
        undefined,
        () =>
          Effect.succeed({
            paths: [...Object.keys(fixture.files), ...extraPaths].sort(textOrder),
            trackedNonFilePaths: [],
          })
      );
      expect(result).toMatchObject({
        _tag: "Completed",
        ok: findings.length === 0,
        applications: [
          {
            ruleId: `package_v${version}_structure`,
            runner: "habitat",
            disposition: { kind: "evaluated" },
            status: findings.length ? "fail" : "pass",
            findings,
          },
        ],
      });
    }

    const both = { [license]: "Terms", [notice]: "Attribution" };
    await check(3, { files: { ...(await shell(3)), ...both } }, [
      { code: "unexpected-child", path: license },
      { code: "unexpected-child", path: notice },
    ]);

    const files = await shell(4);
    const additions: Fixture["files"][] = [
      {},
      { [license]: "Terms" },
      { [notice]: "Attribution" },
      both,
    ];
    for (const entries of additions) {
      await check(4, { files: { ...files, ...entries } }, []);
    }
    for (const path of [license, notice]) {
      const wrongKind = [{ code: "wrong-root-kind", path }];
      // A deleted tracked child keeps the now-empty directory in the Git inventory.
      await check(4, { files, directories: [path] }, wrongKind, [`${path}/deleted`]);
      await check(4, { files: { ...files, [`${path}/child`]: "" } }, wrongKind);
      await check(4, { files, symlinks: [{ path, target: "file" }] }, wrongKind, [path]);
    }
    const sibling = `${root}/LICENSE.md`;
    await check(4, { files: { ...files, ...both, [sibling]: "" } }, [
      { code: "unexpected-child", path: sibling },
    ]);
    delete files[`${root}/tsconfig.json`];
    await check(4, { files: { ...files, ...both } }, [
      { code: "missing-required-child", path: root },
    ]);
  });

  test("enforces the selected service blueprint as a closed file-kind topology", async () => {
    const structureContents = await Bun.file(
      new URL("../../../../../../.habitat/blueprints/service/structure.toml", import.meta.url)
    ).text();
    const valid = await checkFixture(serviceStructureFixture(structureContents), {});

    expect(valid.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        {
          ruleId: "service_v1_structure",
          runner: "habitat",
          status: "pass",
          findings: [],
        },
      ],
    });

    const violations = [
      {
        file: "packages/example/src/service/db/state.ts",
        code: "unexpected-child",
        path: "packages/example/src/service/db/state.ts",
      },
      ...["generated.ts", "helpers.ts", "index.ts"].map((name) => ({
        file: `packages/example/src/service/db/schema/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/src/service/db/schema/${name}`,
      })),
      ...["helpers.ts", "index.ts", "provider.ts"].map((name) => ({
        file: `packages/example/src/service/db/stores/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/src/service/db/stores/${name}`,
      })),
      {
        file: "packages/example/src/service/middleware/index.ts",
        code: "forbidden-child",
        path: "packages/example/src/service/middleware/index.ts",
      },
      ...["greet.test.ts", "greet.typecheck.ts"].map((name) => ({
        file: `packages/example/src/service/modules/greeting/contract/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/src/service/modules/greeting/contract/${name}`,
      })),
      ...["authorization.spec.ts", "authorization.typecheck.ts"].map((name) => ({
        file: `packages/example/src/service/modules/greeting/middleware/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/src/service/modules/greeting/middleware/${name}`,
      })),
      ...["greet.spec.ts", "greet.typecheck.ts"].map((name) => ({
        file: `packages/example/src/service/modules/greeting/model/dto/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/src/service/modules/greeting/model/dto/${name}`,
      })),
      {
        file: "packages/example/src/service/modules/greeting/router/index.ts",
        code: "forbidden-child",
        path: "packages/example/src/service/modules/greeting/router/index.ts",
      },
      ...["retention.test.ts", "retention.typecheck.ts"].map((name) => ({
        file: `packages/example/src/service/model/policy/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/src/service/model/policy/${name}`,
      })),
      ...["fixture.spec.ts", "fixture.typecheck.ts"].map((name) => ({
        file: `packages/example/test/support/modules/greeting/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/test/support/modules/greeting/${name}`,
      })),
      ...["fixture.test.ts", "fixture.typecheck.ts"].map((name) => ({
        file: `packages/example/test/support/service/${name}`,
        code: "forbidden-child" as const,
        path: `packages/example/test/support/service/${name}`,
      })),
    ] as const;
    const forbidden = await checkFixture(
      serviceStructureFixture(structureContents, {
        extraFiles: {
          ...Object.fromEntries(violations.map(({ file }) => [file, "export {};\n"])),
          "packages/example/test/mechanics/client/client.test.ts": "export {};\n",
          "packages/example/src/service/modules/greeting/middleware/index.ts": "export {};\n",
          "packages/example/src/service/modules/greeting/model/dto/index.ts": "export {};\n",
          "packages/example/src/service/model/policy/index.ts": "export {};\n",
        },
      }),
      {}
    );
    expect(forbidden.result).toMatchObject({ _tag: "Completed", ok: false });
    if (forbidden.result._tag === "Completed") {
      const application = forbidden.result.applications[0];
      expect(application?.runner).toBe("habitat");
      if (application?.runner === "habitat") {
        expect(
          application.findings
            .map(({ code, path }) => ({ code, path }))
            .sort((left, right) => textOrder(left.path, right.path))
        ).toEqual(
          violations
            .map(({ code, path }) => ({ code, path }))
            .sort((left, right) => textOrder(left.path, right.path))
        );
      }
    }

    const wrongKind = await checkFixture(
      serviceStructureFixture(structureContents, {
        omitFiles: [
          "packages/example/package.json",
          "packages/example/src/client.ts",
          "packages/example/src/service/modules/greeting/router/greet.ts",
        ],
        extraFiles: {
          "packages/example/package.json/escape.ts": "export {};\n",
          "packages/example/src/client.ts/escape.ts": "export {};\n",
          "packages/example/src/service/modules/greeting/router/greet.ts/escape.ts": "export {};\n",
        },
      }),
      {}
    );
    expect(wrongKind.result).toMatchObject({ _tag: "Completed", ok: false });
    if (wrongKind.result._tag === "Completed") {
      const application = wrongKind.result.applications[0];
      expect(application?.runner).toBe("habitat");
      if (application?.runner === "habitat") {
        expect(
          application.findings
            .map(({ code, path }) => ({ code, path }))
            .sort((left, right) => textOrder(left.path, right.path))
        ).toEqual(
          [
            { code: "wrong-root-kind" as const, path: "packages/example/package.json" },
            { code: "wrong-root-kind" as const, path: "packages/example/src/client.ts" },
            {
              code: "wrong-root-kind" as const,
              path: "packages/example/src/service/modules/greeting/router/greet.ts",
            },
          ].sort((left, right) => textOrder(left.path, right.path))
        );
      }
    }
  });

  test("does not observe inventory for invalid or wholly unbound structure applications", async () => {
    const invalid = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "invalid_structure",
              runner: "structure",
              structureContents: "schemaVersion = 1\nscopes = []\n",
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const invalidResult = await checkFixture(invalid, { selectors: { runner: "habitat" } });
    expect(invalidResult.inventoryCalls).toEqual([]);
    expect(invalidResult.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          runner: "habitat",
          status: "error",
          disposition: { kind: "failed", reason: "StructureInvalid" },
        },
      ],
    });

    const unboundResult = await checkFixture(optionalUnboundStructureFixture(), {
      selectors: { runner: "habitat" },
    });
    expect(unboundResult.inventoryCalls).toEqual([]);
    expect(unboundResult.result).toMatchObject({
      _tag: "Completed",
      ok: true,
      applications: [
        {
          runner: "habitat",
          status: "pass",
          disposition: { kind: "evaluated" },
          findings: [],
        },
      ],
    });
  });

  test("rejects malformed structure globs before inventory", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "invalid_glob",
              runner: "structure",
              structureContents: defaultStructureToml().replace(
                'relativePath = "."',
                'relativePath = "[broken"'
              ),
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });

    const checked = await checkFixture(fixture, { selectors: { runner: "habitat" } });

    expect(checked.inventoryCalls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          status: "error",
          disposition: {
            kind: "failed",
            reason: "StructureInvalid",
            detail: expect.stringContaining("safe, valid root-relative path or glob"),
          },
        },
      ],
    });
  });

  test("rejects duplicate structure scope names before inventory", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "duplicate_scopes",
              runner: "structure",
              structureContents: `${defaultStructureToml()}
[[scopes]]
name = "project"
rootRole = "project"
relativePath = "src"
kind = "directory"
mode = "open"
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });

    const checked = await checkFixture(fixture, { selectors: { runner: "habitat" } });

    expect(checked.inventoryCalls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          status: "error",
          disposition: {
            kind: "failed",
            reason: "StructureInvalid",
            detail: "Expected unique structure scope names",
          },
        },
      ],
    });
  });

  test("rejects duplicate compatibility structure scope names before inventory", async () => {
    const fixture = compatibilityFixture();
    const checked = await checkFixture(
      {
        ...fixture,
        files: {
          ...fixture.files,
          ".habitat/legacy/legacy_structure/structure.toml": `schemaVersion = 1

[[scopes]]
name = "duplicate"
root = "scripts/habitat/shape"
kind = "directory"
mode = "open"

[[scopes]]
name = "duplicate"
root = "scripts/habitat/other"
kind = "directory"
mode = "open"
`,
        },
      },
      { selectors: { rule: "legacy_structure" } }
    );

    expect(checked.inventoryCalls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          ruleId: "legacy_structure",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "StructureInvalid",
            detail: "Expected unique compatibility structure scope names",
          },
        },
      ],
    });
  });

  test("rejects an unknown structure root role before inventory", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "unknown_role",
              runner: "structure",
              structureContents: defaultStructureToml().replace(
                'rootRole = "project"',
                'rootRole = "missing"'
              ),
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const checked = await checkFixture(fixture, { selectors: { runner: "habitat" } });
    expect(checked.inventoryCalls).toEqual([]);
    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          disposition: {
            kind: "failed",
            reason: "StructureInvalid",
            detail: expect.stringContaining('unknown root role "missing"'),
          },
        },
      ],
    });
  });

  test("observes structure membership and live kinds without hashing file contents", async () => {
    const authority = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            { id: "leaf_structure", runner: "structure", structureContents: leafStructureToml() },
            {
              id: "closed_project",
              runner: "structure",
              structureContents: `schemaVersion = 2
[[scopes]]
name = "project"
rootRole = "project"
relativePath = "."
kind = "directory"
mode = "closed"
allowed = ["habitat.toml", "leaf.ts"]
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const leaf = "packages/example/leaf.ts";
    const extra = "packages/example/extra.ts";
    const fixture = { files: { ...authority.files, [leaf]: "a", [extra]: "b" } };
    let inventory: SourceInventoryResult = { paths: [leaf], trackedNonFilePaths: [] };
    await withFixture(
      fixture,
      async (client, recording, root) => {
        const owner = { owner: "@rawr/example" };
        const focus = { instance: "example-package", rule: "leaf_structure" };
        const [first, sibling] = await client.catalog.observe([owner, focus]);
        expect(first).toMatch(/^[0-9a-f]{64}$/);
        expect(recording.inventory.calls).toHaveLength(1);
        expect(sibling).toMatch(/^[0-9a-f]{64}$/);
        await writeFile(`${root}/${leaf}`, "updated");
        expect(await client.catalog.observe([owner, focus])).toEqual([first, sibling]);
        inventory = { paths: [extra, leaf], trackedNonFilePaths: [] };
        const [expanded, same] = await client.catalog.observe([owner, focus]);
        expect(expanded).toMatch(/^[0-9a-f]{64}$/);
        expect(expanded).not.toBe(first);
        expect(same).toBe(sibling);
        inventory = { paths: [leaf], trackedNonFilePaths: [leaf] };
        const [nonFile] = await client.catalog.observe([focus]);
        expect(nonFile).toMatch(/^[0-9a-f]{64}$/);
        expect(nonFile).not.toBe(sibling);
        inventory = { paths: [leaf], trackedNonFilePaths: [] };
        await unlink(`${root}/${leaf}`);
        const [missing] = await client.catalog.observe([focus]);
        expect(missing).toMatch(/^[0-9a-f]{64}$/);
        expect(missing).not.toBe(sibling);
        await writeFile(`${root}/${leaf}`, "restored");
        expect(await client.catalog.observe([owner, focus])).toEqual([first, sibling]);
        expect(recording.calls).toEqual([]);
      },
      undefined,
      () => Effect.succeed(inventory)
    );
  });

  test("uses fresh inventory and observations per invocation across exact structure application identities", async () => {
    const observedPaths: string[] = [];
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "alpha_structure",
              runner: "structure",
              structureContents: leafStructureToml(),
            },
            {
              id: "beta_structure",
              runner: "structure",
              structureContents: leafStructureToml(),
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const expanded: Fixture = {
      ...fixture,
      files: { ...fixture.files, "packages/example/leaf.ts": "export {};\n" },
      clientFileSystem: (fileSystem, path, workspaceRoot) => {
        const leafPath = path.join(workspaceRoot, "packages/example/leaf.ts");
        return FileSystem.makeNoop({
          ...fileSystem,
          readLink: (candidate) => {
            if (candidate !== leafPath) return fileSystem.readLink(candidate);
            observedPaths.push(path.relative(workspaceRoot, candidate));
            return observedPaths.length === 1
              ? fileSystem.readLink(candidate)
              : Effect.fail(
                  PlatformError.systemError({
                    _tag: "NotFound",
                    module: "FileSystem",
                    method: "readLink",
                    pathOrDescriptor: candidate,
                  })
                );
          },
        });
      },
    };
    await withFixture(expanded, async (client, recording) => {
      const first = await client.catalog.check({});
      expect(recording.inventory.calls).toHaveLength(1);
      expect(observedPaths).toEqual(["packages/example/leaf.ts"]);
      const second = await client.catalog.check({});
      expect(recording.inventory.calls).toHaveLength(2);
      expect(observedPaths).toEqual(["packages/example/leaf.ts", "packages/example/leaf.ts"]);
      const firstIdentities =
        first._tag === "Completed" ? first.applications.map(applicationKey) : [];
      const secondIdentities =
        second._tag === "Completed" ? second.applications.map(applicationKey) : [];

      expect(firstIdentities).toEqual([
        "alpha_structure:example-package:@rawr/example",
        "beta_structure:example-package:@rawr/example",
      ]);
      expect(secondIdentities).toEqual(firstIdentities);
      expect(first).toMatchObject({
        _tag: "Completed",
        applications: [
          { status: "pass", findings: [] },
          { status: "pass", findings: [] },
        ],
      });
      expect(second).toMatchObject({
        _tag: "Completed",
        applications: [
          { findings: [{ code: "root-missing", path: "packages/example/leaf.ts" }] },
          { findings: [{ code: "root-missing", path: "packages/example/leaf.ts" }] },
        ],
      });
      expect(recording.calls).toEqual([]);
    });
  });

  test("treats inventory as the source universe and prunes tracked non-file descendants", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "inventory_structure",
              runner: "structure",
              structureContents: `schemaVersion = 2

[[scopes]]
name = "tracked-link"
rootRole = "project"
relativePath = "link"
kind = "directory"
mode = "closed"
allowEmpty = true

[[scopes]]
name = "deleted-tracked-link"
rootRole = "project"
relativePath = "deleted-link"
kind = "directory"
mode = "open"

[[scopes]]
name = "visible-untracked"
rootRole = "project"
relativePath = "visible/*.ts"
kind = "directory"
mode = "open"

[[scopes]]
name = "pruned-descendant"
rootRole = "project"
relativePath = "link/descendant.ts"
kind = "file"
mode = "open"

[[scopes]]
name = "closed-project"
rootRole = "project"
relativePath = "."
kind = "directory"
mode = "closed"
allowed = ["habitat.toml", "link", "visible"]
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const expanded: Fixture = {
      ...fixture,
      files: {
        ...fixture.files,
        "packages/example/ignored-live.ts": "ignored\n",
        "packages/example/link/descendant.ts": "tracked descendant\n",
        "packages/example/visible/new.ts": "visible\n",
      },
    };
    const checked = await checkFixture(expanded, {}, undefined, () =>
      Effect.succeed({
        paths: [
          ".habitat/blueprints/package/blueprint.toml",
          ".habitat/blueprints/package/inventory_structure.structure.toml",
          "packages/example/habitat.toml",
          "packages/example/deleted-link",
          "packages/example/link",
          "packages/example/link/descendant.ts",
          "packages/example/visible/new.ts",
        ],
        trackedNonFilePaths: ["packages/example/deleted-link", "packages/example/link"],
      })
    );

    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          findings: [
            { code: "wrong-root-kind", path: "packages/example/link" },
            { code: "root-missing", path: "packages/example/deleted-link" },
            { code: "wrong-root-kind", path: "packages/example/visible/new.ts" },
            { code: "root-missing", path: "packages/example/link/descendant.ts" },
          ],
        },
      ],
    });
    expect(JSON.stringify(checked.result)).not.toContain("ignored-live.ts");
  });

  test("reconciles retained inventory entries with deleted and type-replaced live paths", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "live_structure",
              runner: "structure",
              structureContents: `schemaVersion = 2

[[scopes]]
name = "deleted-root"
rootRole = "project"
relativePath = "ghost"
kind = "directory"
mode = "open"
required = ["required.ts"]

[[scopes]]
name = "deleted-required-child"
rootRole = "project"
relativePath = "live-root"
kind = "directory"
mode = "open"
required = ["required.ts"]

[[scopes]]
name = "directory-replaced-by-file"
rootRole = "project"
relativePath = "replaced"
kind = "directory"
mode = "open"

[[scopes]]
name = "descendant-below-replaced-directory"
rootRole = "project"
relativePath = "replaced/legacy.ts"
kind = "file"
mode = "open"
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const expanded: Fixture = {
      ...fixture,
      directories: ["packages/example/live-root"],
      files: {
        ...fixture.files,
        "packages/example/replaced": "now a file\n",
      },
    };
    const inventory = defaultInventory(expanded);
    const checked = await checkFixture(expanded, {}, undefined, () =>
      Effect.succeed({
        ...inventory,
        paths: [
          ...inventory.paths,
          "packages/example/ghost/required.ts",
          "packages/example/live-root/required.ts",
          "packages/example/replaced/legacy.ts",
        ].sort(textOrder),
      })
    );

    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          disposition: { kind: "evaluated" },
          findings: [
            { code: "root-missing", path: "packages/example/ghost" },
            { code: "missing-required-child", path: "packages/example/live-root" },
            { code: "wrong-root-kind", path: "packages/example/replaced" },
            { code: "root-missing", path: "packages/example/replaced/legacy.ts" },
          ],
        },
      ],
    });
  });

  test("applies open, allowEmpty, and direct-child glob semantics in one focused matrix", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "structure_matrix",
              runner: "structure",
              structureContents: `schemaVersion = 2

[[scopes]]
name = "open-project"
rootRole = "project"
relativePath = "."
kind = "directory"
mode = "open"
required = ["habitat.toml", "required.ts"]
forbidden = ["forbidden.ts"]

[[scopes]]
name = "missing-default"
rootRole = "project"
relativePath = "missing-default"
kind = "directory"
mode = "open"

[[scopes]]
name = "missing-allowed"
rootRole = "project"
relativePath = "missing-allowed"
kind = "directory"
mode = "open"
allowEmpty = true

[[scopes]]
name = "direct-present"
rootRole = "project"
relativePath = "direct-present"
kind = "directory"
mode = "open"
required = ["*.ts"]

[[scopes]]
name = "grandchild-only"
rootRole = "project"
relativePath = "grandchild-only"
kind = "directory"
mode = "open"
required = ["*.ts"]
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const expanded: Fixture = {
      ...fixture,
      files: {
        ...fixture.files,
        "packages/example/unlisted.extra": "open mode accepts this\n",
        "packages/example/forbidden.ts": "open mode still forbids this\n",
        "packages/example/direct-present/match.ts": "export {};\n",
        "packages/example/direct-present/nested/grandchild.ts": "export {};\n",
        "packages/example/grandchild-only/nested/grandchild.ts": "export {};\n",
      },
    };

    const checked = await checkFixture(expanded, {});

    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          findings: [
            { code: "missing-required-child", path: "packages/example" },
            { code: "forbidden-child", path: "packages/example/forbidden.ts" },
            { code: "root-missing", path: "packages/example/missing-default" },
            { code: "missing-required-child", path: "packages/example/grandchild-only" },
          ],
        },
      ],
    });
    expect(JSON.stringify(checked.result)).not.toContain("missing-allowed");
    expect(JSON.stringify(checked.result)).not.toContain("unlisted.extra");
  });

  test("treats a binding path with glob syntax as a literal confinement root", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "literal_binding",
              runner: "structure",
              structureContents: `schemaVersion = 2

[[scopes]]
name = "literal-binding"
rootRole = "project"
relativePath = "target.ts"
kind = "file"
mode = "open"
`,
            },
          ],
        },
      ],
      instances: [
        exampleInstance({
          ownerProject: "@rawr/literal",
          projectPath: "packages/@(foo)",
        }),
      ],
    });
    const expanded: Fixture = {
      ...fixture,
      files: {
        ...fixture.files,
        "packages/foo/target.ts": "export const sibling = true;\n",
      },
    };

    const checked = await checkFixture(expanded, {});

    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          status: "fail",
          findings: [
            {
              code: "root-missing",
              path: "packages/@(foo)/target.ts",
            },
          ],
        },
      ],
    });
    if (checked.result._tag !== "Completed") return;
    expect(JSON.stringify(checked.result.applications)).not.toContain("packages/foo/target.ts");
    expect(checked.result.placementIssues).toMatchObject([
      { code: "authority-unowned-source", path: "packages/foo/target.ts" },
    ]);
  });

  test("resolves distinct source and package paths from the project root", async () => {
    const checked = await checkFixture(distinctProjectPathStructureFixture(), {});

    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          findings: [
            { code: "root-missing", path: "packages/example/base/missing.ts" },
            { code: "root-missing", path: "packages/example/src/base/missing.ts" },
          ],
        },
      ],
    });
  });

  test("keeps mixed Grit ranges and Habitat path-only findings runner-specific", async () => {
    const checked = await checkFixture(mixedRunnerFixture(), {}, (input) =>
      Effect.succeed(
        evaluationResults(input, () => [
          finding(`${input.subjects[0].absolutePath}/grit.ts`, "mixed Grit finding"),
        ])
      )
    );

    expect(checked.result).toMatchObject({
      _tag: "Completed",
      applications: [
        { runner: "habitat", disposition: { kind: "evaluated" } },
        { runner: "grit", disposition: { kind: "evaluated" } },
      ],
    });
    if (checked.result._tag === "Completed") {
      const habitat = checked.result.applications[0];
      const grit = checked.result.applications[1];
      expect(habitat?.runner).toBe("habitat");
      expect(grit?.runner).toBe("grit");
      if (habitat?.runner === "habitat" && grit?.runner === "grit") {
        expect(Object.keys(habitat.findings[0] ?? {}).sort()).toEqual([
          "baselined",
          "code",
          "message",
          "path",
          "severity",
        ]);
        expect(habitat.findings[0]).toMatchObject({
          code: "root-missing",
          path: "packages/example/leaf.ts",
        });
        expect(grit.findings).toEqual([
          {
            path: "packages/example/grit.ts",
            start: { line: 1, column: 1, offset: 0 },
            end: { line: 1, column: 2, offset: 1 },
            message: "mixed Grit finding",
            severity: "error",
            baselined: false,
          },
        ]);
      }
    }
  });

  test("isolates typed inventory failure while defects and interruptions escape", async () => {
    const fixture = mixedRunnerFixture();
    const typed = await checkFixture(fixture, {}, undefined, () =>
      Effect.fail({
        _tag: "SourceInventoryFailure",
        reason: "CommandFailed",
        detail: "Inventory command failed.",
      })
    );
    expect(typed.calls).toHaveLength(1);
    expect(typed.result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "alpha_structure",
          runner: "habitat",
          status: "error",
          disposition: { kind: "failed", reason: "InventoryFailed" },
          findings: [],
        },
        {
          ruleId: "beta_grit",
          runner: "grit",
          status: "pass",
          findings: [],
        },
      ],
    });
    if (typed.result._tag === "Completed") {
      const habitat = typed.result.applications[0];
      const grit = typed.result.applications[1];
      expect(grit?.runner).toBe("grit");
      expect(habitat?.runner).toBe("habitat");
    }

    const reverse = await checkFixture(reverseMixedRunnerFixture(), {}, undefined, () =>
      Effect.fail({
        _tag: "SourceInventoryFailure",
        reason: "CommandFailed",
        detail: "Reverse inventory command failed.",
      })
    );
    expect(reverse.calls).toHaveLength(1);
    expect(reverse.result).toMatchObject({
      _tag: "Completed",
      applications: [
        { ruleId: "alpha_grit", runner: "grit", status: "pass", findings: [] },
        {
          ruleId: "beta_structure",
          runner: "habitat",
          status: "error",
          disposition: { kind: "failed", reason: "InventoryFailed" },
          findings: [],
        },
      ],
    });

    await expect(
      checkFixture(fixture, {}, undefined, () =>
        Effect.die(new Error("Inventory defect must remain a defect."))
      )
    ).rejects.toBeDefined();
    await expect(
      checkFixture(fixture, {}, undefined, () => Effect.interrupt)
    ).rejects.toBeDefined();
  });

  test("reports typed matched-root observation failure while defects and interruptions escape", async () => {
    const base = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [
            {
              id: "leaf_structure",
              runner: "structure",
              structureContents: `schemaVersion = 2

[[scopes]]
name = "leaf"
rootRole = "project"
relativePath = "leaf.ts"
kind = "file"
mode = "open"
`,
            },
          ],
        },
      ],
      instances: [exampleInstance()],
    });
    const injectedLeafInventory: SourceInventoryResult = {
      ...defaultInventory(base),
      paths: [...defaultInventory(base).paths, "packages/example/leaf.ts"].sort(textOrder),
    };
    let eioStatCalls = 0;
    const eio = await checkFixture(
      {
        ...base,
        clientFileSystem: (fileSystem, _path, workspaceRoot) =>
          FileSystem.makeNoop({
            ...fileSystem,
            readLink: (candidate) =>
              candidate === `${workspaceRoot}/packages/example/leaf.ts`
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "readLink",
                      pathOrDescriptor: candidate,
                      cause: { code: "EIO" },
                    })
                  )
                : fileSystem.readLink(candidate),
            stat: (candidate) => {
              if (candidate === `${workspaceRoot}/packages/example/leaf.ts`) eioStatCalls += 1;
              return fileSystem.stat(candidate);
            },
          }),
      },
      {},
      undefined,
      () => Effect.succeed(injectedLeafInventory)
    );
    expect(eioStatCalls).toBe(0);
    expect(eio.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          disposition: { kind: "failed", reason: "StructureObservationFailed" },
        },
      ],
    });

    const disappeared = await checkFixture(base, {}, undefined, () =>
      Effect.succeed(injectedLeafInventory)
    );
    expect(disappeared.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          disposition: { kind: "evaluated" },
          findings: [{ code: "root-missing", path: "packages/example/leaf.ts" }],
        },
      ],
    });

    const files = { ...base.files, "packages/example/leaf.ts": "export {};\n" };
    const typed = await checkFixture(
      {
        ...base,
        files,
        clientFileSystem: (fileSystem, _path, workspaceRoot) => {
          return FileSystem.makeNoop({
            ...fileSystem,
            readLink: (candidate) => {
              if (candidate !== `${workspaceRoot}/packages/example/leaf.ts`) {
                return fileSystem.readLink(candidate);
              }
              return Effect.fail(
                PlatformError.systemError({
                  _tag: "PermissionDenied",
                  module: "FileSystem",
                  method: "readLink",
                  pathOrDescriptor: candidate,
                })
              );
            },
          });
        },
      },
      {}
    );
    expect(typed.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          status: "error",
          disposition: { kind: "failed", reason: "StructureObservationFailed" },
        },
      ],
    });

    await expect(
      checkFixture(
        {
          ...base,
          files,
          clientFileSystem: (fileSystem, _path, workspaceRoot) => {
            return FileSystem.makeNoop({
              ...fileSystem,
              readLink: (candidate) => {
                if (candidate !== `${workspaceRoot}/packages/example/leaf.ts`) {
                  return fileSystem.readLink(candidate);
                }
                return Effect.die(new Error("Structure observation defect."));
              },
            });
          },
        },
        {}
      )
    ).rejects.toBeDefined();

    await expect(
      checkFixture(
        {
          ...base,
          files,
          clientFileSystem: (fileSystem, _path, workspaceRoot) =>
            FileSystem.makeNoop({
              ...fileSystem,
              readLink: (candidate) =>
                candidate === `${workspaceRoot}/packages/example/leaf.ts`
                  ? Effect.interrupt
                  : fileSystem.readLink(candidate),
            }),
        },
        {}
      )
    ).rejects.toBeDefined();
  });

  test("rejects Grit apply-dry-run without evaluation", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "package_apply", acquisition: "apply-dry-run" }],
        },
      ],
      instances: [exampleInstance()],
    });
    const { calls, result } = await checkFixture(fixture, {});

    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      _tag: "SelectionRejected",
      issues: [
        {
          code: "runner-unsupported",
          selector: "example-package:package_apply",
        },
      ],
    });
  });

  test("reports a malformed pattern as an application error without evaluation", async () => {
    const fixture = authorityFixture({
      blueprints: [
        {
          id: "package",
          rules: [{ id: "package_rule", patternContents: "package_rule()\n" }],
        },
      ],
      instances: [exampleInstance()],
    });
    const { calls, result } = await checkFixture(fixture, {});

    expect(calls).toEqual([]);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "package_rule",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "PatternInvalid",
            detail: "Pattern asset has no opening ```grit fence.",
          },
          findings: [],
        },
      ],
    });
  });

  test("turns a finding outside admitted subjects into an application error", async () => {
    const { calls, result } = await checkFixture(singleGritFixture(), {}, (input) =>
      Effect.succeed(
        evaluationResults(input, () => [finding("/outside-habitat-check.ts", "foreign finding")])
      )
    );

    expect(calls).toHaveLength(1);
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          ruleId: "package_rule",
          status: "error",
          disposition: {
            kind: "failed",
            reason: "FindingPathInvalid",
            detail: expect.stringContaining("outside admitted subjects"),
          },
          findings: [],
        },
      ],
    });
  });

  test("admits only exact findings for a file acquisition subject", async () => {
    const fixture = fileAcquisitionFixture();
    const exact = await checkFixture(fixture, {}, (input) =>
      Effect.succeed(
        evaluationResults(input, () => [
          finding(input.subjects[0]?.absolutePath ?? "", "exact file finding"),
        ])
      )
    );
    const sibling = await checkFixture(fixture, {}, (input) =>
      Effect.succeed(
        evaluationResults(input, () => [
          finding(
            (input.subjects[0]?.absolutePath ?? "").replace(/entry\.ts$/, "sibling.ts"),
            "sibling finding"
          ),
        ])
      )
    );

    expect(exact.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          status: "fail",
          findings: [{ path: "packages/example/entry.ts" }],
        },
      ],
    });
    expect(sibling.result).toMatchObject({
      _tag: "Completed",
      applications: [
        {
          status: "error",
          disposition: { kind: "failed", reason: "FindingPathInvalid" },
        },
      ],
    });
  });

  test("keeps both request and selector objects closed", async () => {
    await withFixture(singleGritFixture(), async (client, recording) => {
      await expect(
        Reflect.apply(client.catalog.check, client.catalog, [{ unexpected: true }])
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      await expect(
        Reflect.apply(client.catalog.check, client.catalog, [
          { selectors: { rule: "package_rule", unexpected: true } },
        ])
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(recording.calls).toEqual([]);
    });
  });
});

async function checkFixture(
  fixture: Fixture,
  input: CheckInput,
  handler?: EvaluationHandler,
  inventoryHandler?: InventoryHandler
) {
  return withFixture(
    fixture,
    async (client, recording) => {
      const result = await client.catalog.check(input);
      return {
        result,
        calls: [...recording.calls],
        inventoryCalls: [...recording.inventory.calls],
      };
    },
    handler,
    inventoryHandler
  );
}

async function withFixture<T>(
  fixture: Fixture,
  use: (client: Client, recording: RecordingRuleEvaluation, workspaceRoot: string) => Promise<T>,
  handler: EvaluationHandler = (input) => Effect.succeed(evaluationResults(input, () => [])),
  inventoryHandler: InventoryHandler = () => Effect.succeed(defaultInventory(fixture))
): Promise<T> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspaceRoot = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "habitat-check-test-",
        });
        const fixtureFiles = {
          ...fixture.files,
          [`${POLICY_PACK_ROOT}/package.json`]:
            fixture.policyPack?.packageJson ?? DEFAULT_POLICY_PACK_PACKAGE_JSON,
          [`${POLICY_PACK_ROOT}/habitat-pack.json`]:
            fixture.policyPack?.manifest ?? DEFAULT_POLICY_PACK_MANIFEST,
        };
        fixture.onWorkspaceRoot?.(workspaceRoot);
        for (const directory of [...(fixture.directories ?? [])].sort(textOrder)) {
          yield* fileSystem.makeDirectory(path.join(workspaceRoot, directory), { recursive: true });
        }
        for (const [relativePath, contents] of Object.entries(fixtureFiles).sort(
          ([left], [right]) => textOrder(left, right)
        )) {
          const absolutePath = path.join(workspaceRoot, relativePath);
          yield* fileSystem.makeDirectory(path.dirname(absolutePath), { recursive: true });
          yield* fileSystem.writeFileString(absolutePath, contents);
        }
        for (const [index, symlink] of [...(fixture.symlinks ?? [])]
          .sort((left, right) => textOrder(left.path, right.path))
          .entries()) {
          const target =
            symlink.targetPath === undefined
              ? path.join(
                  yield* fileSystem.makeTempDirectoryScoped({
                    prefix: "habitat-check-outside-",
                  }),
                  `target-${index}`
                )
              : path.join(workspaceRoot, symlink.targetPath);
          if (symlink.target === "directory") {
            yield* fileSystem.makeDirectory(target, { recursive: true });
            if (symlink.contents !== undefined) {
              yield* fileSystem.writeFileString(path.join(target, "subject.ts"), symlink.contents);
            }
          } else {
            yield* fileSystem.writeFileString(target, symlink.contents ?? "");
          }
          const link = path.join(workspaceRoot, symlink.path);
          yield* fileSystem.makeDirectory(path.dirname(link), { recursive: true });
          yield* fileSystem.symlink(target, link);
        }
        const recording = makeRecordingRuleEvaluation(
          handler,
          makeRecordingSourceInventory(inventoryHandler)
        );
        const clientFileSystem =
          fixture.clientFileSystem?.(fileSystem, path, workspaceRoot) ?? fileSystem;
        const client: Client = createClient({
          deps: {
            fileSystem: clientFileSystem,
            path,
            ruleEvaluation: recording.resource,
            sourceInventory: recording.inventory.resource,
          },
          scope: { workspaceRoot },
          config: {
            workspaceCheckCaller: fixture.workspaceCheckCaller,
            policyPack: {
              name: POLICY_PACK_NAME,
              packageJsonPath: path.join(workspaceRoot, POLICY_PACK_ROOT, "package.json"),
              manifestPath: path.join(workspaceRoot, POLICY_PACK_ROOT, "habitat-pack.json"),
            },
          },
        });
        return yield* Effect.promise(() => use(client, recording, workspaceRoot));
      })
    ).pipe(Effect.provide(NodeServices.layer))
  );
}

const POLICY_PACK_NAME = "@fixture/habitat-blueprints";
const POLICY_PACK_ROOT = ".test-policy-pack";
const POLICY_PACK_BLUEPRINT_PATH = "dist/blueprints/package/blueprint.toml";
const POLICY_PACK_PATTERN_PATH = "dist/blueprints/package/package_rule.md";
const DEFAULT_POLICY_PACK_PACKAGE_JSON = JSON.stringify({
  name: POLICY_PACK_NAME,
  version: "1.2.3",
  private: false,
});
const DEFAULT_POLICY_PACK_MANIFEST = JSON.stringify({ protocolVersion: 2, blueprints: [] });

function evaluationResults(
  input: RuleEvaluationRequest,
  findingsForProgram: (
    program: RuleEvaluationRequest["programs"][number],
    index: number
  ) => readonly RuleEvaluationFinding[]
): RuleEvaluationResult {
  return {
    results: input.programs.map((program, index) => ({
      programId: program.id,
      findings: findingsForProgram(program, index),
    })),
  };
}

function makeRecordingRuleEvaluation(
  handler: EvaluationHandler,
  inventory: RecordingSourceInventory
): RecordingRuleEvaluation {
  const calls: RuleEvaluationRequest[] = [];
  return {
    calls,
    inventory,
    resource: {
      evaluate: (input) => {
        const index = calls.length;
        calls.push(input);
        return handler(input, index);
      },
    },
  };
}

function makeRecordingSourceInventory(handler: InventoryHandler): RecordingSourceInventory {
  const calls: ObserveSourceInventoryInput[] = [];
  return {
    calls,
    resource: {
      observe: (input) => {
        const index = calls.length;
        calls.push(input);
        return handler(input, index);
      },
    },
  };
}

function defaultInventory(fixture: Fixture): SourceInventoryResult {
  return {
    paths: Object.keys(fixture.files).sort(textOrder),
    trackedNonFilePaths: [],
  };
}

function authorityFixture(options: {
  readonly blueprints: readonly BlueprintSpec[];
  readonly instances: readonly InstanceSpec[];
  readonly packagedAt?: string;
}): Fixture {
  const files: Record<string, string> = {};
  const base = options.packagedAt ? `${POLICY_PACK_ROOT}/dist/blueprints` : ".habitat/blueprints";
  for (const blueprint of [...options.blueprints].sort((left, right) =>
    textOrder(left.id, right.id)
  )) {
    const rules = [...blueprint.rules].sort((left, right) => textOrder(left.id, right.id));
    const blueprintRoot = `${base}/${blueprint.id}`;
    files[`${blueprintRoot}/blueprint.toml`] = blueprintToml(blueprint.id, rules);
    for (const rule of rules) {
      if (rule.runner === "structure") {
        files[`${blueprintRoot}/${rule.id}.structure.toml`] =
          rule.structureContents ?? defaultStructureToml();
      } else {
        files[`${blueprintRoot}/${rule.id}.md`] =
          rule.patternContents ?? `# ${rule.id}\n\n\`\`\`grit\n${rule.id}()\n\`\`\`\n`;
      }
    }
  }
  for (const instance of [...options.instances].sort((left, right) =>
    textOrder(left.id, right.id)
  )) {
    files[`${instance.projectPath}/habitat.toml`] = instanceToml(instance);
  }
  if (!options.packagedAt) return { files };
  const placement = { roots: [options.packagedAt] };
  const blueprints = options.blueprints.map(({ id }) => ({ id, versions: [1], placement }));
  return { files, policyPack: { manifest: JSON.stringify({ protocolVersion: 2, blueprints }) } };
}

function commandFixture(files: Fixture["files"], selections: Record<string, string> = {}): Fixture {
  const base = placementFixture({
    "resources/mail": "resource",
    "resources/mail/providers/disk": "provider",
    "tools/review": "review",
    "apps/demo": "app",
    ...selections,
  });
  return { ...base, files: { ...base.files, ...files } };
}

function placementFixture(selections: Readonly<Record<string, string>>): Fixture {
  const groups = [
    { id: "app", versions: [1], placement: { roots: ["apps/*"] } },
    { id: "package", versions: [1], placement: { roots: ["packages/*"] } },
    { id: "plugin-nx", versions: [1], placement: "tooling" },
    { id: "provider", versions: [1], placement: { parent: "resource", roots: ["providers/*"] } },
    { id: "resource", versions: [1], placement: { roots: ["resources/*"] } },
    { id: "service", versions: [1], placement: { roots: ["services/*", "services/*/*"] } },
    { id: "terminal-sdk", versions: [1], placement: { roots: ["packages/core/sdk"] } },
  ];
  const files: Record<string, string> = {
    "resources/mail/providers/disk/index.ts": "export {};",
    "resources/mail/providers/shared.ts": "export {};",
  };
  for (const { id } of [...groups, { id: "review" }]) {
    const base = id === "review" ? ".habitat/blueprints" : `${POLICY_PACK_ROOT}/dist/blueprints`;
    const rule = `${id}_rule`;
    files[`${base}/${id}/blueprint.toml`] = blueprintToml(id, [{ id: rule }]);
    files[`${base}/${id}/${rule}.md`] = `# ${rule}\n\n\`\`\`grit\n${rule}()\n\`\`\`\n`;
  }
  for (const [projectPath, blueprint] of Object.entries(selections)) {
    const id = projectPath.replaceAll("/", "-");
    files[`${projectPath}/habitat.toml`] = instanceToml({
      id,
      ownerProject: id,
      blueprint,
      projectPath,
    });
  }
  return {
    files,
    policyPack: { manifest: JSON.stringify({ protocolVersion: 2, blueprints: groups }) },
  };
}

function serviceStructureFixture(
  structureContents: string,
  options: {
    readonly extraFiles?: Readonly<Record<string, string>>;
    readonly omitFiles?: readonly string[];
  } = {}
): Fixture {
  const authority = authorityFixture({
    packagedAt: "packages/*",
    blueprints: [
      {
        id: "service",
        rules: [{ id: "service_v1_structure", runner: "structure", structureContents }],
      },
    ],
    instances: [exampleInstance({ blueprint: "service" })],
  });
  const files: Record<string, string> = {
    ...authority.files,
    "packages/example/AGENTS.md": "# Example service\n",
    "packages/example/package.json": "{}\n",
    "packages/example/project.json": "{}\n",
    "packages/example/src/client.ts": "export {};\n",
    "packages/example/src/service/base.ts": "export {};\n",
    "packages/example/src/service/contract.ts": "export {};\n",
    "packages/example/src/service/db/migrations/0001_create_item.sql": "select 1;\n",
    "packages/example/src/service/db/stores/items.ts": "export {};\n",
    "packages/example/src/service/impl.ts": "export {};\n",
    "packages/example/src/service/modules/greeting/AGENTS.md": "# Greeting\n",
    "packages/example/src/service/modules/greeting/contract/greet.ts": "export {};\n",
    "packages/example/src/service/modules/greeting/contract/index.ts": "export {};\n",
    "packages/example/src/service/modules/greeting/module.ts": "export {};\n",
    "packages/example/src/service/modules/greeting/router.ts": "export {};\n",
    "packages/example/src/service/modules/greeting/router/greet.ts": "export {};\n",
    "packages/example/src/service/router.ts": "export {};\n",
    "packages/example/test/mechanics/db/database.test.ts": "export {};\n",
    "packages/example/test/support/db/database.ts": "export {};\n",
    "packages/example/tsconfig.json": "{}\n",
    ...options.extraFiles,
  };
  for (const path of options.omitFiles ?? []) delete files[path];
  return { ...authority, files };
}

function repositoryRule(structure: string, patterns: string[]): Fixture["files"] {
  const root = ".habitat/overlays/repository/rules/docs_structure";
  return {
    ".habitat/index.json": JSON.stringify({
      schemaVersion: 2,
      ownerRoots: { habitat: "scripts/habitat" },
    }),
    [`${root}/rule.json`]: JSON.stringify({
      schemaVersion: 2,
      id: "docs_structure",
      title: "Require documentation tools",
      placement: { niche: "repository", blueprint: "_self", category: "structure" },
      operation: { kind: "check" },
      ownerProject: "habitat",
      lane: "enforced",
      forbids: "undocumented scripts",
      why: "Only declared tools may render documentation.",
      remediate: "Restore the declared tools.",
      message: "Unexpected documentation tool.",
      pathCoverage: [{ kind: "exact-path", patterns }],
      supportFiles: { baseline: `${root}/baseline.json` },
      runner: {
        name: "habitat",
        mode: "structure",
        files: { structure: `${root}/structure.toml` },
      },
    }),
    [`${root}/baseline.json`]: "[]",
    [`${root}/structure.toml`]: structure,
    "scripts/habitat/README.md": "",
  };
}

function reviewTool(file = "tools/review/render.mjs") {
  return repositoryRule(
    `schemaVersion = 3
[[scopes]]
name = "review"
root = "${file}"
kind = "file"
mode = "closed"
sourceRole = "repository"
`,
    [file]
  );
}

function repositoryFixture(files: Fixture["files"]): Fixture {
  return commandFixture({
    ...repositoryRule(
      `schemaVersion = 3

[[scopes]]
name = "docs"
root = "tools/doc"
kind = "directory"
mode = "closed"
sourceRole = "repository"
required = ["render.mjs", "format.mjs"]

[[scopes]]
name = "lint-config"
root = "eslint.config.mjs"
kind = "file"
mode = "closed"
sourceRole = "repository"
`,
      ["tools/doc/**", "eslint.config.mjs"]
    ),
    "tools/doc/render.mjs": 'import "./format.mjs";',
    "tools/doc/format.mjs": "",
    "eslint.config.mjs": "",
    ...files,
  });
}

const privateScope = `
[[scopes]]
name = "command_source"
root = "extensions/command/src"
kind = "directory"
mode = "closed"
sourceRole = "private"
required = ["switch.tsx", "usage.ts", "accounts.ts"]
`;

const nestedApplication = {
  scope: `
[[scopes]]
name = "command_source"
root = "extensions/command/src"
kind = "directory"
mode = "open"
sourceRole = "private"
members = ["vite-env.d.ts", "ui/Card.tsx", "app/(guest)/[id].tsx", "ui/format.js"]
`,
  sources: {
    "app/(guest)/[id].tsx": [
      'import "../../assets/theme.css";',
      'import { Card } from "../../ui/Card.js";',
      "export default Card;",
    ].join("\n"),
    "ui/Card.tsx": 'import { format } from "./format.js"; export const Card = format;',
    "ui/format.js": "export const format = () => null;",
    "vite-env.d.ts": "declare const version: string;",
    "assets/theme.css": "body {}",
    "AGENTS.md": "# Application",
    "fixtures/project.json": '{"name":"fixture","projectType":"library"}',
    "fixtures/package.json": '{"name":"@demo/fixture","private":true}',
  },
};

function privateFixture({
  root = "extensions/command",
  scope = privateScope,
  sources = {
    "accounts.ts": "export const accounts = [];",
    "switch.tsx": 'import { accounts } from "./accounts.js";',
    "usage.ts": "export {};",
  },
  files = {},
}: {
  root?: string;
  scope?: string;
  sources?: Fixture["files"];
  files?: Fixture["files"];
} = {}): Fixture {
  const base = repositoryFixture({});
  const structure = base.files[".habitat/overlays/repository/rules/docs_structure/structure.toml"];
  const prefix = root ? root + "/" : "";
  return {
    ...base,
    files: {
      ...base.files,
      ...repositoryRule(structure + scope.replace("extensions/command/", prefix), [
        "tools/doc/**",
        "eslint.config.mjs",
        prefix + "src/**",
        prefix + "package.json",
        prefix + "project.json",
        "extensions/peer/**",
      ]),
      [prefix + "project.json"]: JSON.stringify({
        name: "command",
        projectType: "application",
      }),
      [prefix + "package.json"]: JSON.stringify({ name: "@demo/command", private: true }),
      ...Object.fromEntries(
        Object.entries(sources).map(([name, text]) => [prefix + "src/" + name, text])
      ),
      ...files,
    },
  };
}

async function failedPlacement(client: Client) {
  const checked = await client.catalog.check({});
  expect(checked).toMatchObject({ _tag: "Completed", ok: false });
  if (checked._tag !== "Completed" || !checked.placementIssues?.length)
    throw new Error("Expected a placement issue on the full check");
  const resolved = await client.catalog.resolve({ placement: true });
  expect(resolved).toMatchObject({ _tag: "Resolved", placementIssues: checked.placementIssues });
  expect(resolved).not.toHaveProperty("privateSources");
  return checked.placementIssues;
}

async function expectOpenInputs(scopes: string, expected: string[]) {
  const fixture = compatibilityFixture({ coverageMatches: false });
  const structure = ".habitat/legacy/legacy_structure/structure.toml";
  const contents = `schemaVersion = 1
scopes = [${scopes}]
`;
  await withFixture(
    { files: { ...fixture.files, [structure]: contents } },
    async (client, recording) => {
      const result = await client.catalog.resolve({});
      expect(result._tag).toBe("Resolved");
      if (result._tag !== "Resolved") return;
      const local = result.catalog.compatibility.rules[1];
      expect(local.coveragePatterns).toEqual(["scripts/habitat/**/*.tsx"]);
      if (expected.length) expect(local.runner).toHaveProperty("literalInputPaths", expected);
      else expect(local.runner).not.toHaveProperty("literalInputPaths");
      expect(await parseResolveResult(result)).toEqual(result);
      expect(recording.inventory.calls).toEqual([]);
      expect(recording.calls).toEqual([]);
      if (!expected.length) {
        // A failed admission also omits the field. Prove the patterns were admitted.
        expect(
          await client.catalog.check({ selectors: { rule: "legacy_structure" } })
        ).toMatchObject({
          _tag: "Completed",
          applications: [{ disposition: { kind: "evaluated" } }],
        });
      }
    }
  );
}

function compatibilityFixture(
  options: {
    readonly coverageMatches?: boolean;
    readonly acquisitionRoots?: readonly string[];
    readonly symlinks?: Fixture["symlinks"];
  } = {}
): Fixture {
  const gritRoot = ".habitat/legacy/legacy_grit";
  const structureRoot = ".habitat/legacy/legacy_structure";
  const common = (id: string, root: string) => ({
    schemaVersion: 2,
    id,
    title: `Require ${id}`,
    placement: { niche: "rawr", blueprint: "service", category: "boundary" },
    operation: { kind: "check" },
    ownerProject: "habitat",
    lane: "enforced",
    forbids: "an invalid compatibility fixture",
    why: "The compatibility fixture preserves the executing rule outcome.",
    remediate: "Restore the compatibility fixture.",
    message: `${id} found a violation.`,
    pathCoverage: [
      {
        kind: "exact-path",
        patterns:
          options.coverageMatches === false
            ? ["scripts/habitat/**/*.tsx"]
            : [
                "scripts/habitat/**/*.ts",
                "scripts/habitat/.codex/hooks.json",
                "scripts/habitat/covered/node_modules/dependency.ts",
                ...(options.symlinks ?? []).map(({ path }) => path),
              ],
      },
    ],
    supportFiles: { baseline: `${root}/baseline.json` },
  });
  return {
    ...(options.symlinks === undefined ? {} : { symlinks: options.symlinks }),
    files: {
      ".habitat/index.json": JSON.stringify({
        schemaVersion: 2,
        ownerRoots: { habitat: "scripts/habitat" },
      }),
      [`${gritRoot}/rule.json`]: JSON.stringify({
        ...common("legacy_grit", gritRoot),
        hookCheck: true,
        runner: {
          name: "grit",
          files: { pattern: `${gritRoot}/pattern.md` },
          patternName: "legacy_grit",
          acquisition: {
            kind: "check",
            roots: options.acquisitionRoots ?? [
              "scripts/habitat/covered",
              "scripts/habitat/exact.ts",
              "scripts/habitat/.codex/hooks.json",
            ],
          },
        },
      }),
      [`${gritRoot}/baseline.json`]: "[]",
      [`${gritRoot}/pattern.md`]: "# legacy_grit\n\n```grit\nlegacy_grit()\n```\n",
      [`${structureRoot}/rule.json`]: JSON.stringify({
        ...common("legacy_structure", structureRoot),
        runner: {
          name: "habitat",
          mode: "structure",
          files: { structure: `${structureRoot}/structure.toml` },
        },
      }),
      [`${structureRoot}/baseline.json`]: "[]",
      [`${structureRoot}/structure.toml`]: `schemaVersion = 1

[[scopes]]
name = "closed-shape"
root = "scripts/habitat/shape"
kind = "directory"
mode = "closed"
required = ["required.ts", "missing.ts"]
allowed = ["required.ts", "forbidden.ts"]
forbidden = ["forbidden.ts"]

[[scopes]]
name = "optional-empty"
root = "scripts/habitat/absent"
kind = "directory"
mode = "open"
allowEmpty = true
`,
      "scripts/habitat/covered/child.ts": "export const covered = true;\n",
      "scripts/habitat/covered/node_modules/dependency.ts": "export const dependency = true;\n",
      "scripts/habitat/exact.ts": "export const exact = true;\n",
      "scripts/habitat/.codex/hooks.json": "{}\n",
      "scripts/habitat/outside.ts": "export const outside = true;\n",
      "scripts/habitat/ignored.js": "export const ignored = true;\n",
      "scripts/habitat/shape/required.ts": "export const required = true;\n",
      "scripts/habitat/shape/forbidden.ts": "export const forbidden = true;\n",
      "scripts/habitat/shape/unexpected.ts": "export const unexpected = true;\n",
    },
  };
}

function defaultStructureToml(): string {
  return `schemaVersion = 2

[[scopes]]
name = "project"
rootRole = "project"
relativePath = "."
kind = "directory"
mode = "open"
`;
}

function leafStructureToml(): string {
  return `schemaVersion = 2

[[scopes]]
name = "leaf"
rootRole = "project"
relativePath = "leaf.ts"
kind = "file"
mode = "open"
`;
}

function singleGritFixture(): Fixture {
  return authorityFixture({
    blueprints: [{ id: "package", rules: [{ id: "package_rule" }] }],
    instances: [exampleInstance()],
  });
}

function mixedRunnerFixture(): Fixture {
  return authorityFixture({
    blueprints: [
      {
        id: "package",
        rules: [
          {
            id: "alpha_structure",
            runner: "structure",
            structureContents: leafStructureToml(),
          },
          { id: "beta_grit" },
        ],
      },
    ],
    instances: [exampleInstance()],
  });
}

function reverseMixedRunnerFixture(): Fixture {
  return authorityFixture({
    blueprints: [
      {
        id: "package",
        rules: [{ id: "alpha_grit" }, { id: "beta_structure", runner: "structure" }],
      },
    ],
    instances: [exampleInstance()],
  });
}

function distinctProjectPathStructureFixture(): Fixture {
  return {
    directories: ["packages/example/src"],
    files: {
      ".habitat/blueprints/package/blueprint.toml": `schemaVersion = 1
id = "package"
version = 1

[[rules]]
id = "distinct_roots"
lane = "enforced"
message = "Distinct roots found a violation."
remediate = "Fix the distinct roots."

[rules.runner]
name = "habitat"
mode = "structure"
structure = "distinct_roots.structure.toml"

[instance]
manifest = "habitat.toml"
anchorRoot = "project"
selections = []

[[instance.roots]]
id = "project"
required = true
kind = "directory"
`,
      ".habitat/blueprints/package/distinct_roots.structure.toml": `schemaVersion = 2

[[scopes]]
name = "project-base"
rootRole = "project"
relativePath = "base/missing.ts"
kind = "file"
mode = "open"

[[scopes]]
name = "source-base"
rootRole = "project"
relativePath = "src/base/missing.ts"
kind = "file"
mode = "open"
`,
      "packages/example/habitat.toml": `schemaVersion = 1
id = "example-package"
ownerProject = "@rawr/example"
blueprint = "package"
blueprintVersion = 1

[roots]
project = "packages/example"

[selections]
`,
    },
  };
}

function optionalUnboundStructureFixture(): Fixture {
  return {
    files: {
      ".habitat/blueprints/package/blueprint.toml": `schemaVersion = 1
id = "package"
version = 1

[[rules]]
id = "optional_structure"
lane = "enforced"
message = "optional structure"
remediate = "Bind the optional root."

[rules.runner]
name = "habitat"
mode = "structure"
structure = "optional.structure.toml"

[instance]
manifest = "habitat.toml"
anchorRoot = "project"
selections = []

[[instance.roots]]
id = "optional"
required = false
kind = "directory"

[[instance.roots]]
id = "project"
required = true
kind = "directory"
`,
      ".habitat/blueprints/package/optional.structure.toml": defaultStructureToml().replace(
        'rootRole = "project"',
        'rootRole = "optional"'
      ),
      "packages/example/habitat.toml": instanceToml(exampleInstance()),
    },
  };
}

function boundedUnionFixture(paths: readonly string[]): Fixture {
  return entryRootFixture(paths, [
    { id: "bounded", rootRoles: ["entry"], rootPatterns: ["entry.ts", "src/**/*.ts"] },
    { id: "direct", rootRoles: ["entry"] },
    { id: "pattern", rootRoles: [], rootPatterns: ["entry.ts"] },
  ]);
}

function entryRootFixture(
  paths: readonly string[],
  rules: readonly RuleSpec[],
  packagedAt?: string
): Fixture {
  const fixture = authorityFixture({
    packagedAt,
    blueprints: [{ id: "package", rules }],
    instances: [exampleInstance()],
  });
  const { files } = fixture;
  const blueprint = packagedAt
    ? `${POLICY_PACK_ROOT}/${POLICY_PACK_BLUEPRINT_PATH}`
    : ".habitat/blueprints/package/blueprint.toml";
  const manifest = "packages/example/habitat.toml";
  return {
    ...fixture,
    files: {
      ...files,
      [blueprint]: files[blueprint].replace(
        "[[instance.roots]]",
        '[[instance.roots]]\nid = "entry"\nrequired = true\nkind = "file"\n\n[[instance.roots]]'
      ),
      [manifest]: files[manifest].replace(
        "[roots]",
        '[roots]\nentry = "packages/example/entry.ts"'
      ),
      "packages/example/entry.ts": "export {};\n",
      ...Object.fromEntries(paths.map((file) => [file, "export {};\n"])),
    },
  };
}

async function checkBoundedUnion(paths: readonly string[], refusal?: string) {
  await withFixture(boundedUnionFixture(paths), async (client, recording, root) => {
    const selectors = { rule: "bounded" };
    const result = await client.catalog.check({ selectors });
    const observation = await client.catalog.observe([selectors]);
    if (refusal === undefined) {
      expect(result).toMatchObject({ _tag: "Completed", ok: true });
      expect(recording.calls).toHaveLength(1);
      expect(recording.calls[0].workspaceRoot).toBe(root);
      expect(recording.calls[0].subjects).toHaveLength(paths.length + 1);
      expect(observation[0]).toMatch(/^[0-9a-f]{64}$/);
      return;
    }
    expect(result).toMatchObject({
      _tag: "Completed",
      ok: false,
      applications: [
        {
          status: "error",
          disposition: {
            kind: "failed",
            reason: "SetupFailed",
            detail: expect.stringContaining(refusal),
          },
        },
      ],
    });
    expect(recording.calls).toEqual([]);
    expect(observation).toEqual([null]);
  });
}

function fileAcquisitionFixture(): Fixture {
  return {
    files: {
      ".habitat/blueprints/file-package/blueprint.toml": `schemaVersion = 1
id = "file-package"
version = 1

[[rules]]
id = "file_rule"
lane = "enforced"
message = "file_rule found a violation."
remediate = "Fix file_rule."

[rules.runner]
name = "grit"
pattern = "file_rule.md"
patternName = "file_rule"

[rules.runner.acquisition]
kind = "check"
rootRoles = []
selections = ["entry"]

[instance]
manifest = "habitat.toml"
anchorRoot = "project"

[[instance.roots]]
id = "project"
required = true
kind = "directory"

[[instance.selections]]
id = "entry"
root = "project"
kind = "file"
memberPattern = "^[a-z][a-z0-9-]*$"
pathTemplate = "{member}.ts"
`,
      ".habitat/blueprints/file-package/file_rule.md": "# file_rule\n\n```grit\nfile_rule()\n```\n",
      "packages/example/entry.ts": "export const entry = true;\n",
      "packages/example/habitat.toml": `schemaVersion = 1
id = "example-package"
ownerProject = "@rawr/example"
blueprint = "file-package"
blueprintVersion = 1

[roots]
project = "packages/example"

[selections]
entry = ["entry"]
`,
    },
  };
}

function exampleInstance(options: Partial<InstanceSpec> = {}): InstanceSpec {
  return {
    id: options.id ?? "example-package",
    ownerProject: options.ownerProject ?? "@rawr/example",
    blueprint: options.blueprint ?? "package",
    projectPath: options.projectPath ?? "packages/example",
  };
}

function blueprintToml(id: string, rules: readonly RuleSpec[]): string {
  const ruleDocuments = rules
    .map((rule) => {
      const runner =
        rule.runner === "structure"
          ? `[rules.runner]\nname = "habitat"\nmode = "structure"\nstructure = "${rule.id}.structure.toml"`
          : `[rules.runner]\nname = "grit"\npattern = "${rule.id}.md"\npatternName = "${rule.id}"\n\n[rules.runner.acquisition]\nkind = "${rule.acquisition ?? "check"}"\nrootRoles = ${JSON.stringify(rule.rootRoles ?? ["project"])}\nselections = []${rule.rootPatterns === undefined ? "" : `\nrootPatterns = [{ rootRole = "project", patterns = ${JSON.stringify(rule.rootPatterns)} }]`}`;
      return `[[rules]]\nid = "${rule.id}"\nlane = "${rule.lane ?? "enforced"}"\nmessage = "${rule.id} found a violation."\nremediate = "Fix ${rule.id}."\n\n${runner}`;
    })
    .join("\n\n");
  return `schemaVersion = 1\nid = "${id}"\nversion = 1\n\n${ruleDocuments}\n\n[instance]\nmanifest = "habitat.toml"\nanchorRoot = "project"\nselections = []\n\n[[instance.roots]]\nid = "project"\nrequired = true\nkind = "directory"\n`;
}

function instanceToml(instance: InstanceSpec): string {
  return `schemaVersion = 1\nid = "${instance.id}"\nownerProject = "${instance.ownerProject}"\nblueprint = "${instance.blueprint}"\nblueprintVersion = 1\n\n[roots]\nproject = "${instance.projectPath}"\n\n[selections]\n`;
}

function finding(path: string, message: string | null): RuleEvaluationFinding {
  return {
    path,
    start: { line: 1, column: 1, offset: 0 },
    end: { line: 1, column: 2, offset: 1 },
    message,
  };
}

function applicationKey(application: {
  readonly ruleId: string;
  readonly instanceId: string | null;
  readonly ownerProject: string;
}): string {
  return `${application.ruleId}:${application.instanceId}:${application.ownerProject}`;
}

function textOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
